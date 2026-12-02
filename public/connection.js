const RECONNECT_DELAY_MILLISECONDS = 2000;

function connectToClassroom({ buildHello, onMessage, onConnectionChange }) {
  let socket = null;

  function open() {
    const socketProtocol = location.protocol === 'https:' ? 'wss' : 'ws';
    socket = new WebSocket(`${socketProtocol}://${location.host}`);
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'hello', ...buildHello() }));
      if (onConnectionChange) onConnectionChange(true);
    });
    socket.addEventListener('message', (event) => {
      try {
        onMessage(JSON.parse(event.data));
      } catch (error) {
        console.error(error);
      }
    });
    socket.addEventListener('close', () => {
      if (onConnectionChange) onConnectionChange(false);
      setTimeout(open, RECONNECT_DELAY_MILLISECONDS);
    });
  }

  open();

  return {
    send(message) {
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message));
        return true;
      }
      return false;
    },
  };
}

function readStoredValue(storageKey, fallbackValue) {
  try {
    const storedValue = localStorage.getItem(storageKey);
    return storedValue === null ? fallbackValue : JSON.parse(storedValue);
  } catch {
    return fallbackValue;
  }
}

function writeStoredValue(storageKey, value) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    return;
  }
}
