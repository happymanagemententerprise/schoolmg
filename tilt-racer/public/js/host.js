// ============================================================
//  Tilt Racer — big-screen host
//  Authoritative game state. Phones are dumb input devices.
// ============================================================

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d', { alpha: false });

const el = {
  lobby: document.getElementById('lobby'),
  countdown: document.getElementById('countdown'),
  results: document.getElementById('results'),
  qr: document.getElementById('qr'),
  roomCode: document.getElementById('room-code'),
  joinUrl: document.getElementById('join-url'),
  joinHint: document.getElementById('join-hint'),
  playerList: document.getElementById('player-list'),
  playerCount: document.getElementById('player-count'),
  startBtn: document.getElementById('start-btn'),
  fullscreenBtn: document.getElementById('fullscreen-btn'),
  muteBtn: document.getElementById('mute-btn'),
  conn: document.getElementById('conn'),
  connLabel: document.getElementById('conn-label'),
  hud: document.getElementById('hud'),
  hudList: document.getElementById('hud-list'),
  countNum: document.getElementById('count-num'),
  resultsTitle: document.getElementById('results-title'),
  resultsSub: document.getElementById('results-sub'),
  resultsList: document.getElementById('results-list'),
  againBtn: document.getElementById('again-btn'),
  backBtn: document.getElementById('back-btn'),
  netNote: document.getElementById('net-note'),
};

const MAX_PLAYERS = 8;
const START_LIVES = 3;
const RACE_SECONDS = 120;
const STORAGE_ROOM = 'tilt-racer:room';
const STORAGE_MUTE = 'tilt-racer:mute';

// ── Game state ──────────────────────────────────────────────
const G = {
  phase: 'lobby', // lobby | countdown | playing | results
  players: new Map(),
  obstacles: [],
  particles: [],
  scroll: 0,
  speed: 0,
  elapsed: 0,
  spawnIn: 1.2,
  shake: 0,
  flash: 0,
  last: 0,
  countdownStep: 0,
  endAt: 0,
};

let view = { W: 0, H: 0, dpr: 1, roadW: 0, roadX: 0, carW: 0, carH: 0, playerY: 0 };

// ── Sound ───────────────────────────────────────────────────
const sfx = {
  ctx: null,
  muted: localStorage.getItem(STORAGE_MUTE) === '1',
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx?.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },
  tone(freq, dur = 0.12, type = 'sine', gain = 0.05, slide = 0) {
    if (this.muted) return;
    const ac = this.ensure();
    if (!ac) return;
    const t = ac.currentTime;
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(ac.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  },
  crash() {
    if (this.muted) return;
    const ac = this.ensure();
    if (!ac) return;
    const t = ac.currentTime;
    const len = Math.floor(ac.sampleRate * 0.28);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
    const src = ac.createBufferSource();
    const g = ac.createGain();
    src.buffer = buf;
    g.gain.value = 0.16;
    src.connect(g).connect(ac.destination);
    src.start(t);
  },
  updateMuteButton() {
    el.muteBtn.textContent = this.muted ? '🔇' : '🔊';
    el.muteBtn.setAttribute('aria-pressed', String(this.muted));
  },
  toggle() {
    this.muted = !this.muted;
    localStorage.setItem(STORAGE_MUTE, this.muted ? '1' : '0');
    this.updateMuteButton();
    if (!this.muted) this.tone(660, 0.08, 'triangle', 0.05, 220);
  },
};

// ── Networking ──────────────────────────────────────────────
const net = {
  ws: null,
  code: localStorage.getItem(STORAGE_ROOM) || '',
  joined: false,
  retry: 0,
  timer: null,
  info: null,

  connect() {
    clearTimeout(this.timer);
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws;
    try {
      ws = new WebSocket(`${proto}://${location.host}/ws`);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    setConn('connecting', 'Connecting…');

    ws.onopen = () => {
      this.retry = 0;
      setConn('online', 'Connected');
      ws.send(JSON.stringify({ t: 'host:create', code: this.code || undefined }));
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      onMessage(msg);
    };

    ws.onclose = () => {
      this.joined = false;
      setConn('offline', 'Reconnecting…');
      this.scheduleRetry();
    };

    ws.onerror = () => ws.close();
  },

  scheduleRetry() {
    clearTimeout(this.timer);
    const wait = Math.min(4000, 400 * 2 ** Math.min(this.retry++, 5));
    this.timer = setTimeout(() => this.connect(), wait);
  },

  send(payload) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  },

  toPlayer(playerId, msg) {
    this.send({ t: 'to', playerId, msg });
  },

  broadcast(msg) {
    this.send({ t: 'broadcast', msg });
  },
};

