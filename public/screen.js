const screenSlide = document.getElementById('screen-slide');
const screenEmpty = document.getElementById('screen-empty');
const screenQr = document.getElementById('screen-qr');
const screenUrl = document.getElementById('screen-url');
const screenStage = document.getElementById('screen-stage');

connectToClassroom({
  buildHello: () => ({ role: 'screen' }),
  onMessage: (message) => {
    if (message.type === 'join-changed') loadJoinDetails();
    if (message.type !== 'state') return;
    const hasSlides = message.slides.length > 0;
    screenEmpty.hidden = hasSlides;
    screenSlide.hidden = !hasSlides;
    if (hasSlides) screenSlide.src = message.slides[message.liveSlideIndex].url;
  },
});

function loadJoinDetails() {
  fetch('/api/join')
    .then((response) => response.json())
    .then((joinDetails) => {
      screenQr.innerHTML = joinDetails.qrCodeSvg;
      screenUrl.textContent = joinDetails.joinUrl;
    })
    .catch(() => {});
}

loadJoinDetails();

screenStage.addEventListener('click', () => {
  if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  }
});
