// ============================================================
//  Tilt Racer — phone controller
//  Sends one number (axis) to the big screen. That's it.
// ============================================================

const $ = (id) => document.getElementById(id);

const el = {
  app: $('app'),
  statusDot: $('status-dot'),
  statusText: $('status-text'),
  nameChip: $('name-chip'),
  meName: $('me-name'),
  meDot: $('me-dot'),
  editIcon: document.querySelector('.edit-icon'),

  joinScreen: $('join-screen'),
  roomInput: $('room-input'),
  joinBtn: $('join-btn'),

  driveScreen: $('drive-screen'),
  tiltBtn: $('tilt-btn'),
  calibrateBtn: $('calibrate-btn'),
  invertBtn: $('invert-btn'),
  tiltHint: $('tilt-hint'),
  tiltKnob: $('tilt-knob'),
  pedalLeft: $('pedal-left'),
  pedalRight: $('pedal-right'),
  footHint: $('foot-hint'),

  messageScreen: $('message-screen'),
  msgIcon: $('msg-icon'),
  msgTitle: $('msg-title'),
  msgBody: $('msg-body'),
  msgBtn: $('msg-btn'),

  toast: $('toast'),
};

const KEYS = {
  room: 'tilt-racer:room',
  name: 'tilt-racer:name',
  pid: 'tilt-racer:pid',
  invert: 'tilt-racer:invert',
};

const params = new URLSearchParams(location.search);

const state = {
  room: (params.get('room') || localStorage.getItem(KEYS.room) || '').toUpperCase().slice(0, 6),
  playerId: localStorage.getItem(KEYS.pid) || '',
  name: localStorage.getItem(KEYS.name) || `Racer ${Math.floor(10 + Math.random() * 89)}`,
  color: '#4dd2ff',
  connected: false,
  phase: 'lobby',
};

let ws = null;
let socketRoom = '';
let retry = 0;
let retryTimer = null;
let held = 0; // -1, 0, 1 from pedals / keyboard
let wakeLock = null;
let interacted = false; // haptics are ignored by browsers until the first tap

document.addEventListener('pointerdown', () => { interacted = true; }, { capture: true });

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

if (!state.playerId) {
  state.playerId = crypto.randomUUID ? crypto.randomUUID() : `p-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  localStorage.setItem(KEYS.pid, state.playerId);
}
// Keep the generated name stable across reloads.
localStorage.setItem(KEYS.name, state.name);

// ── Small UI helpers ────────────────────────────────────────
let toastTimer = null;
function toast(text) {
  el.toast.textContent = text;
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2600);
}

function setStatus(kind, text) {
  el.statusDot.className = `status-dot ${kind}`;
  el.statusText.textContent = text;
}

function showJoin(prefill = '') {
  el.joinScreen.hidden = false;
  el.driveScreen.hidden = true;
  el.roomInput.value = prefill || state.room || '';
  setTimeout(() => el.roomInput.focus(), 200);
}

function showDrive() {
  el.joinScreen.hidden = true;
  el.driveScreen.hidden = false;
}

function setMeColor(color) {
  state.color = color;
  el.meDot.style.background = color;
  el.meDot.style.boxShadow = `0 0 12px ${color}`;
}

el.meName.textContent = state.name;

// ── Name editing ────────────────────────────────────────────
el.nameChip.addEventListener('click', () => {
  if (el.nameChip.querySelector('input')) return;
  const input = document.createElement('input');
  input.className = 'name-input';
  input.type = 'text';
  input.maxLength = 18;
  input.value = state.name;
  input.autocomplete = 'off';
  el.meName.hidden = true;
  el.nameChip.insertBefore(input, el.editIcon);
  input.focus();
  input.select();

  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const value = input.value.trim().slice(0, 18);
    input.remove();
    el.meName.hidden = false;
    if (commit && value) {
      state.name = value;
      el.meName.textContent = value;
      localStorage.setItem(KEYS.name, value);
      send({ t: 'ctrl:rename', name: value });
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('pointerdown', (e) => e.stopPropagation());
});

// ── Networking ──────────────────────────────────────────────
function send(payload) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function connect() {
  clearTimeout(retryTimer);
  if (!state.room) {
    showJoin();
    setStatus('', 'No room');
    return;
  }

  // Already connected (or connecting) to this room — don't open a second socket.
  if (ws && socketRoom === state.room && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  socketRoom = state.room;

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  let socket;
  try {
    socket = new WebSocket(`${proto}://${location.host}/ws`);
  } catch {
    scheduleRetry();
    return;
  }
  ws = socket;
  setStatus('', 'Connecting…');

  socket.onopen = () => {
    retry = 0;
    send({
      t: 'ctrl:join',
      code: state.room,
      playerId: state.playerId,
      name: state.name,
    });
  };

  socket.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    onMessage(msg);
  };

  socket.onclose = () => {
    state.connected = false;
    setStatus('offline', 'Reconnecting…');
    scheduleRetry();
  };

  socket.onerror = () => socket.close();
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  const wait = Math.min(5000, 500 * 2 ** Math.min(retry++, 4));
  retryTimer = setTimeout(connect, wait);
}

