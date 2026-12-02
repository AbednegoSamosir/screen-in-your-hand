const STUDENT_ID_STORAGE_KEY = 'screen-in-your-hand.student-id';
const HAS_JOINED_STORAGE_KEY = 'screen-in-your-hand.has-joined';
const MARKED_MOMENTS_STORAGE_KEY = 'screen-in-your-hand.marked-moments';
const SLIDES_STUDENT_CAN_GO_BACK = 3;
const SLOW_DOWN_PAUSE_SECONDS = 30;
const TOAST_DURATION_MILLISECONDS = 3000;
const MINIMUM_ZOOM = 1;
const MAXIMUM_ZOOM = 4;
const ZOOM_STEP = 0.5;
const DOUBLE_TAP_ZOOM = 2;
const SWIPE_DISTANCE_PIXELS = 60;
const TAP_TOLERANCE_PIXELS = 10;
const DOUBLE_TAP_WINDOW_MILLISECONDS = 300;
const STUDENT_ID_BYTE_LENGTH = 16;
const HEXADECIMAL_BASE = 16;
const PERCENT = 100;
const ONE_SECOND_MILLISECONDS = 1000;

const elements = Object.fromEntries(
  [...document.querySelectorAll('[id]')].map((element) => [toCamelCase(element.id), element]),
);

const lecture = { sessionId: null, slides: [], liveSlideIndex: 0, viewedSlideIndex: 0, isFollowingLive: true };
const zoom = { scale: MINIMUM_ZOOM, offsetX: 0, offsetY: 0 };
const activePointers = new Map();
let pinchStart = null;
let dragStart = null;
let lastTapTime = 0;
let toastTimer = null;
let slowDownCountdownTimer = null;
let connection = null;
let markedMoments = readStoredValue(MARKED_MOMENTS_STORAGE_KEY, []).filter((moment) => moment && moment.sessionId && moment.fileName);
let marksNeedSending = false;
const studentId = readStoredValue(STUDENT_ID_STORAGE_KEY, null) || createStudentId();

