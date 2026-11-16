// ============================================================
//  Tilt Racer — LAN party server
//  - Serves the big-screen host page over HTTP (localhost = secure context)
//  - Serves the phone controller page over HTTPS so motion sensors work
//  - Relays controller input to the host over WebSockets
// ============================================================

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import selfsigned from 'selfsigned';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERT_DIR = path.join(__dirname, 'certs');

const HTTP_PORT = Number(process.env.PORT) || 3000;
const HTTPS_PORT = Number(process.env.PORT_TLS) || 3443;

const MAX_PLAYERS = 8;
const MAX_MESSAGE_BYTES = 4096;
const INPUT_BUDGET_PER_SEC = 60;
const ROOM_TTL_EMPTY_MS = 120_000;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// ── Helpers ─────────────────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

function lanAddresses() {
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      found.push({ address: iface.address, name });
    }
  }
  // Prefer normal home/office ranges, then anything else.
  const rank = (ip) =>
    ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
  return found.sort((a, b) => rank(a.address) - rank(b.address));
}

function primaryLanIp() {
  return lanAddresses()[0]?.address || '127.0.0.1';
}

function roomCode() {
  let code;
  do {
    const bytes = crypto.randomBytes(4);
    code = Array.from(bytes, (b) => ROOM_CODE_ALPHABET[b % ROOM_CODE_ALPHABET.length]).join('');
  } while ([...rooms.keys()].includes(code));
  return code;
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function send(ws, payload) {
  if (ws && ws.readyState === ws.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      /* socket died between the check and the send */
    }
  }
}

// ── TLS certificate (needed for phone motion sensors) ────────
function loadOrCreateCert() {
  const keyPath = path.join(CERT_DIR, 'key.pem');
  const certPath = path.join(CERT_DIR, 'cert.pem');
  const metaPath = path.join(CERT_DIR, 'meta.json');
  const ips = lanAddresses().map((a) => a.address);
  const wanted = JSON.stringify({ ips: [...ips].sort() });

  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if (meta.fingerprint === wanted && fs.existsSync(keyPath) && fs.existsSync(certPath)) {
      return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
    }
  } catch {
    /* no usable cached cert */
  }

  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    ...ips.map((ip) => ({ type: 7, ip })),
  ];

  const pems = selfsigned.generate([{ name: 'commonName', value: 'tilt-racer.local' }], {
    days: 3650,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [{ name: 'subjectAltName', altNames }],
  });

  fs.mkdirSync(CERT_DIR, { recursive: true });
  fs.writeFileSync(keyPath, pems.private);
  fs.writeFileSync(certPath, pems.cert);
  fs.writeFileSync(metaPath, wanted);
  return { key: pems.private, cert: pems.cert };
}

// ── Rooms ───────────────────────────────────────────────────
/** @type {Map<string, Room>} */
const rooms = new Map();

function createRoom() {
  const code = roomCode();
  const room = {
    code,
    host: null,
    players: new Map(),
    createdAt: Date.now(),
    hostLeftAt: 0,
  };
  rooms.set(code, room);
  return room;
}

function playerList(room) {
  return [...room.players.values()].map((p) => ({
    id: p.id,
    name: p.name,
    color: p.color,
  }));
}

function announcePlayers(room) {
  send(room.host, { t: 'players', players: playerList(room) });
}

function removePlayer(room, playerId) {
  const p = room.players.get(playerId);
  if (!p) return;
  room.players.delete(playerId);
  send(room.host, { t: 'left', playerId });
  announcePlayers(room);
}

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (!room.host && now - room.hostLeftAt > ROOM_TTL_EMPTY_MS) {
      for (const p of room.players.values()) send(p.ws, { t: 'host:gone' });
      rooms.delete(code);
    }
  }
}, 15_000).unref();

// ── HTTP plumbing ───────────────────────────────────────────
function serveFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(data);
  });
}