function onMessage(msg) {
  switch (msg.t) {
    case 'joined':
      state.connected = true;
      state.playerId = msg.playerId;
      localStorage.setItem(KEYS.pid, msg.playerId);
      localStorage.setItem(KEYS.room, msg.roomCode || state.room);
      state.name = msg.name || state.name;
      el.meName.textContent = state.name;
      setMeColor(msg.color || '#4dd2ff');
      setStatus('online', `Room ${msg.roomCode || state.room}`);
      showDrive();
      renderPhase('lobby');
      requestWakeLock();
      send({ t: 'ctrl:rename', name: state.name });
      break;

    case 'players':
      if (Array.isArray(msg.players)) {
        el.footHint.textContent =
          msg.players.length === 1
            ? 'You are the only racer — waiting for others…'
            : `${msg.players.length} racers ready`;
      }
      break;

    case 'phase':
      renderPhase(msg.phase);
      break;

    case 'haptic':
      if (interacted && navigator.vibrate) {
        try { navigator.vibrate(msg.pattern || 40); } catch { /* ignore */ }
      }
      break;

    case 'host:gone':
      state.connected = false;
      setStatus('offline', 'Host disconnected');
      showMessage('🔌', 'Host disconnected', 'The big screen stopped. Waiting for it to come back…', false);
      scheduleRetry();
      break;

    case 'error': {
      const messages = {
        'no-room': 'That room code does not exist. Check the big screen.',
        'no-host': 'The big screen is not ready yet. Try again in a second.',
        'room-full': 'This race is full (8 phones max).',
      };
      toast(messages[msg.error] || 'Something went wrong.');
      if (msg.error === 'no-room') {
        state.connected = false;
        localStorage.removeItem(KEYS.room);
        state.room = '';
        showJoin(el.roomInput.value);
        setStatus('', 'Not joined');
      }
      break;
    }
  }
}

// ── Phase UI ────────────────────────────────────────────────
function renderPhase(phase) {
  state.phase = phase;

  if (phase === 'lobby') {
    hideMessage();
    el.footHint.textContent = 'Waiting for the host to start…';
  } else if (phase === 'countdown') {
    hideMessage();
    el.footHint.textContent = 'Get ready…';
    pulseOnce([20]);
  } else if (phase === 'playing') {
    hideMessage();
    el.footHint.textContent = 'Hold and release the pedals to steer';
  } else if (phase === 'out') {
    showMessage('💥', "You're out", 'Watch the big screen — next race starts soon.', true);
    pulseOnce([120, 60, 160]);
  } else if (phase === 'results') {
    showMessage('🏁', 'Race over', 'Check the big screen for results.', true);
  }
}

function pulseOnce(pattern) {
  if (!interacted || !navigator.vibrate) return;
  try { navigator.vibrate(pattern); } catch { /* ignore */ }
}