function toCamelCase(identifier) {
  return identifier.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function createStudentId() {
  const randomBytes = crypto.getRandomValues(new Uint8Array(STUDENT_ID_BYTE_LENGTH));
  const newStudentId = [...randomBytes].map((byte) => byte.toString(HEXADECIMAL_BASE).padStart(2, '0')).join('');
  writeStoredValue(STUDENT_ID_STORAGE_KEY, newStudentId);
  return newStudentId;
}

function findSlideIndex(fileName) {
  return lecture.slides.findIndex((slide) => slide.fileName === fileName);
}

function saveMarkedMoments() {
  writeStoredValue(MARKED_MOMENTS_STORAGE_KEY, markedMoments);
}

function dropMomentsFromOtherSessions() {
  const momentsInThisSession = markedMoments.filter((moment) => moment.sessionId === lecture.sessionId);
  if (momentsInThisSession.length !== markedMoments.length) {
    markedMoments = momentsInThisSession;
    saveMarkedMoments();
  }
}

function sendAllMarks() {
  if (markedMoments.length === 0) {
    marksNeedSending = false;
    return;
  }
  const fileNames = markedMoments.map((moment) => moment.fileName);
  if (connection.send({ type: 'mark', sessionId: lecture.sessionId, fileNames })) marksNeedSending = false;
}

function oldestSlideStudentCanOpen() {
  return Math.max(0, lecture.liveSlideIndex - SLIDES_STUDENT_CAN_GO_BACK);
}

function joinClass() {
  writeStoredValue(HAS_JOINED_STORAGE_KEY, true);
  elements.joinView.hidden = true;
  elements.classView.hidden = false;
  connection = connectToClassroom({
    buildHello: () => ({ role: 'student', studentId }),
    onMessage: handleMessage,
    onConnectionChange: (isConnected) => {
      elements.connectionStatus.hidden = isConnected;
      if (isConnected) marksNeedSending = true;
    },
  });
  render();
}

function handleMessage(message) {
  if (message.type === 'state') {
    lecture.sessionId = message.sessionId;
    lecture.slides = message.slides;
    dropMomentsFromOtherSessions();
    if (marksNeedSending) sendAllMarks();
    lecture.liveSlideIndex = message.liveSlideIndex;
    if (lecture.isFollowingLive || lecture.viewedSlideIndex > lecture.liveSlideIndex) {
      lecture.viewedSlideIndex = lecture.liveSlideIndex;
      lecture.isFollowingLive = true;
    }
    lecture.viewedSlideIndex = Math.min(lecture.viewedSlideIndex, Math.max(lecture.slides.length - 1, 0));
    render();
  }
  if (message.type === 'slow-down-received') {
    showToast('Sent. Nobody can see who pressed it.');
  }
}

function goToSlide(slideIndex) {
  lecture.viewedSlideIndex = slideIndex;
  lecture.isFollowingLive = slideIndex === lecture.liveSlideIndex;
  render();
}

function showPreviousSlide() {
  if (lecture.viewedSlideIndex > oldestSlideStudentCanOpen()) goToSlide(lecture.viewedSlideIndex - 1);
}

function showNextSlide() {
  if (lecture.viewedSlideIndex < lecture.liveSlideIndex) goToSlide(lecture.viewedSlideIndex + 1);
}

function render() {
  const hasSlides = lecture.slides.length > 0;
  elements.emptyMessage.hidden = hasSlides;
  elements.slideImage.hidden = !hasSlides;
  elements.markButton.disabled = !hasSlides;

  if (!hasSlides) {
    elements.slidePosition.textContent = 'Waiting for slides';
    elements.slidePosition.classList.remove('is-live');
    elements.backToLiveButton.hidden = true;
    elements.captionBar.hidden = true;
    elements.previousSlideButton.disabled = true;
    elements.nextSlideButton.disabled = true;
    renderMomentsButton();
    return;
  }

  const viewedSlide = lecture.slides[lecture.viewedSlideIndex];
  const viewedSlideNumber = lecture.viewedSlideIndex + 1;
  const slidesBehindLive = lecture.liveSlideIndex - lecture.viewedSlideIndex;

  if (elements.slideImage.getAttribute('src') !== viewedSlide.url) {
    elements.slideImage.src = viewedSlide.url;
    elements.slideImage.alt = `Lecture slide ${viewedSlideNumber}`;
    resetZoom();
  }

  elements.slidePosition.textContent = slidesBehindLive === 0
    ? `Slide ${viewedSlideNumber} · LIVE`
    : `Slide ${viewedSlideNumber} · ${slidesBehindLive} behind`;
  elements.slidePosition.classList.toggle('is-live', slidesBehindLive === 0);
  elements.backToLiveButton.hidden = slidesBehindLive === 0;

  elements.captionBar.hidden = !viewedSlide.caption;
  elements.captionBar.textContent = viewedSlide.caption ? `CC  ${viewedSlide.caption}` : '';

  elements.previousSlideButton.disabled = lecture.viewedSlideIndex <= oldestSlideStudentCanOpen();
  elements.nextSlideButton.disabled = lecture.viewedSlideIndex >= lecture.liveSlideIndex;

  const viewedSlideIsMarked = markedMoments.some((moment) => moment.fileName === viewedSlide.fileName);
  elements.markButton.textContent = viewedSlideIsMarked ? 'Marked ✓' : 'Mark this moment';
  renderMomentsButton();
}

function renderMomentsButton() {
  elements.momentsButton.textContent = `My marked moments (${markedMoments.length})`;
}

function applyZoom() {
  const frameBounds = elements.slideFrame.getBoundingClientRect();
  const largestOffsetX = (frameBounds.width * (zoom.scale - 1)) / 2;
  const largestOffsetY = (frameBounds.height * (zoom.scale - 1)) / 2;
  zoom.offsetX = Math.min(largestOffsetX, Math.max(-largestOffsetX, zoom.offsetX));
  zoom.offsetY = Math.min(largestOffsetY, Math.max(-largestOffsetY, zoom.offsetY));
  elements.slideImage.style.transform = `translate(${zoom.offsetX}px, ${zoom.offsetY}px) scale(${zoom.scale})`;
  elements.zoomLevel.textContent = `${Math.round(zoom.scale * PERCENT)}%`;
  elements.zoomOutButton.disabled = zoom.scale <= MINIMUM_ZOOM;
  elements.zoomInButton.disabled = zoom.scale >= MAXIMUM_ZOOM;
}

function setZoom(requestedScale) {
  zoom.scale = Math.min(MAXIMUM_ZOOM, Math.max(MINIMUM_ZOOM, requestedScale));
  if (zoom.scale === MINIMUM_ZOOM) {
    zoom.offsetX = 0;
    zoom.offsetY = 0;
  }
  applyZoom();
}

function resetZoom() {
  zoom.offsetX = 0;
  zoom.offsetY = 0;
  setZoom(MINIMUM_ZOOM);
}

function measurePinchDistance() {
  const [firstPointer, secondPointer] = [...activePointers.values()];
  return Math.hypot(firstPointer.x - secondPointer.x, firstPointer.y - secondPointer.y);
}

function handlePointerDown(event) {
  elements.slideFrame.setPointerCapture(event.pointerId);
  activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (activePointers.size === 2) {
    pinchStart = { distance: measurePinchDistance(), scale: zoom.scale };
    dragStart = null;
  } else if (activePointers.size === 1) {
    dragStart = { x: event.clientX, y: event.clientY, offsetX: zoom.offsetX, offsetY: zoom.offsetY };
  }
}

function handlePointerMove(event) {
  if (!activePointers.has(event.pointerId)) return;
  activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pinchStart && activePointers.size === 2) {
    setZoom(pinchStart.scale * (measurePinchDistance() / pinchStart.distance));
  } else if (dragStart && activePointers.size === 1 && zoom.scale > MINIMUM_ZOOM) {
    zoom.offsetX = dragStart.offsetX + (event.clientX - dragStart.x);
    zoom.offsetY = dragStart.offsetY + (event.clientY - dragStart.y);
    applyZoom();
  }
}