function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/qr') {
    const text = url.searchParams.get('text') || '';
    if (!text) {
      res.writeHead(400).end('Missing text');
      return;
    }
    QRCode.toBuffer(text, { type: 'png', margin: 1, width: 640, errorCorrectionLevel: 'M' })
      .then((buf) => {
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
        res.end(buf);
      })
      .catch(() => res.writeHead(500).end('QR failed'));
    return;
  }

  if (url.pathname === '/api/info') {
    const ip = primaryLanIp();
    const body = JSON.stringify({
      ip,
      lanIps: lanAddresses().map((a) => a.address),
      httpPort: HTTP_PORT,
      httpsPort: HTTPS_PORT,
      tls: true,
    });
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(body);
    return;
  }

  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    return;
  }

  // Pretty routes -> files
  const routes = {
    '/': 'index.html',
    '/c': 'controller.html',
    '/controller': 'controller.html',
  };
  const relative = routes[url.pathname] ?? url.pathname.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);

  // Path traversal guard
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  serveFile(res, filePath);
}

const httpServer = http.createServer(handleRequest);

let tls = null;
try {
  tls = loadOrCreateCert();
} catch (err) {
  console.warn('\n⚠  Could not create a TLS certificate:', err.message);
  console.warn('   Phones will run in button mode only (tilt needs HTTPS).\n');
}
const httpsServer = tls ? https.createServer({ key: tls.key, cert: tls.cert }, handleRequest) : null;

// ── WebSockets ──────────────────────────────────────────────
function attachWs(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, clientTracking: true });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.role = null;
    ws.room = null;
    ws.playerId = null;
    ws.inputWindow = { start: Date.now(), count: 0 };

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg.t !== 'string') return;
      handleMessage(ws, msg);
    });

    ws.on('close', () => {
      const room = ws.room;
      if (!room) return;
      if (ws.role === 'host') {
        if (room.host === ws) {
          room.host = null;
          room.hostLeftAt = Date.now();
          for (const p of room.players.values()) send(p.ws, { t: 'host:gone' });
        }
      } else if (ws.role === 'controller' && ws.playerId) {
        const player = room.players.get(ws.playerId);
        // Only remove if this socket is still the player's current socket.
        if (player && player.ws === ws) removePlayer(room, ws.playerId);
      }
    });

    ws.on('error', () => ws.terminate());
  });

  const beat = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) return ws.terminate();
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    });
  }, 30_000);
  beat.unref();
  wss.on('close', () => clearInterval(beat));

  return wss;
}