function showMessage(icon, title, body, dismissable) {
  el.msgIcon.textContent = icon;
  el.msgTitle.textContent = title;
  el.msgBody.textContent = body;
  el.msgBtn.hidden = !dismissable;
  el.msgBtn.textContent = 'Dismiss';
  el.messageScreen.hidden = false;
}

function hideMessage() {
  el.messageScreen.hidden = true;
}

el.msgBtn.addEventListener('click', () => {
  hideMessage();
});

// ── Tilt ────────────────────────────────────────────────────
const tilt = {
  enabled: false,
  listening: false,
  raw: 0,
  neutral: 0,
  calibrated: false,
  invert: localStorage.getItem(KEYS.invert) === '1',
  last: 0,
  sensorSeen: false,
};

function orientationAngle() {
  const a = screen.orientation?.angle;
  if (typeof a === 'number') return a;
  return typeof window.orientation === 'number' ? window.orientation : 0;
}

function onOrientation(e) {
  if (typeof e.gamma !== 'number' && typeof e.beta !== 'number') return;
  const angle = orientationAngle();
  let raw;
  switch (angle) {
    case 90: raw = -e.beta; break;
    case -90:
    case 270: raw = e.beta; break;
    case 180: raw = -e.gamma; break;
    default: raw = e.gamma; break;
  }
  if (!Number.isFinite(raw)) return;

  tilt.raw = raw;
  tilt.last = performance.now();
  tilt.sensorSeen = true;
  if (!tilt.calibrated) {
    tilt.neutral = raw;
    tilt.calibrated = true;
  }
}

function tiltAxis() {
  if (!tilt.enabled) return null;
  if (performance.now() - tilt.last > 900) return null;
  let v = (tilt.raw - tilt.neutral) / 20;
  if (tilt.invert) v = -v;
  v = clamp(v, -1, 1);
  const dz = 0.1;
  if (Math.abs(v) < dz) return 0;
  return Math.sign(v) * Math.min(1, (Math.abs(v) - dz) / (1 - dz));
}

async function enableTilt() {
  if (tilt.enabled) {
    disableTilt();
    return;
  }
  if (!window.isSecureContext) {
    toast('Tilt needs the https:// link. Pedals still work.');
    return;
  }
  if (typeof DeviceOrientationEvent === 'undefined') {
    toast('This device has no motion sensor. Use the pedals.');
    return;
  }

  try {
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      const permission = await DeviceOrientationEvent.requestPermission();
      if (permission !== 'granted') {
        toast('Motion access denied. The pedals still work.');
        return;
      }
    }
  } catch {
    toast('Could not enable motion. Use the pedals.');
    return;
  }

  window.addEventListener('deviceorientation', onOrientation);
  tilt.enabled = true;
  tilt.calibrated = false;
  tilt.sensorSeen = false;
  tilt.last = performance.now();
  el.tiltBtn.textContent = 'Tilt on';
  el.tiltBtn.classList.add('on');
  el.calibrateBtn.hidden = false;
  el.invertBtn.hidden = false;
  el.tiltHint.textContent = 'Hold the phone the way you will race, then roll to steer.';
  pulseOnce([15]);

  setTimeout(() => {
    if (!tilt.sensorSeen) {
      toast('No motion data — this device/browser blocks it. Pedals still work.');
      disableTilt();
    }
  }, 1800);
}

function disableTilt() {
  window.removeEventListener('deviceorientation', onOrientation);
  tilt.enabled = false;
  el.tiltBtn.textContent = 'Enable tilt';
  el.tiltBtn.classList.remove('on');
  el.calibrateBtn.hidden = true;
  el.invertBtn.hidden = true;
  el.tiltHint.textContent = 'Hold the phone flat, then roll it left or right. No sensor? Use the pedals below.';
}

el.tiltBtn.addEventListener('click', enableTilt);

el.calibrateBtn.addEventListener('click', () => {
  tilt.neutral = tilt.raw;
  tilt.calibrated = true;
  toast('Neutral point set');
  pulseOnce([12]);
});