function setConn(state, label) {
  el.conn.dataset.state = state;
  el.connLabel.textContent = label;
}

async function loadInfo() {
  try {
    const res = await fetch('/api/info', { cache: 'no-store' });
    net.info = await res.json();
  } catch {
    net.info = null;
  }
}

function updateJoinPanel() {
  if (!net.code) return;
  el.roomCode.textContent = net.code;

  const ip = net.info?.ip || location.hostname;
  const httpsPort = net.info?.httpsPort || 3443;
  const httpPort = net.info?.httpPort || 3000;
  const secureUrl = `https://${ip}:${httpsPort}/c?room=${net.code}`;
  const plainUrl = `http://${ip}:${httpPort}/c?room=${net.code}`;

  const canTls = Boolean(net.info?.tls);
  const url = canTls ? secureUrl : plainUrl;

  if (!el.qr.dataset.src || el.qr.dataset.src !== url) {
    el.qr.dataset.src = url;
    el.qr.src = `/qr?text=${encodeURIComponent(url)}`;
  }
  el.joinUrl.href = url;
  el.joinUrl.textContent = url;
  el.joinHint.innerHTML = canTls
    ? `Accept the certificate warning once → tap <em>Enable tilt</em>. No sensors? Use the on-screen buttons.`
    : `Open the link and use the on-screen buttons. <em>Tilt needs HTTPS</em> — restart the server without errors to enable it.`;
  el.netNote.textContent = canTls
    ? 'Phone and this screen must be on the same Wi-Fi.'
    : 'Same Wi-Fi required. Tilt is unavailable without HTTPS.';

  // Small helper link for devices that refuse the certificate.
  el.joinUrl.title = canTls ? `No HTTPS? ${plainUrl}` : plainUrl;
}

// ── Incoming messages ───────────────────────────────────────
function onMessage(msg) {
  switch (msg.t) {
    case 'room':
      net.code = msg.code;
      net.joined = true;
      localStorage.setItem(STORAGE_ROOM, msg.code);
      updateJoinPanel();
      // Tell phones what the current phase is (covers a host refresh mid-game).
      net.broadcast({ t: 'phase', phase: G.phase });
      break;

    case 'players':
      syncPlayers(msg.players || []);
      break;

    case 'input': {
      const p = G.players.get(msg.playerId);
      if (!p) return;
      p.axis = Math.max(-1, Math.min(1, Number(msg.axis) || 0));
      p.lastInput = performance.now();
      break;
    }

    case 'left': {
      const p = G.players.get(msg.playerId);
      if (!p) return;
      if (G.phase === 'playing' && p.alive) {
        // Let a dropped phone keep racing until it crashes.
        p.connected = false;
      } else {
        G.players.delete(msg.playerId);
      }
      renderLobbyPlayers();
      break;
    }

    case 'error':
      if (msg.error === 'room-in-use') {
        localStorage.removeItem(STORAGE_ROOM);
        net.code = '';
        net.retry = 0;
        setTimeout(() => net.connect(), 250);
      }
      break;
  }
}

function syncPlayers(list) {
  const seen = new Set();
  const added = [];
  for (const remote of list) {
    seen.add(remote.id);
    const existing = G.players.get(remote.id);
    if (existing) {
      existing.name = remote.name;
      existing.color = remote.color;
      existing.connected = true;
    } else {
      G.players.set(remote.id, makePlayer(remote));
      added.push(remote.id);
    }
  }
  for (const [id, p] of G.players) {
    if (!seen.has(id) && G.phase === 'lobby') G.players.delete(id);
  }
  // A phone that joins mid-race needs to know where we are.
  for (const id of added) net.toPlayer(id, { t: 'phase', phase: G.phase });
  renderLobbyPlayers();
}

