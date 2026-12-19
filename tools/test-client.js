'use strict';

// Runs public/game.js against a tiny fake browser to catch runtime errors in UI, input and drawing code.
// Run: node tools/test-client.js

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'game.js'), 'utf8');

// ---------- fake browser objects

function makeClassList() {
  const set = new Set();
  return {
    add: (...c) => c.forEach((x) => set.add(x)),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    toggle: (c, force) => {
      if (force === undefined) { if (set.has(c)) set.delete(c); else set.add(c); }
      else if (force) set.add(c); else set.delete(c);
    },
    contains: (c) => set.has(c),
  };
}

const listeners = new Map();
function addListener(store, type, fn) {
  if (!store.has(type)) store.set(type, []);
  store.get(type).push(fn);
}

function makeEl(tag) {
  const el = {
    tagName: (tag || 'div').toUpperCase(),
    classList: makeClassList(),
    style: { setProperty() {} },
    dataset: {},
    innerHTML: '',
    textContent: '',
    value: '',
    disabled: false,
    width: 0,
    height: 0,
    clientWidth: 390,
    clientHeight: 844,
    _ls: new Map(),
    addEventListener(type, fn) { addListener(this._ls, type, fn); },
    removeEventListener() {},
    querySelector() { return makeEl(tag === 'button' ? 'span' : 'div'); },
    querySelectorAll() { return []; },
    appendChild() {},
    setPointerCapture() {},
    blur() {},
    getContext() { return ctx; },
    fire(type, ev) {
      const list = this._ls.get(type) || [];
      for (const fn of list) fn(Object.assign({ preventDefault() {}, stopPropagation() {} }, ev || {}));
    },
  };
  return el;
}

const ctx = new Proxy({}, {
  get(t, prop) {
    if (prop in t) return t[prop];
    if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => ({ addColorStop() {} });
    if (prop === 'measureText') return () => ({ width: 30 });
    if (prop === 'canvas') return { width: 0, height: 0 };
    return () => {};
  },
  set(t, prop, v) { t[prop] = v; return true; },
});

const els = new Map();
function el(id) {
  if (!els.has(id)) els.set(id, makeEl(id === 'game-canvas' ? 'canvas' : 'div'));
  return els.get(id);
}

const winListeners = new Map();
const documentStub = {
  getElementById: (id) => el(id),
  createElement: (tag) => makeEl(tag),
  activeElement: null,
};

let rafCb = null;
let now = 1000;
const windowStub = {
  innerWidth: 390,
  innerHeight: 844,
  devicePixelRatio: 2,
  addEventListener(type, fn) { addListener(winListeners, type, fn); },
  AudioContext: undefined,
  webkitAudioContext: undefined,
};
const locationStub = { protocol: 'http:', host: 'localhost:3000' };
const navigatorStub = {};
const storage = new Map();
const localStorageStub = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
};

function FakePath2D() {
  return new Proxy({}, { get: () => () => {} });
}

const sent = [];
let wsInstance = null;
function FakeWebSocket(url) {
  this.url = url;
  this.readyState = 0;
  this.onopen = null;
  this.onmessage = null;
  this.onclose = null;
  this.onerror = null;
  wsInstance = this;
  this.send = (txt) => sent.push(JSON.parse(txt));
}
function deliver(obj) {
  if (wsInstance && wsInstance.onmessage) wsInstance.onmessage({ data: JSON.stringify(obj) });
}

const wrapped = new Function(
  'window', 'document', 'location', 'navigator', 'localStorage', 'WebSocket',
  'requestAnimationFrame', 'Path2D', 'performance', 'setTimeout', 'clearTimeout',
  code
);
wrapped(
  windowStub, documentStub, locationStub, navigatorStub, localStorageStub, FakeWebSocket,
  (cb) => { rafCb = cb; }, FakePath2D,
  { now: () => now }, setTimeout, clearTimeout
);

function step(ms) {
  now += ms || 16.7;
  const cb = rafCb;
  rafCb = null;
  if (cb) cb(now);
}

// ---------- scenario helpers

const P = (id, x, y, extra) => Object.assign({
  id, x, y, vx: 0, vy: 0, alive: true, dash: 0, hit: 0, cd: [0, 0],
}, extra || {});