function handleMessage(ws, msg) {
  switch (msg.t) {
    case 'host:create': {
      if (ws.role === 'host' && ws.room) return;
      let room = null;
      if (msg.code && rooms.has(String(msg.code).toUpperCase())) {
        room = rooms.get(String(msg.code).toUpperCase());
        // Re-attach only if the previous host socket is really gone.
        if (room.host && room.host.readyState === room.host.OPEN) {
          return send(ws, { t: 'error', error: 'room-in-use' });
        }
        room.host = null;
      }
      if (!room) room = createRoom();
      room.host = ws;
      room.hostLeftAt = 0;
      ws.role = 'host';
      ws.room = room;
      send(ws, { t: 'room', code: room.code });
      announcePlayers(room);
      break;
    }

    case 'ctrl:join': {
      const code = String(msg.code || '').toUpperCase();
      const room = rooms.get(code);
      if (!room) return send(ws, { t: 'error', error: 'no-room' });
      if (!room.host) return send(ws, { t: 'error', error: 'no-host' });

      const rawId = typeof msg.playerId === 'string' ? msg.playerId.slice(0, 64) : '';
      const playerId = rawId || crypto.randomUUID();
      const existing = room.players.get(playerId);

      if (!existing && room.players.size >= MAX_PLAYERS) {
        return send(ws, { t: 'error', error: 'room-full' });
      }

      const name = (typeof msg.name === 'string' ? msg.name : '').trim().slice(0, 18) || 'Racer';
      const color = existing?.color ?? pickColor(room);

      const player = { id: playerId, name, color, ws, joinedAt: Date.now() };
      room.players.set(playerId, player);

      ws.role = 'controller';
      ws.room = room;
      ws.playerId = playerId;

      send(ws, {
        t: 'joined',
        playerId,
        name,
        color,
        roomCode: room.code,
        players: playerList(room),
      });
      announcePlayers(room);
      break;
    }

    case 'ctrl:input': {
      const room = ws.room;
      if (!room || ws.role !== 'controller' || !ws.playerId) return;
      if (!room.host) return;

      // Simple budget so one client cannot flood the relay.
      const now = Date.now();
      const w = ws.inputWindow;
      if (now - w.start > 1000) {
        w.start = now;
        w.count = 0;
      }
      if (++w.count > INPUT_BUDGET_PER_SEC) return;

      const axis = clamp(Number(msg.axis) || 0, -1, 1);
      send(room.host, { t: 'input', playerId: ws.playerId, axis });
      break;
    }

    case 'ctrl:rename': {
      const room = ws.room;
      if (!room || ws.role !== 'controller' || !ws.playerId) return;
      const player = room.players.get(ws.playerId);
      if (!player) return;
      player.name = (typeof msg.name === 'string' ? msg.name : '').trim().slice(0, 18) || 'Racer';
      announcePlayers(room);
      break;
    }

    case 'ctrl:leave': {
      if (ws.room && ws.playerId) removePlayer(ws.room, ws.playerId);
      ws.playerId = null;
      break;
    }

    case 'to': {
      if (ws.role !== 'host' || !ws.room) return;
      const player = ws.room.players.get(msg.playerId);
      if (player) send(player.ws, msg.msg);
      break;
    }

    case 'broadcast': {
      if (ws.role !== 'host' || !ws.room) return;
      for (const p of ws.room.players.values()) send(p.ws, msg.msg);
      break;
    }

    case 'ping':
      send(ws, { t: 'pong', ts: msg.ts });
      break;
  }
}

const COLORS = [
  '#ff4d6d', '#4dd2ff', '#ffd166', '#7bf1a8',
  '#c77dff', '#ff9f43', '#5b8cff', '#f7f7ff',
];

function pickColor(room) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[room.players.size % COLORS.length];
}

// ── Start ───────────────────────────────────────────────────
const wsHttp = attachWs(httpServer);
const wsHttps = httpsServer ? attachWs(httpsServer) : null;

function closeAll() {
  for (const wss of [wsHttp, wsHttps]) {
    if (!wss) continue;
    for (const client of wss.clients) client.terminate();
    wss.close();
  }
}

httpServer.listen(HTTP_PORT, () => {
  const ip = primaryLanIp();
  const line = '─'.repeat(58);
  console.log(`\n${line}`);
  console.log('  🏎  TILT RACER');
  console.log(line);
  console.log(`  Big screen :  http://localhost:${HTTP_PORT}`);
  console.log(`  Phone      :  http://${ip}:${HTTP_PORT}/c        (buttons only)`);
  if (httpsServer) {
    console.log(`  Phone+Tilt :  https://${ip}:${HTTPS_PORT}/c      (accept the cert once)`);
  } else {
    console.log('  Phone+Tilt :  disabled — no certificate');
  }
  console.log(line);
  console.log('  Open the big screen, scan the QR with your phone, drive.\n');
});

if (httpsServer) {
  httpsServer.listen(HTTPS_PORT, () => {
    console.log(`  HTTPS controller listener ready on :${HTTPS_PORT}`);
  });
} else {
  console.warn('  Running without HTTPS: tilt control will be unavailable.');
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    closeAll();
    httpServer.close();
    httpsServer?.close();
    setTimeout(() => process.exit(0), 200);
  });
}