function makePlayer({ id, name, color }) {
  return {
    id,
    name,
    color,
    x: 0.5 + (Math.random() - 0.5) * 0.12,
    axis: 0,
    smooth: 0,
    lives: START_LIVES,
    score: 0,
    alive: true,
    invulnUntil: 0,
    lastInput: performance.now(),
    connected: true,
    wobble: Math.random() * Math.PI * 2,
  };
}

// ── Lobby rendering ─────────────────────────────────────────
function renderLobbyPlayers() {
  const players = [...G.players.values()];
  el.playerCount.textContent = `${players.length} / ${MAX_PLAYERS}`;
  el.startBtn.disabled = players.length === 0 || G.phase !== 'lobby';

  if (players.length === 0) {
    el.playerList.innerHTML = `<li class="empty-state" id="players-empty"><span class="pulse-dot"></span>Waiting for phones to join…</li>`;
    return;
  }

  el.playerList.innerHTML = players
    .map(
      (p) => `
        <li class="player" style="--c:${p.color}">
          <span class="chip-dot"></span>
          <span class="player-name">${escapeHtml(p.name)}</span>
          <span class="player-tag">ready</span>
        </li>`
    )
    .join('');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ── HUD ─────────────────────────────────────────────────────
let hudTimer = 0;
function renderHud() {
  const players = [...G.players.values()].sort((a, b) => b.score - a.score || b.lives - a.lives);
  el.hudList.innerHTML = players
    .map(
      (p) => `
      <li class="hud-row ${p.alive ? '' : 'out'}" style="--c:${p.color}">
        <span class="hud-dot"></span>
        <span class="hud-name">${escapeHtml(p.name)}${p.connected ? '' : ' ⚠'}</span>
        <span class="hud-lives">${p.alive ? '♥'.repeat(p.lives) : '—'}</span>
        <span class="hud-score">${Math.floor(p.score)}</span>
      </li>`
    )
    .join('');
}

// ── View sizing ─────────────────────────────────────────────
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = canvas.clientWidth || window.innerWidth;
  const H = canvas.clientHeight || window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const roadW = Math.min(W * 0.52, H * 0.72, 780);
  const carW = roadW * 0.1;
  view = {
    W,
    H,
    dpr,
    roadW,
    roadX: (W - roadW) / 2,
    carW,
    carH: carW * 1.62,
    playerY: H - carW * 3.1,
  };
}

window.addEventListener('resize', resize);

// ── Race lifecycle ──────────────────────────────────────────
function setPhase(phase) {
  G.phase = phase;
  el.lobby.hidden = phase !== 'lobby';
  el.countdown.hidden = phase !== 'countdown';
  el.results.hidden = phase !== 'results';
  el.hud.hidden = phase !== 'playing' && phase !== 'countdown';

  if (phase === 'lobby') {
    el.hud.hidden = true;
    renderLobbyPlayers();
  }
}

function resetRace() {
  G.obstacles = [];
  G.particles = [];
  G.scroll = 0;
  G.speed = 0;
  G.elapsed = 0;
  G.spawnIn = 1.1;
  G.shake = 0;
  G.flash = 0;
  G.endAt = 0;

  for (const p of G.players.values()) {
    p.x = 0.5;
    p.axis = 0;
    p.smooth = 0;
    p.lives = START_LIVES;
    p.score = 0;
    p.alive = true;
    p.invulnUntil = 0;
    p.connected = true;
  }
}

function startRace() {
  if (G.players.size === 0) return;
  if (G.phase === 'countdown') return; // ignore double Space while counting down
  sfx.ensure();
  resetRace();
  setPhase('countdown');
  net.broadcast({ t: 'phase', phase: 'countdown' });

  const steps = ['3', '2', '1', 'GO!'];
  G.countdownStep = 0;
  el.countNum.textContent = steps[0];
  sfx.tone(420, 0.12, 'square', 0.05);

  const tick = () => {
    G.countdownStep++;
    if (G.countdownStep >= steps.length) {
      setPhase('playing');
      net.broadcast({ t: 'phase', phase: 'playing' });
      G.last = performance.now();
      return;
    }
    el.countNum.textContent = steps[G.countdownStep];
    // retrigger the pop animation
    el.countNum.style.animation = 'none';
    void el.countNum.offsetWidth;
    el.countNum.style.animation = '';
    sfx.tone(G.countdownStep === 3 ? 880 : 520, 0.1, 'square', G.countdownStep === 3 ? 0.09 : 0.05);
    setTimeout(tick, G.countdownStep === 3 ? 650 : 780);
  };
  setTimeout(tick, 900);
}