function roomMsg(phase, level, roundNo, players) {
  return {
    op: 'room', code: 'ABCD', hostId: 'p1', phase, level, roundNo,
    winPoints: 3,
    players: players.map((p) => ({ id: p.id, name: p.name, color: p.color, bot: !!p.bot, score: p.score || 0 })),
  };
}

const fourPlayers = [
  { id: 'p1', name: 'Alice', color: 0, bot: false, score: 0 },
  { id: 'b1', name: 'Aki', color: 1, bot: true, score: 0 },
  { id: 'b2', name: 'Goro', color: 2, bot: true, score: 0 },
  { id: 'b3', name: 'Kenji', color: 3, bot: true, score: 0 },
];

try {
  // start: menu, ws opened
  assert.ok(wsInstance, 'client opened a WebSocket');
  assert.match(wsInstance.url, /^ws:\/\/localhost:3000$/);
  wsInstance.readyState = 1;
  wsInstance.onopen && wsInstance.onopen();
  step();
  deliver({ op: 'welcome', id: 'p1' });

  // menu buttons send the right ops
  el('btn-practice').fire('click');
  el('btn-create').fire('click');
  el('code-input').value = 'AB';
  el('btn-join').fire('click'); // too short -> no join message
  assert.ok(sent.some((m) => m.op === 'practice'), 'practice sent');
  assert.ok(sent.some((m) => m.op === 'create'), 'create sent');
  assert.ok(!sent.some((m) => m.op === 'join'), 'short code not sent');
  console.log('ok 1: menu buttons send create/practice');

  // lobby
  deliver(roomMsg('lobby', 0, 0, [{ id: 'p1', name: 'Alice', color: 0 }]));
  step();
  el('btn-add-bot').fire('click');
  assert.ok(sent.filter((m) => m.op === 'addBot').length === 1, 'addBot sent');
  el('btn-remove-bot').fire('click');
  assert.ok(sent.some((m) => m.op === 'removeBot'), 'removeBot sent');
  el('btn-start').fire('click');
  assert.ok(sent.some((m) => m.op === 'start'), 'start sent');
  console.log('ok 2: lobby buttons send actions');

  // ---------- run rounds on all four levels
  const levelOrder = [0, 1, 2, 3];
  let roundNo = 0;
  for (const level of levelOrder) {
    roundNo++;
    deliver(roomMsg('play', level, roundNo, fourPlayers));
    deliver({ op: 'snap', ring: level === 2 ? 150 : 200, time: 0, countdown: 2.8, phase: 'countdown', winner: null, players: fourPlayers.map((p, i) => P(p.id, (i - 1.5) * 40, (i % 2 ? -60 : 60))) });
    step();

    // countdown frames
    for (let t = 2.7; t > 0; t -= 0.2) {
      deliver({ op: 'snap', ring: level === 2 ? 150 : 200, time: 0, countdown: t, phase: 'countdown', winner: null, players: fourPlayers.map((p, i) => P(p.id, (i - 1.5) * 40, (i % 2 ? -60 : 60))) });
      step(); step();
    }

    // pointer drag + keyboard input
    el('game-canvas').fire('pointerdown', { pointerId: 1, clientX: 100, clientY: 400 });
    el('game-canvas').fire('pointermove', { pointerId: 1, clientX: 150, clientY: 430 });
    for (const fn of winListeners.get('keydown') || []) fn({ code: 'ArrowUp', repeat: false, target: null, preventDefault() {} });
    step(); step();
    assert.ok(sent.some((m) => m.op === 'input' && m.x > 0), 'pointer drag sent input');
    // pressing a technique during the countdown must be ignored
    const techBefore = sent.filter((m) => m.op === 'tech').length;
    el('tech-0').fire('pointerdown');
    assert.strictEqual(sent.filter((m) => m.op === 'tech').length, techBefore, 'tech blocked during countdown');
    el('game-canvas').fire('pointerup', { pointerId: 1 });
    for (const fn of winListeners.get('keyup') || []) fn({ code: 'ArrowUp' });

    // play frames: moving players, all states
    let ring = level === 2 ? 150 : 200;
    for (let f = 0; f < 150; f++) {
      const tt = f * 0.033;
      if (level === 3 && tt > 2) ring = Math.max(118, 200 - 24 * (tt - 2));
      const events = [];
      if (f === 2) events.push({ t: 'go' });
      if (f === 4) { el('tech-0').fire('pointerdown'); el('tech-1').fire('pointerdown'); }
      if (f === 6) events.push({ t: 'dash', id: 'b1', x: -40, y: -60, dx: 1, dy: 0 });
      if (f === 10) events.push({ t: 'hit', id: 'p1', x: 0, y: -30, p: 1 });
      if (f === 14) events.push({ t: 'bump', x: 20, y: 10, p: 0.6 });
      if (f === 18) events.push({ t: 'stomp', id: 'p1', x: 0, y: 0, r: 110 });
      if (f === 24) events.push({ t: 'dash', id: 'b2', x: 40, y: 60, dx: -1, dy: 0 });
      if (f === 60) events.push({ t: 'ko', id: 'b3', x: -10, y: 190, dx: 0, dy: 1 });
      if (f === 90) events.push({ t: 'ko', id: 'b2', x: 30, y: -195, dx: 0, dy: -1 });
      if (f === 110) events.push({ t: 'ko', id: 'b1', x: -190, y: 20, dx: -1, dy: 0 });
      if (f === 111) events.push({ t: 'roundEnd', winner: 'p1' });
      const players = [
        P('p1', Math.cos(tt) * 40, Math.sin(tt) * 40, { vx: 60, vy: 20, dash: f >= 8 && f < 14 ? 1 : 0, hit: f >= 10 && f < 16 ? 0.2 : 0, cd: [f > 8 ? 1.2 : 0, f > 18 ? 4.5 : 0] }),
        P('b1', -60 + Math.cos(tt * 1.3) * 30, -60 + Math.sin(tt * 1.1) * 20, { vx: -80, vy: 40, alive: f < 110 }),
        P('b2', 60 + Math.cos(tt * 0.8) * 25, 60 + Math.sin(tt * 0.9) * 25, { vx: 40, vy: -70, alive: f < 90 }),
        P('b3', -20 + Math.sin(tt) * 15, 90, { vx: 0, vy: 50, alive: f < 60 }),
      ];
      deliver({
        op: 'snap', ring, time: tt, countdown: 0,
        phase: f >= 111 ? 'over' : 'play', winner: f >= 111 ? 'p1' : null, players, events,
      });
      step();
      if (f % 2 === 0) step();
    }
    assert.ok(sent.some((m) => m.op === 'tech' && m.k === 0), 'dash tech sent after GO');
    assert.ok(sent.some((m) => m.op === 'tech' && m.k === 1), 'stomp tech sent after GO');
    // final snapshot + room over
    deliver(roomMsg('over', level, roundNo, fourPlayers.map((p) => ({ ...p, score: p.id === 'p1' ? 1 : 0 }))));
    step(); step();
    // overlay buttons
    el('ov-action').fire('click');
    el('ov-lobby').fire('click');
    el('ov-leave').fire('click');
    assert.ok(sent.filter((m) => m.op === 'start').length >= 2, 'overlay start sent per round');
    console.log('ok: level ' + level + ' round rendered (' + roundNo + ')');
  }
  console.log('ok 3: all 4 levels, all wrestler states, effects and overlay ran');

  // matchOver overlay
  deliver(roomMsg('matchOver', 3, 4, fourPlayers.map((p) => ({ ...p, score: p.id === 'p1' ? 3 : 0 }))));
  step(); step();
  // leave -> menu
  deliver({ op: 'left' });
  step(); step();
  assert.ok(sent.some((m) => m.op === 'leave'), 'leave sent');
  console.log('ok 4: matchOver overlay + leave to menu');

  // error message on menu shows note
  deliver({ op: 'error', msg: 'Room not found. Check the code.' });
  step();
  assert.ok(/Room not found/.test(el('menu-note').textContent), 'menu note shows error');
  console.log('ok 5: server error shows in menu note');

  // connection lost during a game -> back to menu
  deliver(roomMsg('play', 0, 1, fourPlayers));
  step();
  wsInstance.onclose && wsInstance.onclose();
  step();
  console.log('ok 6: connection lost returns to menu');

  console.log('\nAll client checks passed.');
} catch (err) {
  console.error('FAIL:', err && err.stack || err);
  process.exitCode = 1;
}
