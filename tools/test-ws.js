'use strict';

// Live WebSocket test of the room flow. Run: node tools/test-ws.js

const assert = require('assert');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 3999;
const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => process.stderr.write('[server!] ' + d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://localhost:' + PORT);
    const c = { ws, msgs: [], cursor: 0, waiters: [] };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      c.msgs.push(m);
      for (let i = c.waiters.length - 1; i >= 0; i--) {
        const w = c.waiters[i];
        if (w.pred(m)) { c.waiters.splice(i, 1); clearTimeout(w.timer); w.resolve(m); }
      }
    };
    ws.onopen = () => resolve(c);
    ws.onerror = (e) => reject(new Error('ws error'));
  });
}

function send(c, obj) { c.ws.send(JSON.stringify(obj)); }

function next(c, pred, label, timeout = 8000) {
  // check messages not yet consumed
  for (let i = c.cursor; i < c.msgs.length; i++) {
    if (pred(c.msgs[i])) { c.cursor = i + 1; return Promise.resolve(c.msgs[i]); }
  }
  return new Promise((resolve, reject) => {
    const w = {
      pred,
      resolve: (m) => { c.cursor = Math.max(c.cursor, c.msgs.indexOf(m) + 1); resolve(m); },
      timer: setTimeout(() => {
        c.waiters.splice(c.waiters.indexOf(w), 1);
        reject(new Error('timeout waiting for ' + label));
      }, timeout),
    };
    c.waiters.push(w);
  });
}

const isRoom = (phase) => (m) => m.op === 'room' && (!phase || m.phase === phase);