function endRace() {
  setPhase('results');
  net.broadcast({ t: 'phase', phase: 'results' });
  renderResults();
}

function backToLobby() {
  setPhase('lobby');
  net.broadcast({ t: 'phase', phase: 'lobby' });
  resetRace();
  G.hud.hidden = true;
}

function renderResults() {
  const ranked = [...G.players.values()].sort((a, b) => {
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    return b.score - a.score;
  });
  const winner = ranked[0];
  el.resultsTitle.textContent = winner ? `${winner.name} wins!` : 'Race over';
  el.resultsSub.textContent = winner
    ? `${Math.floor(winner.score)} points · ${winner.lives} ${winner.lives === 1 ? 'life' : 'lives'} left`
    : 'No racers on the track.';

  el.resultsList.innerHTML = ranked
    .map(
      (p, i) => `
      <li class="result-row ${i === 0 ? 'winner' : ''}">
        <span class="result-rank">${i + 1}</span>
        <span class="chip-dot" style="--c:${p.color}"></span>
        <span class="player-name">${escapeHtml(p.name)}</span>
        <span class="result-score">${Math.floor(p.score)}</span>
      </li>`
    )
    .join('');
}

// ── Simulation ──────────────────────────────────────────────
function tick(now) {
  const dt = Math.min(0.05, Math.max(0, (now - (G.last || now)) / 1000));
  G.last = now;

  if (G.phase === 'playing') update(dt);
  else if (G.phase === 'results') updateAmbient(dt);

  render(dt);
  requestAnimationFrame(tick);
}

function updateAmbient(dt) {
  G.scroll += 120 * dt;
  stepParticles(dt);
}

function update(dt) {
  G.elapsed += dt;
  const scale = view.H / 900;
  const base = 340 + Math.min(G.elapsed * 13, 560);
  G.speed = base * scale;
  if (G.shake > 0) G.shake = Math.max(0, G.shake - dt * 2.4);
  if (G.flash > 0) G.flash = Math.max(0, G.flash - dt * 2.2);

  G.scroll += G.speed * dt;

  // ── Players ──
  const pad = (view.carW / view.roadW) / 2 + 0.012;
  for (const p of G.players.values()) {
    if (!p.alive) continue;

    if (performance.now() - p.lastInput > 2500) p.axis = 0;
    const target = p.axis;
    p.smooth += (target - p.smooth) * Math.min(1, dt * 12);
    p.x += p.smooth * 0.92 * dt;
    p.x = Math.max(pad, Math.min(1 - pad, p.x));
    p.wobble += dt * (3 + Math.abs(p.smooth) * 6);

    p.score += dt * (26 + (G.speed / scale - 340) * 0.06);

    // ── Collisions ──
    const carCx = view.roadX + p.x * view.roadW;
    const carCy = view.playerY + view.carH / 2;
    const cw = view.carW * 0.72;
    const ch = view.carH * 0.74;

    for (const o of G.obstacles) {
      if (o.dead || o.passed) continue;
      const ox = view.roadX + o.x * view.roadW;
      const oy = o.y + o.h / 2;
      const ow = o.w * view.roadW * 0.72;
      const oh = o.h * 0.7;

      if (Math.abs(carCx - ox) < (cw + ow) / 2 && Math.abs(carCy - oy) < (ch + oh) / 2) {
        if (now() < p.invulnUntil) continue;
        crashPlayer(p, ox, oy);
        o.dead = true;
      }
    }
  }

  // ── Obstacles ──
  for (const o of G.obstacles) {
    o.y += G.speed * dt;
    if (!o.passed && o.y > view.playerY + view.carH * 0.6) {
      o.passed = true;
      // reward clean passes
      for (const p of G.players.values()) {
        if (!p.alive) continue;
        const passed = Math.abs(p.x - o.x) > (view.carW / view.roadW) * 0.9;
        if (passed) p.score += 12;
      }
    }
  }
  G.obstacles = G.obstacles.filter((o) => o.y < view.H + o.h * 2 && !o.dead);

  // ── Spawning ──
  G.spawnIn -= dt;
  if (G.spawnIn <= 0) {
    spawnRow();
    const interval = Math.max(0.44, 1.2 - G.elapsed * 0.011);
    G.spawnIn = interval * (0.82 + Math.random() * 0.36);
  }

  stepParticles(dt);

  // ── End conditions ──
  const alive = [...G.players.values()].filter((p) => p.alive);
  if (G.players.size > 0 && alive.length === 0 && !G.endAt) G.endAt = performance.now() + 1200;
  if (!G.endAt && G.elapsed >= RACE_SECONDS) G.endAt = performance.now();
  if (G.endAt && performance.now() >= G.endAt) {
    G.endAt = 0;
    endRace();
  }

  hudTimer += dt;
  if (hudTimer > 0.15) {
    hudTimer = 0;
    renderHud();
  }
}