function handlePointerUp(event) {
  const finishedDrag = dragStart;
  activePointers.delete(event.pointerId);
  if (activePointers.size < 2) pinchStart = null;
  dragStart = null;
  if (!finishedDrag || activePointers.size > 0) return;

  const horizontalDistance = event.clientX - finishedDrag.x;
  const verticalDistance = event.clientY - finishedDrag.y;
  const isSwipe = Math.abs(horizontalDistance) > SWIPE_DISTANCE_PIXELS && Math.abs(horizontalDistance) > Math.abs(verticalDistance);
  const isTap = Math.abs(horizontalDistance) < TAP_TOLERANCE_PIXELS && Math.abs(verticalDistance) < TAP_TOLERANCE_PIXELS;

  if (zoom.scale === MINIMUM_ZOOM && isSwipe) {
    if (horizontalDistance > 0) showPreviousSlide();
    else showNextSlide();
  } else if (isTap) {
    const tapTime = Date.now();
    if (tapTime - lastTapTime < DOUBLE_TAP_WINDOW_MILLISECONDS) {
      setZoom(zoom.scale > MINIMUM_ZOOM ? MINIMUM_ZOOM : DOUBLE_TAP_ZOOM);
      lastTapTime = 0;
    } else {
      lastTapTime = tapTime;
    }
  }
}

function showToast(text) {
  elements.toast.textContent = text;
  elements.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    elements.toast.hidden = true;
  }, TOAST_DURATION_MILLISECONDS);
}

function openSheet(sheet) {
  sheet.hidden = false;
}

function closeSheet(sheet) {
  sheet.hidden = true;
}

function pauseSlowDownButton() {
  let secondsLeft = SLOW_DOWN_PAUSE_SECONDS;
  elements.slowDownButton.disabled = true;
  elements.slowDownButton.textContent = `Sent ✓ (${secondsLeft})`;
  clearInterval(slowDownCountdownTimer);
  slowDownCountdownTimer = setInterval(() => {
    secondsLeft -= 1;
    if (secondsLeft <= 0) {
      clearInterval(slowDownCountdownTimer);
      elements.slowDownButton.disabled = false;
      elements.slowDownButton.textContent = 'Slow down';
      return;
    }
    elements.slowDownButton.textContent = `Sent ✓ (${secondsLeft})`;
  }, ONE_SECOND_MILLISECONDS);
}

