const LECTURER_KEY_STORAGE_KEY = 'screen-in-your-hand.lecturer-key';
const CHECKLIST_STORAGE_KEY = 'screen-in-your-hand.checklist';
const CLEAR_CONFIRMATION_WINDOW_MILLISECONDS = 3000;
const CAPTION_SAVE_DELAY_MILLISECONDS = 600;
const MAXIMUM_SLIDE_UPLOAD_BYTES = 25 * 1024 * 1024;
const PAGE_TITLE = 'Lecturer · Screen in Your Hand';
const PAGE_TITLE_WHEN_LIT = '● Slow down · Screen in Your Hand';

const elements = Object.fromEntries(
  [...document.querySelectorAll('[id]')].map((element) => [toCamelCase(element.id), element]),
);

const lecture = { slides: [], liveSlideIndex: 0 };
let lecturerKey = new URLSearchParams(location.search).get('key') || readStoredValue(LECTURER_KEY_STORAGE_KEY, '');
let connection = null;
let renderedSlideFileNames = '';
let clearIsArmed = false;
let clearConfirmationTimer = null;

function toCamelCase(identifier) {
  return identifier.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function showKeyGate(showError) {
  elements.keyGate.hidden = false;
  elements.dashboard.hidden = true;
  elements.keyError.hidden = !showError;
  elements.keyInput.focus();
}

function startDashboard() {
  writeStoredValue(LECTURER_KEY_STORAGE_KEY, lecturerKey);
  if (connection) {
    location.search = `?key=${encodeURIComponent(lecturerKey)}`;
    return;
  }
  connection = connectToClassroom({
    buildHello: () => ({ role: 'lecturer', key: lecturerKey }),
    onMessage: handleMessage,
  });
  loadJoinDetails();
}

function handleMessage(message) {
  if (message.type === 'error') {
    writeStoredValue(LECTURER_KEY_STORAGE_KEY, '');
    showKeyGate(true);
  }
  if (message.type === 'welcome') {
    elements.keyGate.hidden = true;
    elements.dashboard.hidden = false;
  }
  if (message.type === 'state') {
    lecture.slides = message.slides;
    lecture.liveSlideIndex = message.liveSlideIndex;
    renderLiveSlide();
    renderSlideList();
  }
  if (message.type === 'signal') {
    renderSignal(message);
  }
  if (message.type === 'join-changed') {
    loadJoinDetails();
  }
}

async function loadJoinDetails() {
  const response = await fetch('/api/join');
  const joinDetails = await response.json();
  elements.joinUrl.textContent = joinDetails.joinUrl;
  elements.joinQr.innerHTML = joinDetails.qrCodeSvg;
}

function goToSlide(slideIndex) {
  if (slideIndex < 0 || slideIndex >= lecture.slides.length) return;
  connection.send({ type: 'go-to-slide', slideIndex });
}

function renderLiveSlide() {
  const hasSlides = lecture.slides.length > 0;
  elements.liveEmpty.hidden = hasSlides;
  elements.livePreviewImage.hidden = !hasSlides;
  elements.previousButton.disabled = !hasSlides || lecture.liveSlideIndex === 0;
  elements.nextButton.disabled = !hasSlides || lecture.liveSlideIndex >= lecture.slides.length - 1;
  elements.livePosition.textContent = hasSlides ? `Slide ${lecture.liveSlideIndex + 1} of ${lecture.slides.length}` : '–';
  if (hasSlides) elements.livePreviewImage.src = lecture.slides[lecture.liveSlideIndex].url;
}

function renderSlideList() {
  const slideFileNames = lecture.slides.map((slide) => slide.fileName).join('|');
  if (slideFileNames !== renderedSlideFileNames) {
    renderedSlideFileNames = slideFileNames;
    elements.slideList.replaceChildren(...lecture.slides.map(buildSlideListItem));
  }
  [...elements.slideList.children].forEach((listItem, slideIndex) => {
    listItem.classList.toggle('is-live', slideIndex === lecture.liveSlideIndex);
    const captionField = listItem.querySelector('textarea');
    const captionIsBeingEdited = document.activeElement === captionField || captionField.dataset.hasUnsavedChanges === 'true';
    if (!captionIsBeingEdited) captionField.value = lecture.slides[slideIndex].caption;
  });
}

function buildSlideListItem(slide, slideIndex) {
  const listItem = document.createElement('li');
  const thumbnailButton = document.createElement('button');
  thumbnailButton.className = 'thumbnail-button';
  thumbnailButton.title = `Show slide ${slideIndex + 1} live`;
  const thumbnail = document.createElement('img');
  thumbnail.src = slide.url;
  thumbnail.alt = `Slide ${slideIndex + 1}`;
  thumbnail.loading = 'lazy';
  const slideNumber = document.createElement('span');
  slideNumber.className = 'slide-number';
  slideNumber.textContent = slideIndex + 1;
  thumbnailButton.append(thumbnail, slideNumber);
  thumbnailButton.addEventListener('click', () => goToSlide(slideIndex));

  const captionField = document.createElement('textarea');
  captionField.rows = 2;
  captionField.placeholder = 'Caption students see for this slide';
  captionField.value = slide.caption;
  let captionSaveTimer = null;
  const saveCaption = () => {
    clearTimeout(captionSaveTimer);
    if (captionField.dataset.hasUnsavedChanges !== 'true') return;
    if (connection.send({ type: 'set-caption', slideIndex, caption: captionField.value })) {
      captionField.dataset.hasUnsavedChanges = 'false';
    }
  };
  captionField.addEventListener('input', () => {
    captionField.dataset.hasUnsavedChanges = 'true';
    clearTimeout(captionSaveTimer);
    captionSaveTimer = setTimeout(saveCaption, CAPTION_SAVE_DELAY_MILLISECONDS);
  });
  captionField.addEventListener('blur', saveCaption);

  listItem.append(thumbnailButton, captionField);
  return listItem;
}

function renderSignal(signal) {
  const { light } = signal;
  elements.signalCard.classList.toggle('is-lit', light.isOn);
  elements.signalLight.classList.toggle('is-on', light.isOn);
  elements.dismissButton.hidden = !light.isOn;
  document.title = light.isOn ? PAGE_TITLE_WHEN_LIT : PAGE_TITLE;

  if (light.isOn) {
    elements.signalSummary.textContent = `${light.studentCount} students · mostly "${light.reasonLabel}"`;
    elements.signalInstruction.textContent = light.instruction;
    elements.signalTimer.textContent = `Turns off by itself in ${light.secondsLeft} s`;
  } else {
    elements.signalSummary.textContent = 'All good';
    elements.signalInstruction.textContent = '';
    elements.signalTimer.textContent = signal.cooldownSecondsLeft > 0
      ? `Resting for ${signal.cooldownSecondsLeft} s after the last signal`
      : '';
  }

  elements.connectedCount.textContent = signal.connectedStudentCount;
  elements.recentCount.textContent = signal.recentStudentCount;
  elements.thresholdCount.textContent = signal.lightThreshold;

  elements.recapEmpty.hidden = signal.markedSlides.length > 0;
  elements.recapList.replaceChildren(...signal.markedSlides.map((markedSlide) => {
    const listItem = document.createElement('li');
    const slideButton = document.createElement('button');
    slideButton.className = 'link-button';
    slideButton.textContent = `Slide ${markedSlide.slideIndex + 1}`;
    slideButton.addEventListener('click', () => goToSlide(markedSlide.slideIndex));
    const markCount = document.createElement('span');
    markCount.textContent = ` · ${markedSlide.markCount} ${markedSlide.markCount === 1 ? 'student' : 'students'} marked`;
    listItem.append(slideButton, markCount);
    if (markedSlide.isRecapFirst) {
      const recapBadge = document.createElement('span');
      recapBadge.className = 'recap-badge';
      recapBadge.textContent = 'Recap first';
      listItem.append(recapBadge);
    }
    return listItem;
  }));
}

function sortByNaturalName(files) {
  return [...files].sort((firstFile, secondFile) =>
    firstFile.name.localeCompare(secondFile.name, undefined, { numeric: true, sensitivity: 'base' }));
}

function describeUploadResult(uploadedCount, replacedFileNames) {
  let summary = `Uploaded ${uploadedCount} ${uploadedCount === 1 ? 'slide' : 'slides'}.`;
  if (replacedFileNames.length > 0) {
    summary += ` ${replacedFileNames.length} replaced a slide with the same name (${replacedFileNames.join(', ')}).`
      + ' Use "Clear all slides" first if you meant to start a new deck.';
  }
  return summary;
}

async function uploadSlides(fileList) {
  const files = sortByNaturalName(fileList);
  const tooLargeFile = files.find((file) => file.size > MAXIMUM_SLIDE_UPLOAD_BYTES);
  if (tooLargeFile) {
    elements.uploadStatus.textContent = `${tooLargeFile.name} is larger than 25 MB. Export the slides at a smaller size and try again. Nothing was uploaded.`;
    return;
  }
  let uploadedCount = 0;
  const replacedFileNames = [];
  for (const file of files) {
    elements.uploadStatus.textContent = `Uploading ${uploadedCount + 1} of ${files.length}…`;
    const uploadUrl = `/api/slides?key=${encodeURIComponent(lecturerKey)}&fileName=${encodeURIComponent(file.name)}`;
    let response;
    try {
      response = await fetch(uploadUrl, { method: 'POST', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } });
    } catch {
      elements.uploadStatus.textContent = `Could not upload ${file.name}: the connection to the server was lost. `
        + `${uploadedCount} of ${files.length} uploaded. Check the server window and try again.`;
      return;
    }
    const result = await response.json().catch(() => ({ error: response.statusText }));
    if (!response.ok) {
      elements.uploadStatus.textContent = `Could not upload ${file.name}: ${result.error}. ${uploadedCount} of ${files.length} uploaded.`;
      return;
    }
    if (result.replacedExistingSlide) replacedFileNames.push(result.fileName);
    uploadedCount += 1;
  }
  elements.uploadStatus.textContent = describeUploadResult(uploadedCount, replacedFileNames);
}