el.invertBtn.addEventListener('click', () => {
  tilt.invert = !tilt.invert;
  localStorage.setItem(KEYS.invert, tilt.invert ? '1' : '0');
  el.invertBtn.textContent = tilt.invert ? 'Inverted ✓' : 'Invert';
  el.invertBtn.classList.toggle('on', tilt.invert);
  toast(tilt.invert ? 'Steering reversed' : 'Steering normal');
});

// ── Pedals ──────────────────────────────────────────────────
function bindPedal(button, direction) {
  const press = (e) => {
    e.preventDefault();
    held = direction;
    button.classList.add('active');
    if (e.pointerId != null) {
      try { button.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    pulseOnce([8]);
  };
  const release = () => {
    button.classList.remove('active');
    if (held === direction) held = 0;
  };

  button.addEventListener('pointerdown', press);
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
  button.addEventListener('contextmenu', (e) => e.preventDefault());
}

bindPedal(el.pedalLeft, -1);
bindPedal(el.pedalRight, 1);

// Keyboard fallback (handy while testing on a laptop).
window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') held = -1;
  if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') held = 1;
});
window.addEventListener('keyup', (e) => {
  if (['ArrowLeft', 'ArrowRight', 'a', 'A', 'd', 'D'].includes(e.key)) held = 0;
});

// ── Input loop ──────────────────────────────────────────────
let lastSentAxis = 0;
let lastSentAt = 0;

function loop() {
  const tiltValue = tiltAxis();
  const axis = tiltValue !== null && Math.abs(tiltValue) > 0.001 ? tiltValue : held;
  const now = performance.now();

  const changed = Math.abs(axis - lastSentAxis) > 0.02;
  // Send on change; keep a slow heartbeat only while actively steering.
  if ((changed && now - lastSentAt > 40) || (axis !== 0 && now - lastSentAt > 220)) {
    send({ t: 'ctrl:input', axis: Math.round(axis * 1000) / 1000 });
    lastSentAxis = axis;
    lastSentAt = now;
  }

  // Visual feedback
  el.tiltKnob.style.left = `${50 + axis * 38}%`;

  requestAnimationFrame(loop);
}

// ── Join flow ───────────────────────────────────────────────
function joinFromInput() {
  const code = el.roomInput.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (!code) {
    toast('Type the code from the big screen');
    return;
  }
  state.room = code;
  retry = 0;
  connect();
}

el.joinBtn.addEventListener('click', joinFromInput);
el.roomInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    joinFromInput();
  }
});
el.roomInput.addEventListener('input', () => {
  el.roomInput.value = el.roomInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});

// ── Screen wake lock ────────────────────────────────────────
async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    /* battery saver or unsupported */
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    wakeLock?.release?.().catch(() => {});
    wakeLock = null;
  } else {
    requestWakeLock();
    if (ws?.readyState !== WebSocket.OPEN) connect();
  }
});

// ── Fullscreen + landscape on first touch ──────────────────
let immersiveArmed = true;
document.addEventListener(
  'pointerdown',
  async () => {
    if (!immersiveArmed) return;
    immersiveArmed = false;
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      }
    } catch {
      /* iOS and some browsers refuse — fine */
    }
    try {
      await screen.orientation?.lock?.('landscape');
    } catch {
      /* lock needs fullscreen; ignore */
    }
  },
  { once: true }
);

// ── Boot ────────────────────────────────────────────────────
// Debug handle: inspect live controller state from the console.
window.__tiltRacer = {
  state,
  tilt,
  get socket() { return ws; },
  get held() { return held; },
  send,
};

// Plain HTTP on a LAN address cannot use motion sensors. Say so up front.
if (!window.isSecureContext) {
  el.tiltBtn.disabled = true;
  el.tiltBtn.textContent = 'Tilt needs HTTPS';
  el.tiltHint.textContent =
    'Open the https:// link shown on the big screen (accept its certificate once) to steer by tilt. The pedals work right now.';
}

if (tilt.invert) {
  el.invertBtn.textContent = 'Inverted ✓';
  el.invertBtn.classList.add('on');
}

if (state.room) {
  showDrive();
  connect();
} else {
  showJoin();
  setStatus('', 'Not joined');
}

requestAnimationFrame(loop);
