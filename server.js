const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');
const QRCode = require('qrcode');

const PORT = Number(process.env.PORT) || 3000;
const IS_ONLINE_MODE = process.argv.includes('--online');
const LECTURER_KEY = process.env.LECTURER_KEY || crypto.randomBytes(3).toString('hex');
const PUBLIC_DIRECTORY = path.join(__dirname, 'public');
const SLIDES_DIRECTORY = path.join(__dirname, 'slides');
const CAPTIONS_FILE = path.join(SLIDES_DIRECTORY, 'captions.json');
const SESSION_FILE = path.join(SLIDES_DIRECTORY, 'session.json');

const SLOW_DOWN_WINDOW_MILLISECONDS = 60_000;
const MINIMUM_STUDENTS_TO_LIGHT_UP = 3;
const CLASS_SHARE_TO_LIGHT_UP = 0.15;
const LIGHT_DURATION_MILLISECONDS = 90_000;
const COOLDOWN_MILLISECONDS = 120_000;
const CLASS_SHARE_FOR_RECAP = 0.2;
const SIGNAL_CHECK_INTERVAL_MILLISECONDS = 1_000;
const KEEP_ALIVE_INTERVAL_MILLISECONDS = 25_000;
const MAXIMUM_SLIDE_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAXIMUM_CAPTION_LENGTH = 2_000;
const MAXIMUM_STUDENT_ID_LENGTH = 64;
const MILLISECONDS_PER_SECOND = 1_000;
const VIRTUAL_ADAPTER_PATTERN = /vethernet|virtual|vmware|vbox|hyper-?v|wsl|docker|br-|veth|loopback|tailscale|zerotier|hamachi|utun|bluetooth|npcap/i;
const WIRELESS_ADAPTER_PATTERN = /wi-?fi|wlan|wireless|^en0$/i;
const ALLOWED_SLIDE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

const REASONS = {
  hear: { label: "can't hear", instruction: 'Check the volume and turn the captions on' },
  read: { label: "can't read", instruction: 'Zoom in or read the slide aloud' },
  fast: { label: 'too fast', instruction: 'Pause for 60 seconds' },
};

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const classroom = {
  slides: loadSlides(),
  liveSlideIndex: 0,
  slowDownTaps: [],
  sessionId: loadOrCreateSessionId(),
  studentsWhoMarkedByFileName: new Map(),
  light: createDarkLight(),
  cooldownEndsAt: 0,
};

const socketsByRole = { student: new Set(), lecturer: new Set(), screen: new Set() };
const localNetworkJoinUrl = `http://${findLocalNetworkAddress()}:${PORT}/`;
let publicBaseUrl = removeTrailingSlash(process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '');

function removeTrailingSlash(address) {
  return String(address).trim().replace(/\/+$/, '');
}

function findJoinUrl(request) {
  if (publicBaseUrl) return `${publicBaseUrl}/`;
  const forwardedProtocol = request?.headers['x-forwarded-proto'];
  const forwardedHost = request?.headers['x-forwarded-host'] || request?.headers.host;
  if (forwardedProtocol && forwardedHost) return `${String(forwardedProtocol).split(',')[0]}://${forwardedHost}/`;
  return localNetworkJoinUrl;
}

function createDarkLight() {
  return { isOn: false, reason: null, turnedOnAt: 0, studentCount: 0 };
}

function isPrivateNetworkAddress(address) {
  return /^192\.168\./.test(address) || /^10\./.test(address) || /^172\.(1[6-9]|2\d|3[01])\./.test(address);
}

function rankNetworkAddress({ interfaceName, address }) {
  let score = 0;
  if (VIRTUAL_ADAPTER_PATTERN.test(interfaceName)) score -= 100;
  if (address.startsWith('169.254.')) score -= 50;
  if (address.startsWith('192.168.56.')) score -= 40;
  if (WIRELESS_ADAPTER_PATTERN.test(interfaceName)) score += 20;
  if (/ethernet|^eth|^en/i.test(interfaceName)) score += 10;
  if (isPrivateNetworkAddress(address)) score += 5;
  if (address.startsWith('192.168.137.')) score += 3;
  return score;
}