async function handleClearClick() {
  if (!clearIsArmed) {
    clearIsArmed = true;
    elements.clearButton.textContent = 'Click again to clear every slide';
    clearConfirmationTimer = setTimeout(() => {
      clearIsArmed = false;
      elements.clearButton.textContent = 'Clear all slides';
    }, CLEAR_CONFIRMATION_WINDOW_MILLISECONDS);
    return;
  }
  clearTimeout(clearConfirmationTimer);
  clearIsArmed = false;
  elements.clearButton.textContent = 'Clear all slides';
  try {
    const response = await fetch(`/api/slides?key=${encodeURIComponent(lecturerKey)}`, { method: 'DELETE' });
    elements.uploadStatus.textContent = response.ok ? 'All slides cleared.' : 'Could not clear the slides. Check the lecturer key.';
  } catch {
    elements.uploadStatus.textContent = 'Could not clear the slides: the connection to the server was lost.';
  }
}

function setUpChecklist() {
  const checkedItems = readStoredValue(CHECKLIST_STORAGE_KEY, {});
  for (const checkbox of document.querySelectorAll('[data-check]')) {
    checkbox.checked = Boolean(checkedItems[checkbox.dataset.check]);
    checkbox.addEventListener('change', () => {
      checkedItems[checkbox.dataset.check] = checkbox.checked;
      writeStoredValue(CHECKLIST_STORAGE_KEY, checkedItems);
    });
  }
}

elements.keyForm.addEventListener('submit', (event) => {
  event.preventDefault();
  lecturerKey = elements.keyInput.value.trim();
  if (lecturerKey) startDashboard();
});
elements.previousButton.addEventListener('click', () => goToSlide(lecture.liveSlideIndex - 1));
elements.nextButton.addEventListener('click', () => goToSlide(lecture.liveSlideIndex + 1));
elements.dismissButton.addEventListener('click', () => connection.send({ type: 'dismiss-light' }));
elements.resetButton.addEventListener('click', () => connection.send({ type: 'reset-session' }));
elements.slideFiles.addEventListener('change', async () => {
  await uploadSlides(elements.slideFiles.files);
  elements.slideFiles.value = '';
});
elements.clearButton.addEventListener('click', handleClearClick);

document.addEventListener('keydown', (event) => {
  const isTyping = ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName);
  if (isTyping || elements.dashboard.hidden) return;
  if (event.key === 'ArrowRight' || event.key === 'PageDown') goToSlide(lecture.liveSlideIndex + 1);
  if (event.key === 'ArrowLeft' || event.key === 'PageUp') goToSlide(lecture.liveSlideIndex - 1);
});

setUpChecklist();
if (lecturerKey) startDashboard();
else showKeyGate(false);
