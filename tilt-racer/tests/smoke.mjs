// Headless smoke test for the relay: host + two controllers, no browser.
// Run with the server already up:  node tests/smoke.mjs
import WebSocket from 'ws';

const URL = process.env.WS_URL || 'ws://localhost:3000/ws';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function open() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function queue(ws) {
  const pending = [];
  const waiters = [];
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const idx = waiters.findIndex((w) => w.match(msg));
    if (idx >= 0) {
      const [w] = waiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(msg);
    } else {
      pending.push(msg);
    }
  });
  return {
    next(match, ms = 3000) {
      const idx = pending.findIndex(match);
      if (idx >= 0) return Promise.resolve(pending.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = {
          match,
          resolve,
          timer: setTimeout(() => {
            const i = waiters.indexOf(w);
            if (i >= 0) waiters.splice(i, 1);
            reject(new Error('timed out waiting for message'));
          }, ms),
        };
        waiters.push(w);
      });
    },
    drain() {
      return pending.splice(0);
    },
  };
}

const assert = (cond, label) => {
  if (!cond) {
    console.error(`✗ ${label}`);
    process.exitCode = 1;
  } else {
    console.log(`✓ ${label}`);
  }
};

const host = await open();
const hostQ = queue(host);
host.send(JSON.stringify({ t: 'host:create' }));
const room = await hostQ.next((m) => m.t === 'room');
assert(/^[A-Z0-9]{4}$/.test(room.code), `host got a 4-char room code (${room.code})`);
await hostQ.next((m) => m.t === 'players'); // initial, empty roster

const c1 = await open();
const c1q = queue(c1);
c1.send(JSON.stringify({ t: 'ctrl:join', code: room.code, playerId: 'player-1', name: 'Alice' }));
const joined = await c1q.next((m) => m.t === 'joined');
assert(joined.playerId === 'player-1' && joined.name === 'Alice', 'controller joined with its id and name');
assert(typeof joined.color === 'string', 'controller got a colour');

const players1 = await hostQ.next((m) => m.t === 'players');
assert(players1.players.some((p) => p.id === 'player-1'), 'host was told about the player');

c1.send(JSON.stringify({ t: 'ctrl:input', axis: -0.5 }));
const input = await hostQ.next((m) => m.t === 'input');
assert(input.playerId === 'player-1' && input.axis === -0.5, 'input reached the host');

host.send(JSON.stringify({ t: 'broadcast', msg: { t: 'phase', phase: 'playing' } }));
const phase = await c1q.next((m) => m.t === 'phase');
assert(phase.phase === 'playing', 'host broadcast reached the controller');

host.send(JSON.stringify({ t: 'to', playerId: 'player-1', msg: { t: 'haptic', pattern: [10] } }));
const haptic = await c1q.next((m) => m.t === 'haptic');
assert(haptic.pattern[0] === 10, 'directed message reached the right controller');

// Second controller fits and gets a different colour.
const c2 = await open();
const c2q = queue(c2);
c2.send(JSON.stringify({ t: 'ctrl:join', code: room.code, playerId: 'player-2', name: 'Bob' }));
const joined2 = await c2q.next((m) => m.t === 'joined');
assert(joined2.color !== joined.color, `second player got a distinct colour (${joined.color} / ${joined2.color})`);

// Leaving is reported to the host.
c2.close();
const left = await hostQ.next((m) => m.t === 'left');
assert(left.playerId === 'player-2', 'host was told when a player left');

// Bad room code is rejected.
const c3 = await open();
const c3q = queue(c3);
c3.send(JSON.stringify({ t: 'ctrl:join', code: 'ZZZZ', playerId: 'p3', name: 'Ghost' }));
const err = await c3q.next((m) => m.t === 'error');
assert(err.error === 'no-room', 'unknown room code is rejected');
c3.close();

c1.close();
host.close();

await sleep(120);
console.log(process.exitCode ? '\nFAILED' : '\nAll relay checks passed.');
process.exit(process.exitCode ?? 0);