function sendSlowDown(reason) {
  closeSheet(elements.reasonSheet);
  if (!connection || !connection.send({ type: 'slow-down', reason })) {
    showToast('Not connected yet. Try again in a moment.');
    return;
  }
  pauseSlowDownButton();
}

function markViewedSlide() {
  if (lecture.slides.length === 0 || !lecture.sessionId) return;
  const slideIndex = lecture.viewedSlideIndex;
  const { fileName } = lecture.slides[slideIndex];
  if (markedMoments.some((moment) => moment.fileName === fileName)) {
    showToast(`Slide ${slideIndex + 1} is already in your list.`);
    return;
  }
  markedMoments = [...markedMoments, { sessionId: lecture.sessionId, fileName, markedAt: Date.now() }];
  saveMarkedMoments();
  // If this does not reach the server now, every mark is sent again when the phone reconnects.
  if (!connection || !connection.send({ type: 'mark', sessionId: lecture.sessionId, fileName })) marksNeedSending = true;
  showToast(`Marked slide ${slideIndex + 1}. Find it later in "My marked moments".`);
  render();
}

function formatClockTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function renderMomentsList() {
  elements.momentsList.replaceChildren();
  elements.momentsEmpty.hidden = markedMoments.length > 0;
  const momentsInOrder = [...markedMoments].sort((first, second) => first.markedAt - second.markedAt);
  for (const moment of momentsInOrder) {
    const slideIndex = findSlideIndex(moment.fileName);
    const listItem = document.createElement('li');
    const label = document.createElement('span');
    const slideName = slideIndex >= 0 ? `Slide ${slideIndex + 1}` : 'Removed slide';
    label.textContent = `${slideName} · ${formatClockTime(moment.markedAt)}`;
    const openButton = document.createElement('button');
    openButton.className = 'link-button';
    openButton.textContent = 'Open';
    openButton.disabled = slideIndex < 0 || slideIndex > lecture.liveSlideIndex;
    openButton.addEventListener('click', () => {
      closeSheet(elements.momentsSheet);
      goToSlide(slideIndex);
    });
    listItem.append(label, openButton);
    elements.momentsList.append(listItem);
  }
}

elements.joinButton.addEventListener('click', joinClass);
elements.backToLiveButton.addEventListener('click', () => goToSlide(lecture.liveSlideIndex));
elements.previousSlideButton.addEventListener('click', showPreviousSlide);
elements.nextSlideButton.addEventListener('click', showNextSlide);
elements.zoomInButton.addEventListener('click', () => setZoom(zoom.scale + ZOOM_STEP));
elements.zoomOutButton.addEventListener('click', () => setZoom(zoom.scale - ZOOM_STEP));
elements.slowDownButton.addEventListener('click', () => openSheet(elements.reasonSheet));
elements.closeReasonButton.addEventListener('click', () => closeSheet(elements.reasonSheet));
elements.markButton.addEventListener('click', markViewedSlide);
elements.momentsButton.addEventListener('click', () => {
  renderMomentsList();
  openSheet(elements.momentsSheet);
});
elements.closeMomentsButton.addEventListener('click', () => closeSheet(elements.momentsSheet));

for (const reasonButton of document.querySelectorAll('.reason-button')) {
  reasonButton.addEventListener('click', () => sendSlowDown(reasonButton.dataset.reason));
}

for (const sheet of [elements.reasonSheet, elements.momentsSheet]) {
  sheet.addEventListener('click', (event) => {
    if (event.target === sheet) closeSheet(sheet);
  });
}

elements.slideFrame.addEventListener('pointerdown', handlePointerDown);
elements.slideFrame.addEventListener('pointermove', handlePointerMove);
elements.slideFrame.addEventListener('pointerup', handlePointerUp);
elements.slideFrame.addEventListener('pointercancel', handlePointerUp);
window.addEventListener('resize', applyZoom);

if (readStoredValue(HAS_JOINED_STORAGE_KEY, false)) joinClass();