function listLocalNetworkAddresses() {
  return Object.entries(os.networkInterfaces())
    .flatMap(([interfaceName, addresses]) => (addresses || []).map((entry) => ({ interfaceName, ...entry })))
    .filter((entry) => (entry.family === 'IPv4' || entry.family === 4) && !entry.internal)
    .map((entry) => ({ interfaceName: entry.interfaceName, address: entry.address }))
    .sort((first, second) => rankNetworkAddress(second) - rankNetworkAddress(first));
}

function findLocalNetworkAddress() {
  if (process.env.HOST_IP) return process.env.HOST_IP.trim();
  const networkAddresses = listLocalNetworkAddresses();
  return networkAddresses.length > 0 ? networkAddresses[0].address : 'localhost';
}

function readCaptions() {
  try {
    return JSON.parse(fs.readFileSync(CAPTIONS_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function startNewSessionId() {
  const sessionId = crypto.randomUUID();
  try {
    fs.writeFileSync(SESSION_FILE, JSON.stringify({ sessionId }));
  } catch (error) {
    console.log(`Could not save the session id: ${error.message}`);
  }
  return sessionId;
}

function loadOrCreateSessionId() {
  try {
    const { sessionId } = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    if (typeof sessionId === 'string' && sessionId) return sessionId;
  } catch {
    // No saved session yet: start one below.
  }
  fs.mkdirSync(SLIDES_DIRECTORY, { recursive: true });
  return startNewSessionId();
}

function saveCaptions() {
  const captionsByFileName = Object.fromEntries(classroom.slides.map((slide) => [slide.fileName, slide.caption]));
  fs.writeFileSync(CAPTIONS_FILE, JSON.stringify(captionsByFileName, null, 2));
}

function loadSlides() {
  fs.mkdirSync(SLIDES_DIRECTORY, { recursive: true });
  const captionsByFileName = readCaptions();
  return fs
    .readdirSync(SLIDES_DIRECTORY)
    .filter((fileName) => ALLOWED_SLIDE_EXTENSIONS.has(path.extname(fileName).toLowerCase()))
    .sort((firstName, secondName) => firstName.localeCompare(secondName, undefined, { numeric: true, sensitivity: 'base' }))
    .map((fileName) => ({ fileName, caption: captionsByFileName[fileName] || '' }));
}

function reloadSlidesKeepingCaptions() {
  const captionsByFileName = Object.fromEntries(classroom.slides.map((slide) => [slide.fileName, slide.caption]));
  classroom.slides = loadSlides().map((slide) => ({ ...slide, caption: captionsByFileName[slide.fileName] ?? slide.caption }));
  classroom.liveSlideIndex = Math.min(classroom.liveSlideIndex, Math.max(classroom.slides.length - 1, 0));
}

function makeSafeFileName(requestedName) {
  const baseName = path.basename(String(requestedName || ''));
  return baseName.replace(/[^\w.\-]+/g, '_').slice(0, 120);
}

function resolveInside(directory, relativePath) {
  const resolvedPath = path.resolve(directory, relativePath);
  return resolvedPath.startsWith(directory + path.sep) ? resolvedPath : null;
}

function isValidSlideIndex(slideIndex) {
  return Number.isInteger(slideIndex) && slideIndex >= 0 && slideIndex < classroom.slides.length;
}

function countConnectedStudents() {
  return new Set([...socketsByRole.student].map((socket) => socket.studentId)).size;
}

function calculateLightThreshold() {
  return Math.max(MINIMUM_STUDENTS_TO_LIGHT_UP, Math.ceil(CLASS_SHARE_TO_LIGHT_UP * countConnectedStudents()));
}

function calculateRecapThreshold() {
  return Math.max(1, Math.ceil(CLASS_SHARE_FOR_RECAP * countConnectedStudents()));
}

function findLatestReasonByStudent() {
  const latestReasonByStudent = new Map();
  for (const tap of classroom.slowDownTaps) latestReasonByStudent.set(tap.studentId, tap.reason);
  return latestReasonByStudent;
}

function findMostCommonReason() {
  const tapCountByReason = new Map();
  for (const reason of findLatestReasonByStudent().values()) {
    tapCountByReason.set(reason, (tapCountByReason.get(reason) || 0) + 1);
  }
  return [...tapCountByReason.entries()].sort((first, second) => second[1] - first[1])[0]?.[0] || 'fast';
}

function turnLightOn(currentTime, studentCount) {
  classroom.light = { isOn: true, reason: findMostCommonReason(), turnedOnAt: currentTime, studentCount };
}

function turnLightOff(currentTime) {
  classroom.light = createDarkLight();
  classroom.slowDownTaps = [];
  classroom.cooldownEndsAt = currentTime + COOLDOWN_MILLISECONDS;
}

function evaluateLight() {
  const currentTime = Date.now();
  classroom.slowDownTaps = classroom.slowDownTaps.filter((tap) => currentTime - tap.tappedAt < SLOW_DOWN_WINDOW_MILLISECONDS);
  const recentStudentCount = findLatestReasonByStudent().size;
  const lightHasTimedOut = classroom.light.isOn && currentTime - classroom.light.turnedOnAt >= LIGHT_DURATION_MILLISECONDS;
  const cooldownIsOver = currentTime >= classroom.cooldownEndsAt;

  if (lightHasTimedOut) {
    turnLightOff(currentTime);
  } else if (!classroom.light.isOn && cooldownIsOver && recentStudentCount >= calculateLightThreshold()) {
    turnLightOn(currentTime, recentStudentCount);
  } else if (classroom.light.isOn) {
    classroom.light.studentCount = Math.max(classroom.light.studentCount, recentStudentCount);
  }
  broadcastSignal();
}

function buildStateMessage() {
  return {
    type: 'state',
    sessionId: classroom.sessionId,
    liveSlideIndex: classroom.liveSlideIndex,
    slides: classroom.slides.map((slide) => ({
      url: `/slides/${encodeURIComponent(slide.fileName)}`,
      caption: slide.caption,
      fileName: slide.fileName,
    })),
  };
}

function buildSignalMessage() {
  const currentTime = Date.now();
  const recapThreshold = calculateRecapThreshold();
  const markedSlides = [...classroom.studentsWhoMarkedByFileName.entries()]
    .map(([fileName, studentIds]) => ({
      slideIndex: classroom.slides.findIndex((slide) => slide.fileName === fileName),
      markCount: studentIds.size,
      isRecapFirst: studentIds.size >= recapThreshold,
    }))
    .filter((markedSlide) => markedSlide.slideIndex >= 0 && markedSlide.markCount > 0)
    .sort((first, second) => second.markCount - first.markCount || first.slideIndex - second.slideIndex);
  const lightSecondsLeft = classroom.light.isOn
    ? Math.max(0, Math.ceil((classroom.light.turnedOnAt + LIGHT_DURATION_MILLISECONDS - currentTime) / MILLISECONDS_PER_SECOND))
    : 0;

  return {
    type: 'signal',
    light: {
      isOn: classroom.light.isOn,
      reason: classroom.light.reason,
      reasonLabel: classroom.light.reason ? REASONS[classroom.light.reason].label : null,
      instruction: classroom.light.reason ? REASONS[classroom.light.reason].instruction : null,
      studentCount: classroom.light.studentCount,
      secondsLeft: lightSecondsLeft,
    },
    connectedStudentCount: countConnectedStudents(),
    recentStudentCount: findLatestReasonByStudent().size,
    lightThreshold: calculateLightThreshold(),
    cooldownSecondsLeft: Math.max(0, Math.ceil((classroom.cooldownEndsAt - currentTime) / MILLISECONDS_PER_SECOND)),
    recapThreshold,
    markedSlides,
  };
}

function sendMessage(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function broadcastState() {
  const stateMessage = buildStateMessage();
  for (const roleSockets of Object.values(socketsByRole)) {
    for (const socket of roleSockets) sendMessage(socket, stateMessage);
  }
  broadcastSignal();
}

function broadcastJoinChange() {
  for (const role of ['lecturer', 'screen']) {
    for (const socket of socketsByRole[role]) sendMessage(socket, { type: 'join-changed' });
  }
}

function broadcastSignal() {
  const signalMessage = buildSignalMessage();
  for (const socket of socketsByRole.lecturer) sendMessage(socket, signalMessage);
}

function resetSession() {
  classroom.slowDownTaps = [];
  classroom.studentsWhoMarkedByFileName.clear();
  classroom.sessionId = startNewSessionId();
  classroom.light = createDarkLight();
  classroom.cooldownEndsAt = 0;
}

function handleHello(socket, message) {
  if (!socketsByRole[message.role]) return;
  if (message.role === 'lecturer' && message.key !== LECTURER_KEY) {
    sendMessage(socket, { type: 'error', message: 'Wrong lecturer key' });
    return;
  }
  if (socket.role) socketsByRole[socket.role].delete(socket);
  socket.role = message.role;
  socket.studentId = message.role === 'student'
    ? String(message.studentId || crypto.randomUUID()).slice(0, MAXIMUM_STUDENT_ID_LENGTH)
    : null;
  socketsByRole[socket.role].add(socket);
  sendMessage(socket, { type: 'welcome', role: socket.role });
  sendMessage(socket, buildStateMessage());
  broadcastSignal();
}

function handleStudentMessage(socket, message) {
  if (message.type === 'slow-down' && REASONS[message.reason]) {
    classroom.slowDownTaps.push({ studentId: socket.studentId, reason: message.reason, tappedAt: Date.now() });
    sendMessage(socket, { type: 'slow-down-received' });
    evaluateLight();
  }
  if (message.type === 'mark') {
    const fileNames = Array.isArray(message.fileNames) ? message.fileNames : [message.fileName];
    const isCurrentSession = message.sessionId === classroom.sessionId;
    const knownFileNames = new Set(classroom.slides.map((slide) => slide.fileName));
    let markWasAdded = false;
    for (const fileName of fileNames) {
      if (!isCurrentSession || !knownFileNames.has(fileName)) continue;
      if (!classroom.studentsWhoMarkedByFileName.has(fileName)) {
        classroom.studentsWhoMarkedByFileName.set(fileName, new Set());
      }
      classroom.studentsWhoMarkedByFileName.get(fileName).add(socket.studentId);
      markWasAdded = true;
    }
    if (markWasAdded) broadcastSignal();
  }
}

function handleLecturerMessage(message) {
  if (message.type === 'go-to-slide' && isValidSlideIndex(message.slideIndex)) {
    classroom.liveSlideIndex = message.slideIndex;
    broadcastState();
  }
  if (message.type === 'dismiss-light' && classroom.light.isOn) {
    turnLightOff(Date.now());
    broadcastSignal();
  }
  if (message.type === 'set-caption' && isValidSlideIndex(message.slideIndex)) {
    classroom.slides[message.slideIndex].caption = String(message.caption || '').slice(0, MAXIMUM_CAPTION_LENGTH);
    saveCaptions();
    broadcastState();
  }
  if (message.type === 'reset-session') {
    resetSession();
    broadcastState();
  }
}

function sendJson(response, body, statusCode = 200) {
  response.writeHead(statusCode, { 'Content-Type': CONTENT_TYPES['.json'], 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function sendFile(response, filePath) {
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    sendJson(response, { error: 'Not found' }, 404);
    return;
  }
  const contentType = CONTENT_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  response.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
  fs.createReadStream(filePath).pipe(response);
}

function isLecturerRequest(requestUrl) {
  return requestUrl.searchParams.get('key') === LECTURER_KEY;
}

function receiveSlide(request, response, requestedFileName) {
  const fileName = makeSafeFileName(requestedFileName);
  if (!fileName || !ALLOWED_SLIDE_EXTENSIONS.has(path.extname(fileName).toLowerCase())) {
    sendJson(response, { error: 'Slides must be PNG, JPG, WEBP or GIF images' }, 400);
    return;
  }
  const receivedChunks = [];
  let receivedBytes = 0;
  let uploadIsTooLarge = false;
  request.on('data', (chunk) => {
    receivedBytes += chunk.length;
    if (receivedBytes > MAXIMUM_SLIDE_UPLOAD_BYTES) {
      uploadIsTooLarge = true;
      request.destroy();
      return;
    }
    receivedChunks.push(chunk);
  });
  request.on('end', () => {
    if (uploadIsTooLarge) return;
    try {
      const slidePath = path.join(SLIDES_DIRECTORY, fileName);
      const replacedExistingSlide = fs.existsSync(slidePath);
      fs.writeFileSync(slidePath, Buffer.concat(receivedChunks));
      reloadSlidesKeepingCaptions();
      broadcastState();
      sendJson(response, { fileName, replacedExistingSlide, slideCount: classroom.slides.length });
    } catch (error) {
      sendJson(response, { error: `Could not save the slide: ${error.message}` }, 500);
    }
  });
  request.on('error', () => {
    if (!response.headersSent && !uploadIsTooLarge) sendJson(response, { error: 'The upload was interrupted' }, 400);
  });
  request.on('close', () => {
    if (uploadIsTooLarge && !response.headersSent) sendJson(response, { error: 'Slide is too large' }, 413);
  });
}

function clearSlides() {
  for (const slide of classroom.slides) fs.rmSync(path.join(SLIDES_DIRECTORY, slide.fileName), { force: true });
  fs.rmSync(CAPTIONS_FILE, { force: true });
  classroom.slides = [];
  classroom.liveSlideIndex = 0;
  resetSession();
  broadcastState();
}

const pageFileByRoute = {
  '/': 'student.html',
  '/lecturer': 'lecturer.html',
  '/screen': 'screen.html',
};

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const route = requestUrl.pathname;
  try {
    if (request.method === 'GET' && pageFileByRoute[route]) {
      sendFile(response, path.join(PUBLIC_DIRECTORY, pageFileByRoute[route]));
      return;
    }
    if (request.method === 'GET' && route === '/api/join') {
      const joinUrl = findJoinUrl(request);
      const qrCodeSvg = await QRCode.toString(joinUrl, { type: 'svg', margin: 1 });
      sendJson(response, { joinUrl, qrCodeSvg });
      return;
    }
    if (request.method === 'GET' && route.startsWith('/static/')) {
      sendFile(response, resolveInside(PUBLIC_DIRECTORY, decodeURIComponent(route.slice('/static/'.length))));
      return;
    }
    if (request.method === 'GET' && route.startsWith('/slides/')) {
      sendFile(response, resolveInside(SLIDES_DIRECTORY, decodeURIComponent(route.slice('/slides/'.length))));
      return;
    }
    if (route === '/api/slides' && (request.method === 'POST' || request.method === 'DELETE')) {
      if (!isLecturerRequest(requestUrl)) {
        sendJson(response, { error: 'Wrong lecturer key' }, 403);
        return;
      }
      if (request.method === 'POST') {
        receiveSlide(request, response, requestUrl.searchParams.get('fileName'));
      } else {
        clearSlides();
        sendJson(response, { slideCount: 0 });
      }
      return;
    }
    sendJson(response, { error: 'Not found' }, 404);
  } catch (error) {
    if (!response.headersSent) sendJson(response, { error: error.message }, 500);
  }
});

const webSocketServer = new WebSocketServer({ server });

webSocketServer.on('connection', (socket) => {
  socket.role = null;
  socket.isAlive = true;
  socket.on('pong', () => {
    socket.isAlive = true;
  });
  socket.on('message', (rawMessage) => {
    let message;
    try {
      message = JSON.parse(rawMessage);
    } catch {
      return;
    }
    if (message.type === 'hello') {
      handleHello(socket, message);
    } else if (socket.role === 'student') {
      handleStudentMessage(socket, message);
    } else if (socket.role === 'lecturer') {
      handleLecturerMessage(message);
    }
  });
  socket.on('close', () => {
    if (socket.role) socketsByRole[socket.role].delete(socket);
    broadcastSignal();
  });
});

setInterval(evaluateLight, SIGNAL_CHECK_INTERVAL_MILLISECONDS);

setInterval(() => {
  for (const socket of webSocketServer.clients) {
    if (!socket.isAlive) {
      socket.terminate();
      continue;
    }
    socket.isAlive = false;
    socket.ping();
  }
}, KEEP_ALIVE_INTERVAL_MILLISECONDS);

function printLinks() {
  const localAddress = `http://localhost:${PORT}`;
  console.log('');
  console.log('Screen in Your Hand v1 is running.');
  console.log(`  Students join at:     ${findJoinUrl()}`);
  console.log(`  Room screen:          ${localAddress}/screen`);
  console.log(`  Lecturer dashboard:   ${localAddress}/lecturer?key=${LECTURER_KEY}`);
  if (publicBaseUrl) {
    console.log(`  Lecturer from phone:  ${publicBaseUrl}/lecturer?key=${LECTURER_KEY}   (keep this one private)`);
  } else if (!process.env.HOST_IP) {
    const otherAddresses = listLocalNetworkAddresses().slice(1);
    if (otherAddresses.length > 0) {
      console.log('');
      console.log('  If phones cannot open the student link, try one of these addresses instead:');
      for (const { interfaceName, address } of otherAddresses) {
        console.log(`    http://${address}:${PORT}/   (${interfaceName})`);
      }
      console.log('  To fix the QR code to one of them, start with HOST_IP=<address>.');
    }
  }
  console.log('');
}

async function startPublicTunnel() {
  let cloudflared;
  try {
    cloudflared = require('cloudflared');
  } catch {
    console.log('Online mode needs the cloudflared package. Run "npm install" again, then "npm run online".');
    return;
  }
  if (!fs.existsSync(cloudflared.bin)) {
    console.log('Downloading the Cloudflare tunnel tool (first time only)...');
    await cloudflared.install(cloudflared.bin);
  }
  console.log('Opening a public link through Cloudflare (takes about 10 seconds)...');
  const tunnel = cloudflared.Tunnel.quick(`http://localhost:${PORT}`);
  let tunnelUrl = '';
  let tunnelIsConnected = false;
  tunnel.on('url', (reportedUrl) => {
    const isTunnelAddress = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?$/i.test(reportedUrl);
    if (isTunnelAddress && !/^https:\/\/api\./i.test(reportedUrl)) tunnelUrl = removeTrailingSlash(reportedUrl);
  });
  tunnel.once('connected', () => {
    if (!tunnelUrl) return;
    tunnelIsConnected = true;
    publicBaseUrl = tunnelUrl;
    broadcastJoinChange();
    console.log('Public link is ready. Phones can join from any network (Wi-Fi or mobile data).');
    printLinks();
  });
  tunnel.on('exit', () => {
    publicBaseUrl = removeTrailingSlash(process.env.PUBLIC_URL || '');
    broadcastJoinChange();
    if (tunnelIsConnected) {
      console.log('The public link stopped. Stop the server (Ctrl + C) and run "npm run online" again.');
    } else {
      console.log('Could not open a public link. Check that this laptop has internet, then try again.');
      console.log('Until then, the app still works when the phones are on the same Wi-Fi as this laptop:');
    }
    printLinks();
  });
  tunnel.on('error', (error) => console.log(`Public link problem: ${error.message}`));
  const stopTunnel = () => {
    tunnel.stop();
    process.exit(0);
  };
  process.once('SIGINT', stopTunnel);
  process.once('SIGTERM', stopTunnel);
}

server.listen(PORT, '0.0.0.0', () => {
  if (IS_ONLINE_MODE && !publicBaseUrl) {
    startPublicTunnel().catch((error) => {
      console.log(`Could not open the public link: ${error.message}`);
      console.log('The app still works on the same Wi-Fi with the links below.');
      printLinks();
    });
  } else {
    printLinks();
  }
});