function now() {
  return performance.now();
}

function crashPlayer(p, ox, oy) {
  p.lives--;
  p.invulnUntil = now() + 1900;
  G.shake = 1;
  G.flash = 0.55;
  sfx.crash();
  burst(ox, view.playerY + view.carH * 0.4, p.color, 22);

  net.toPlayer(p.id, { t: 'haptic', pattern: [35, 40, 90] });

  if (p.lives <= 0) {
    p.alive = false;
    burst(view.roadX + p.x * view.roadW, view.playerY, p.color, 34);
    net.toPlayer(p.id, { t: 'phase', phase: 'out' });
  }
}

function spawnRow() {
  const slots = 6;
  const cleared = Math.floor(Math.random() * (slots - 1)); // two adjacent open slots
  const width = 0.105;
  const hard = G.elapsed > 14;

  for (let i = 0; i < slots; i++) {
    if (i === cleared || i === cleared + 1) continue;
    if (!hard && Math.random() < 0.42) continue;
    if (hard && Math.random() < 0.12) continue;
    G.obstacles.push({
      x: (i + 0.5) / slots,
      w: width,
      y: -view.carH,
      h: view.carH * 0.72,
      kind: Math.random() < 0.72 ? 'cone' : 'barrel',
      passed: false,
      dead: false,
      seed: Math.random() * 100,
    });
  }
}

function burst(x, y, color, count) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const s = 60 + Math.random() * 260;
    G.particles.push({
      x,
      y,
      vx: Math.cos(a) * s,
      vy: Math.sin(a) * s - 60,
      life: 0.5 + Math.random() * 0.6,
      max: 1.1,
      size: 2 + Math.random() * 5,
      color,
    });
  }
}

function stepParticles(dt) {
  for (const part of G.particles) {
    part.life -= dt;
    part.x += part.vx * dt;
    part.y += part.vy * dt;
    part.vy += 620 * dt;
    part.vx *= 1 - dt * 1.6;
  }
  G.particles = G.particles.filter((p) => p.life > 0);
}

// ── Rendering ───────────────────────────────────────────────
function render() {
  const { W, H } = view;

  ctx.save();
  if (G.shake > 0) {
    const s = G.shake * 9;
    ctx.translate((Math.random() - 0.5) * s, (Math.random() - 0.5) * s);
  }

  drawBackground();
  drawRoad();

  // obstacles (far to near)
  for (const o of G.obstacles) drawObstacle(o);

  // cars
  const players = [...G.players.values()].sort((a, b) => (a.alive ? 1 : 0) - (b.alive ? 1 : 0));
  for (const p of players) drawPlayer(p);

  drawParticles();
  drawSpeedLines();

  ctx.restore();

  drawVignette();

  if (G.flash > 0) {
    ctx.fillStyle = `rgba(255, 70, 100, ${G.flash * 0.22})`;
    ctx.fillRect(0, 0, W, H);
  }
}