(async () => {
  await sleep(600);
  try {
    const c1 = await connect();
    const w1 = await next(c1, (m) => m.op === 'welcome', 'welcome 1');
    assert.ok(w1.id, 'client 1 got an id');
    console.log('ok 1: connect + welcome');

    send(c1, { op: 'create', name: 'Alice' });
    let room = await next(c1, isRoom('lobby'), 'lobby after create');
    assert.strictEqual(room.players.length, 1);
    assert.strictEqual(room.players[0].name, 'Alice');
    assert.strictEqual(room.hostId, w1.id);
    assert.match(room.code, /^[A-HJ-NP-Z]{4}$/);
    const code = room.code;
    console.log('ok 2: create room, code ' + code);

    const c2 = await connect();
    await next(c2, (m) => m.op === 'welcome', 'welcome 2');
    send(c2, { op: 'join', code: 'ZZZZ', name: 'Bob' });
    const err1 = await next(c2, (m) => m.op === 'error', 'error for bad code');
    assert.ok(/not found/i.test(err1.msg));
    console.log('ok 3: bad code rejected: ' + err1.msg);

    send(c2, { op: 'join', code, name: 'Bob' });
    await next(c2, isRoom('lobby'), 'lobby for c2');
    room = await next(c1, isRoom('lobby'), 'lobby for c1 after join');
    assert.strictEqual(room.players.length, 2);
    assert.strictEqual(new Set(room.players.map((p) => p.color)).size, 2, 'unique colors');
    console.log('ok 4: second player joined');

    // non-host cannot start
    send(c2, { op: 'start' });
    await sleep(300);
    assert.ok(!c1.msgs.some((m) => m.op === 'room' && m.phase === 'play'), 'non-host start ignored');
    // non-host cannot change level
    send(c2, { op: 'setLevel', level: 2 });
    await sleep(250);
    assert.ok(!c1.msgs.some((m) => m.op === 'room' && m.level === 2), 'non-host level change ignored');
    console.log('ok 5: non-host actions are ignored');

    send(c1, { op: 'addBot' });
    await next(c1, isRoom('lobby'), 'lobby after bot 1');
    send(c1, { op: 'addBot' });
    room = await next(c1, isRoom('lobby'), 'lobby after bot 2');
    assert.strictEqual(room.players.length, 4);
    assert.strictEqual(new Set(room.players.map((p) => p.color)).size, 4, 'all 4 colors used');
    assert.strictEqual(room.players.filter((p) => p.bot).length, 2);
    console.log('ok 6: two bots added, room full at 4');

    const c3 = await connect();
    await next(c3, (m) => m.op === 'welcome', 'welcome 3');
    send(c3, { op: 'join', code, name: 'Cara' });
    const err2 = await next(c3, (m) => m.op === 'error', 'error for full room');
    assert.ok(/full/i.test(err2.msg));
    console.log('ok 7: full room rejected: ' + err2.msg);

    send(c1, { op: 'start' });
    room = await next(c1, isRoom('play'), 'round 1 start');
    assert.strictEqual(room.roundNo, 1);
    assert.ok(room.players.every((p) => p.score === 0));

    // snapshots flow and inputs/techniques are accepted
    let snap = await next(c2, (m) => m.op === 'snap', 'first snap for c2');
    assert.strictEqual(snap.players.length, 4);
    assert.strictEqual(snap.phase, 'countdown');
    send(c2, { op: 'input', x: 1, y: 0 });
    send(c1, { op: 'input', x: -0.5, y: 0.2 });
    await sleep(3200); // countdown is 2.8s
    send(c1, { op: 'tech', k: 0 });
    send(c2, { op: 'tech', k: 1 });
    let sawGo = false, sawDash = false, sawStomp = false;
    const collectUntil = Date.now() + 1300;
    while (Date.now() < collectUntil && !(sawGo && sawDash && sawStomp)) {
      const m = await next(c1, (x) => x.op === 'snap', 'snap stream', 3000);
      for (const ev of m.events || []) {
        if (ev.t === 'go') sawGo = true;
        if (ev.t === 'dash') sawDash = true;
        if (ev.t === 'stomp') sawStomp = true;
      }
    }
    assert.ok(sawGo, 'go event seen');
    assert.ok(sawDash, 'dash event seen');
    assert.ok(sawStomp, 'stomp event seen');
    console.log('ok 8: snapshots flow; go, dash and stomp events seen');

    // wait for round 1 to end
    room = await next(c1, (m) => m.op === 'room' && (m.phase === 'over' || m.phase === 'matchOver'), 'round 1 over', 70000);
    let totalScore = room.players.reduce((a, p) => a + p.score, 0);
    assert.strictEqual(totalScore, 1, 'exactly one point given in round 1');
    const finalSnap = [...c1.msgs].reverse().find((m) => m.op === 'snap' && m.phase === 'over');
    assert.ok(finalSnap, 'final snapshot was sent');
    assert.ok(finalSnap.winner, 'round has a winner');
    void snap;
    console.log('ok 9: round 1 ended, winner ' + finalSnap.winner + ', scores ' + room.players.map((p) => p.score).join(','));

    // switch to the ice ring for faster rounds, then play until the match ends (first to 3)
    send(c1, { op: 'setLevel', level: 1 });
    room = await next(c1, (m) => m.op === 'room' && m.level === 1, 'level set to ice');
    let rounds = 1;
    while (room.phase !== 'matchOver' && rounds < 6) {
      send(c1, { op: 'start' });
      room = await next(c1, isRoom('play'), 'next round start');
      const prevR = rounds;
      rounds = room.roundNo;
      assert.strictEqual(rounds, prevR + 1, 'round number goes up');
      c1.msgs = []; c1.cursor = 0; c1.waiters = [];
      room = await next(c1, (m) => m.op === 'room' && (m.phase === 'over' || m.phase === 'matchOver'), 'round over', 70000);
      totalScore = room.players.reduce((a, p) => a + p.score, 0);
      assert.strictEqual(totalScore, rounds, 'one point per round, round ' + rounds);
    }
    assert.strictEqual(room.phase, 'matchOver', 'match ends at 3 points');
    assert.ok(room.players.some((p) => p.score >= 3), 'winner has 3 points');
    console.log('ok 10: match over after ' + rounds + ' rounds, scores ' + room.players.map((p) => p.name + ':' + p.score).join(' '));

    // to lobby resets scores, then leave promotes nothing here (host stays)
    send(c1, { op: 'toLobby' });
    room = await next(c1, isRoom('lobby'), 'back to lobby');
    assert.ok(room.players.every((p) => p.score === 0), 'scores reset in lobby');
    assert.strictEqual(room.roundNo, 0);
    // c2 leaves
    send(c2, { op: 'leave' });
    await next(c2, (m) => m.op === 'left', 'left ack');
    room = await next(c1, (m) => m.op === 'room' && m.players.length === 3, 'room after c2 left');
    assert.strictEqual(room.hostId, w1.id);
    console.log('ok 11: back to lobby, leave works, host kept');

    // host leaves: a human becomes host (c3 never joined; only Alice human left) -> room stays with Alice + bots
    c1.ws.close();
    await sleep(200);

    console.log('\nAll WebSocket checks passed.');
  } catch (err) {
    console.error('FAIL:', err && err.message);
    process.exitCode = 1;
  } finally {
    server.kill();
    setTimeout(() => process.exit(process.exitCode || 0), 150);
  }
})();