function drawBackground() {
  const { W, H } = view;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0a0e19');
  g.addColorStop(0.55, '#080b13');
  g.addColorStop(1, '#05070d');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // distant glow
  const glow = ctx.createRadialGradient(W / 2, H * 0.08, 0, W / 2, H * 0.08, H * 0.75);
  glow.addColorStop(0, 'rgba(77, 210, 255, 0.10)');
  glow.addColorStop(1, 'rgba(77, 210, 255, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // side speed streaks
  const period = 130;
  const offset = G.scroll % period;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
  ctx.lineWidth = 2;
  for (let y = -period + offset; y < H + period; y += period) {
    const drift = Math.sin(y * 0.01 + G.scroll * 0.001) * 18;
    ctx.beginPath();
    ctx.moveTo(0, y + drift);
    ctx.lineTo(view.roadX - 26, y + 34 + drift);
    ctx.moveTo(view.roadX + view.roadW + 26, y + 34 - drift);
    ctx.lineTo(W, y - drift);
    ctx.stroke();
  }
}

function drawRoad() {
  const { roadX, roadW, H } = view;

  const roadGrad = ctx.createLinearGradient(roadX, 0, roadX + roadW, 0);
  roadGrad.addColorStop(0, '#0c1019');
  roadGrad.addColorStop(0.5, '#171c29');
  roadGrad.addColorStop(1, '#0c1019');
  ctx.fillStyle = roadGrad;
  ctx.fillRect(roadX, 0, roadW, H);

  // subtle center sheen
  const sheen = ctx.createLinearGradient(roadX, 0, roadX + roadW, 0);
  sheen.addColorStop(0, 'rgba(255,255,255,0)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.035)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(roadX, 0, roadW, H);

  // curbs
  drawCurb(roadX - 12, 12);
  drawCurb(roadX + roadW - 12, 12);

  // edge glow lines
  ctx.shadowColor = 'rgba(77, 210, 255, 0.55)';
  ctx.shadowBlur = 16;
  ctx.fillStyle = 'rgba(120, 225, 255, 0.55)';
  ctx.fillRect(roadX - 2, 0, 3, H);
  ctx.fillRect(roadX + roadW - 1, 0, 3, H);
  ctx.shadowBlur = 0;

  // lane dashes
  const dash = 46;
  const gap = 54;
  const period = dash + gap;
  const offset = G.scroll % period;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  for (const f of [1 / 3, 2 / 3]) {
    const x = roadX + roadW * f - 2;
    for (let y = -period + offset; y < H + period; y += period) {
      roundRect(x, y, 4, dash, 2);
      ctx.fill();
    }
  }
}

function drawCurb(x, w) {
  const { H } = view;
  const seg = 46;
  const offset = G.scroll % (seg * 2);
  for (let y = -seg * 2 + offset; y < H + seg; y += seg) {
    const idx = Math.floor((y - offset) / seg);
    ctx.fillStyle = idx % 2 === 0 ? 'rgba(255, 77, 109, 0.85)' : 'rgba(240, 240, 255, 0.85)';
    ctx.fillRect(x, y, w, seg);
  }
}

function drawObstacle(o) {
  const x = view.roadX + o.x * view.roadW;
  const y = o.y;
  const w = o.w * view.roadW;
  const h = o.h;

  ctx.save();
  ctx.translate(x, y + h / 2);

  // shadow
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.ellipse(0, h * 0.42, w * 0.55, h * 0.16, 0, 0, Math.PI * 2);
  ctx.fill();

  if (o.kind === 'cone') {
    const bodyH = h * 0.82;
    const baseY = bodyH / 2;
    // cone body
    const grad = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
    grad.addColorStop(0, '#b5391c');
    grad.addColorStop(0.45, '#ff7a35');
    grad.addColorStop(1, '#c94618');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, -baseY);
    ctx.lineTo(w * 0.42, baseY);
    ctx.lineTo(-w * 0.42, baseY);
    ctx.closePath();
    ctx.fill();

    // white band
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.beginPath();
    ctx.moveTo(-w * 0.19, baseY * 0.14);
    ctx.lineTo(w * 0.19, baseY * 0.14);
    ctx.lineTo(w * 0.26, baseY * 0.52);
    ctx.lineTo(-w * 0.26, baseY * 0.52);
    ctx.closePath();
    ctx.fill();

    // base plate
    ctx.fillStyle = '#2a1a14';
    roundRect(-w * 0.52, baseY - h * 0.06, w * 1.04, h * 0.12, 4);
    ctx.fill();
  } else {
    // barrel / drum
    const bw = w * 0.8;
    const grad = ctx.createLinearGradient(-bw / 2, 0, bw / 2, 0);
    grad.addColorStop(0, '#3c1d2a');
    grad.addColorStop(0.4, '#ff4d6d');
    grad.addColorStop(1, '#5d2033');
    ctx.fillStyle = grad;
    roundRect(-bw / 2, -h / 2, bw, h, 7);
    ctx.fill();

    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.fillRect(-bw / 2, -h * 0.22, bw, h * 0.09);
    ctx.fillRect(-bw / 2, h * 0.12, bw, h * 0.09);

    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 2;
    roundRect(-bw / 2, -h / 2, bw, h, 7);
    ctx.stroke();
  }

  ctx.restore();
}

function drawPlayer(p) {
  if (!p.alive) return;
  const x = view.roadX + p.x * view.roadW;
  const y = view.playerY;
  const w = view.carW;
  const h = view.carH;

  const invuln = now() < p.invulnUntil;
  if (invuln && Math.floor(now() / 110) % 2 === 0) return;

  ctx.save();
  ctx.translate(x, y + h / 2);

  // headlight glow forward
  const beam = ctx.createLinearGradient(0, -h / 2, 0, -h * 2.6);
  beam.addColorStop(0, 'rgba(255, 245, 200, 0.16)');
  beam.addColorStop(1, 'rgba(255, 245, 200, 0)');
  ctx.fillStyle = beam;
  ctx.beginPath();
  ctx.moveTo(-w * 0.42, -h * 0.45);
  ctx.lineTo(w * 0.42, -h * 0.45);
  ctx.lineTo(w * 1.05, -h * 2.4);
  ctx.lineTo(-w * 1.05, -h * 2.4);
  ctx.closePath();
  ctx.fill();

  // ground shadow
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  ctx.ellipse(0, h * 0.46, w * 0.56, h * 0.14, 0, 0, Math.PI * 2);
  ctx.fill();

  // wheels
  ctx.fillStyle = '#0c0d12';
  for (const [wx, wy] of [
    [-w * 0.52, -h * 0.28],
    [w * 0.52, -h * 0.28],
    [-w * 0.52, h * 0.26],
    [w * 0.52, h * 0.26],
  ]) {
    roundRect(wx - w * 0.1, wy - h * 0.13, w * 0.2, h * 0.26, w * 0.06);
    ctx.fill();
  }

  // body
  const grad = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
  grad.addColorStop(0, shade(p.color, -0.42));
  grad.addColorStop(0.42, p.color);
  grad.addColorStop(1, shade(p.color, -0.5));
  ctx.fillStyle = grad;
  roundRect(-w / 2, -h / 2, w, h, w * 0.28);
  ctx.fill();

  // body outline
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 1.5;
  roundRect(-w / 2, -h / 2, w, h, w * 0.28);
  ctx.stroke();

  // windshield + roof
  ctx.fillStyle = 'rgba(160, 205, 255, 0.5)';
  roundRect(-w * 0.32, -h * 0.16, w * 0.64, h * 0.2, w * 0.08);
  ctx.fill();
  ctx.fillStyle = 'rgba(10, 16, 26, 0.5)';
  roundRect(-w * 0.3, h * 0.03, w * 0.6, h * 0.16, w * 0.07);
  ctx.fill();

  // headlights
  ctx.fillStyle = '#fff3c4';
  ctx.shadowColor = '#fff3c4';
  ctx.shadowBlur = 12;
  roundRect(-w * 0.34, -h * 0.47, w * 0.2, h * 0.06, 3);
  ctx.fill();
  roundRect(w * 0.14, -h * 0.47, w * 0.2, h * 0.06, 3);
  ctx.fill();
  // taillights
  ctx.shadowColor = '#ff3355';
  ctx.fillStyle = '#ff3355';
  roundRect(-w * 0.34, h * 0.4, w * 0.2, h * 0.05, 3);
  ctx.fill();
  roundRect(w * 0.14, h * 0.4, w * 0.2, h * 0.05, 3);
  ctx.fill();
  ctx.shadowBlur = 0;

  ctx.restore();

  // name tag
  ctx.save();
  ctx.font = `600 ${Math.max(11, Math.round(view.carW * 0.24))}px ${getComputedStyle(document.body).fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  const label = p.name;
  const tw = ctx.measureText(label).width;
  const padX = 7;
  const tagY = y - 10;
  ctx.fillStyle = 'rgba(6, 9, 16, 0.72)';
  roundRect(x - tw / 2 - padX, tagY - view.carW * 0.3, tw + padX * 2, view.carW * 0.3, 7);
  ctx.fill();
  ctx.fillStyle = p.color;
  ctx.fillText(label, x, tagY - 2);
  ctx.restore();
}

function drawParticles() {
  for (const part of G.particles) {
    const a = Math.max(0, part.life / part.max);
    ctx.globalAlpha = a;
    ctx.fillStyle = part.color;
    ctx.beginPath();
    ctx.arc(part.x, part.y, part.size * (0.4 + a * 0.6), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawSpeedLines() {
  if (G.phase !== 'playing') return;
  const intensity = Math.min(1, (G.speed / (view.H / 900) - 340) / 560);
  if (intensity <= 0) return;
  ctx.strokeStyle = `rgba(180, 225, 255, ${0.05 + intensity * 0.16})`;
  ctx.lineWidth = 2;
  const n = Math.round(6 + intensity * 18);
  for (let i = 0; i < n; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const x = side < 0 ? view.roadX - 20 - Math.random() * 90 : view.roadX + view.roadW + 20 + Math.random() * 90;
    const y = ((G.scroll * (1.2 + Math.random())) % (view.H + 220)) - 110;
    const len = 40 + Math.random() * 120 * intensity;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y + len);
    ctx.stroke();
  }
}

function drawVignette() {
  const { W, H } = view;
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.78);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0.55)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

// ── Canvas helpers ──────────────────────────────────────────
function roundRect(x, y, w, h, r) {
  const radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function shade(hex, amount) {
  const n = parseInt(hex.replace('#', ''), 16);
  let r = (n >> 16) & 255;
  let g = (n >> 8) & 255;
  let b = n & 255;
  const f = amount < 0 ? 1 + amount : 1;
  const add = amount < 0 ? 0 : amount * 255;
  r = Math.min(255, Math.max(0, Math.round(r * f + add)));
  g = Math.min(255, Math.max(0, Math.round(g * f + add)));
  b = Math.min(255, Math.max(0, Math.round(b * f + add)));
  return `rgb(${r}, ${g}, ${b})`;
}

// ── Controls ────────────────────────────────────────────────
el.startBtn.addEventListener('click', startRace);
el.againBtn.addEventListener('click', startRace);
el.backBtn.addEventListener('click', backToLobby);

el.fullscreenBtn.addEventListener('click', async () => {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    else await document.exitFullscreen();
  } catch {
    /* ignore */
  }
});

el.muteBtn.addEventListener('click', () => sfx.toggle());

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' || e.code === 'Enter') {
    if (G.phase === 'lobby' && G.players.size > 0) {
      e.preventDefault();
      startRace();
    }
  } else if (e.key === 'r' || e.key === 'R') {
    if (G.phase === 'results') startRace();
  } else if (e.key === 'Escape') {
    if (G.phase === 'results') backToLobby();
  } else if (e.key === 'f' || e.key === 'F') {
    el.fullscreenBtn.click();
  } else if (e.key === 'm' || e.key === 'M') {
    sfx.toggle();
  }
});

// Pause the sim clock when the tab is hidden so nobody teleports into a cone.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) G.last = performance.now();
});

// ── Boot ────────────────────────────────────────────────────
// Debug handle: inspect live state from the console if a race feels off.
window.__tiltRacer = { G, view, net, startRace, endRace };

sfx.updateMuteButton();
resize();
setPhase('lobby');
renderLobbyPlayers();
requestAnimationFrame(tick);
loadInfo().then(updateJoinPanel);
net.connect();
