/* Sumo Clash client. Draws the arena and wrestlers, handles input and talks to the server over WebSocket. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // Player color slots. Index must match the server color index (0..3).
  const PALS = [
    { main: '#e6483f', dark: '#a82a25', skin: '#f2b98c', skinD: '#c98a5e', hair: '#2b1d16', trim: '#ffd9a8' },
    { main: '#3a86e8', dark: '#1f5bb0', skin: '#b97c4c', skinD: '#8c5732', hair: '#151515', trim: '#cfe4ff' },
    { main: '#2fae62', dark: '#1b7a41', skin: '#e8c49b', skinD: '#b9925f', hair: '#5a3a1c', trim: '#d7ffe4' },
    { main: '#f2b134', dark: '#b47a10', skin: '#8e5c38', skinD: '#693f22', hair: '#101010', trim: '#fff1c9' },
  ];

  // Level info. Numbers mirror sim.js for local movement prediction and drawing.
  const LEVEL_DEFS = [
    { id: 'dohyo', name: 'Classic Dohyo', desc: 'The clay ring. A fair fight.', ring: 200, grip: 1 },
    { id: 'ice', name: 'Ice Ring', desc: 'Slippery floor. Hard to stop.', ring: 200, grip: 0.16 },
    { id: 'tiny', name: 'Tiny Ring', desc: 'A small ring. Fast knockouts.', ring: 150, grip: 1 },
    { id: 'shrink', name: 'Shrinking Ring', desc: 'The ring closes in fast from the start.', ring: 200, grip: 1 },
  ];
  const PRED_SPEED = 132; // mirrors sim.js BASE_SPEED
  const DASH_TOTAL = 2.2; // mirrors sim.js DASH_CD
  const STOMP_TOTAL = 6;  // mirrors sim.js STOMP_CD
  const STICK_R = 52;     // screen pixels for full stick tilt

  const THEMES = {
    dohyo: {
      bg: ['#2a1c13', '#120c08'], glow: 'rgba(255, 170, 90, .10)',
      surf: ['#ecc48c', '#d29a5c', '#a0693a'], rim: ['#8a5d35', '#4a2d17'],
      straw: '#f1dfae', strawD: '#7a5227',
    },
    ice: {
      bg: ['#0b263d', '#04101c'], glow: 'rgba(120, 200, 255, .14)',
      surf: ['#f2fbff', '#a9d9f5', '#5ea9dc'], rim: ['#3d7aa8', '#143650'],
      straw: '#ffffff', strawD: '#6aa6cf',
    },
    tiny: {
      bg: ['#241634', '#0d0716'], glow: 'rgba(200, 140, 255, .12)',
      surf: ['#f6e3b4', '#e0b25c', '#a5762a'], rim: ['#8a5a20', '#3f260c'],
      straw: '#ffe9a8', strawD: '#8a6420',
    },
    shrink: {
      bg: ['#1d1113', '#080405'], glow: 'rgba(255, 120, 80, .10)',
      surf: ['#6a4a40', '#452f28', '#2a1b17'], rim: ['#8a614c', '#35221a'],
      straw: '#ffb072', strawD: '#8a3d1e',
    },
  };

  // ---------------------------------------------------------------- decor data

  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const decor = { speckles: [], cracks: [] };
  (() => {
    const rnd = mulberry32(7);
    for (let i = 0; i < 150; i++) {
      const a = rnd() * TAU, r = Math.sqrt(rnd());
      decor.speckles.push({ x: Math.cos(a) * r, y: Math.sin(a) * r, s: 0.6 + rnd() * 1.5, a: 0.05 + rnd() * 0.09 });
    }
    for (let i = 0; i < 9; i++) {
      let ang = rnd() * TAU;
      let r = 22 + rnd() * 55;
      const pts = [[Math.cos(ang) * r, Math.sin(ang) * r]];
      for (let k = 0; k < 5; k++) {
        ang += (rnd() - 0.5) * 0.95;
        r = Math.min(186, r + 16 + rnd() * 18);
        pts.push([Math.cos(ang) * r, Math.sin(ang) * r]);
      }
      decor.cracks.push(pts);
    }
  })();

  // ---------------------------------------------------------------- DOM + screen

  const canvas = $('game-canvas');
  const ctx = canvas.getContext('2d');
  const screens = { menu: $('menu'), lobby: $('lobby'), hud: $('hud'), overlay: $('overlay') };
  const nameInput = $('name-input');
  const codeInput = $('code-input');
  const menuNoteEl = $('menu-note');
  const toastEl = $('toast');
  let currentScreen = 'menu';
  let toastTimer = 0;

  function show(name) {
    currentScreen = name;
    screens.menu.classList.toggle('hidden', name !== 'menu');
    screens.lobby.classList.toggle('hidden', name !== 'lobby');
    const inGame = name === 'game' || name === 'over';
    screens.hud.classList.toggle('hidden', !inGame);
    screens.overlay.classList.toggle('hidden', name !== 'over');
    if (inGame && document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }

  function menuNote(msg, isErr) {
    menuNoteEl.textContent = msg || '';
    menuNoteEl.classList.toggle('error', !!isErr);
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
  }

  // ---------------------------------------------------------------- network

  let ws = null;
  let wsOpen = false;
  const pending = [];
  let myId = null;
  let room = null;
  let snap = null;
  let prevSnap = null;
  let cur = new Map(); // id -> player state from the last snapshot

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(proto + '://' + location.host);
    ws.onopen = () => {
      wsOpen = true;
      while (pending.length) ws.send(JSON.stringify(pending.shift()));
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      onMessage(m);
    };
    ws.onclose = () => {
      wsOpen = false;
      if (currentScreen !== 'menu') resetToMenu('Connection lost. Refresh the page and try again.');
      else if (!menuNoteEl.textContent) menuNote('Cannot reach the game server. Open this page from the game address.', true);
    };
    ws.onerror = () => {};
  }

  function send(obj) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
    else if (ws && ws.readyState === 0) pending.push(obj);
  }

  function onMessage(m) {
    switch (m.op) {
      case 'welcome': myId = m.id; break;
      case 'room': onRoom(m); break;
      case 'snap': onSnap(m); break;
      case 'left': resetToMenu(); break;
      case 'error':
        showToast(m.msg);
        if (currentScreen === 'menu') menuNote(m.msg, true);
        break;
      default: break;
    }
  }

  function resetToMenu(note) {
    room = null;
    snap = null;
    prevSnap = null;
    cur.clear();
    views.clear();
    fx.length = 0;
    stick.active = false;
    stick.vx = stick.vy = 0;
    keys.clear();
    goFlash = 0;
    shakeT = 0;
    lastCount = 0;
    lastSentX = 0;
    lastSentY = 0;
    lastSentAt = 0;
    show('menu');
    menuNote(note || '', !!note);
  }

  // ---------------------------------------------------------------- room / lobby

  function currentName() {
    const v = nameInput.value.trim().slice(0, 14);
    try { localStorage.setItem('sumo-name', v); } catch { /* ignore */ }
    return v || 'Player';
  }

  function onRoom(r) {
    const wasPhase = room ? room.phase : null;
    room = r;
    if (r.phase === 'lobby') {
      snap = null; prevSnap = null; cur.clear(); views.clear(); fx.length = 0;
      show('lobby');
      renderLobby();
      return;
    }
    if (r.phase === 'play' && wasPhase !== 'play') {
      snap = null; prevSnap = null; cur.clear(); views.clear(); fx.length = 0;
      stick.active = false; stick.vx = stick.vy = 0;
      goFlash = 0; shakeT = 0; lastCount = 0;
    }
    show(r.phase === 'play' ? 'game' : 'over');
    renderScoreboard();
    if (r.phase === 'over' || r.phase === 'matchOver') renderOverlay();
  }

  function renderLobby() {
    if (!room) return;
    const isHost = room.hostId === myId;
    $('lobby-code').textContent = room.code;
    $('lobby-count').textContent = room.players.length + '/4';

    const list = $('lobby-players');
    list.innerHTML = '';
    for (const p of room.players) {
      const el = document.createElement('div');
      el.className = 'pl';
      el.style.setProperty('--c', PALS[p.color % 4].main);
      el.innerHTML = '<span class="dot"></span><span class="nm"></span>' +
        (p.id === room.hostId ? '<span class="tag">Host</span>' : '') +
        (p.bot ? '<span class="tag bot">Bot</span>' : '') +
        (p.id === myId ? '<span class="tag">You</span>' : '');
      el.querySelector('.nm').textContent = p.name;
      list.appendChild(el);
    }

    const botCount = room.players.filter((p) => p.bot).length;
    $('lobby-bot-btns').classList.toggle('hidden', !isHost);
    $('btn-add-bot').disabled = room.players.length >= 4;
    $('btn-remove-bot').disabled = botCount === 0;

    const ll = $('level-list');
    ll.innerHTML = '';
    LEVEL_DEFS.forEach((lv, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lv' + (room.level === i ? ' sel' : '');
      b.disabled = !isHost;
      b.innerHTML = '<b></b><small></small>' + (room.level === i ? '<span class="lv-pick">IN USE</span>' : '');
      b.querySelector('b').textContent = lv.name;
      b.querySelector('small').textContent = lv.desc;
      b.addEventListener('click', () => { if (!b.disabled) { unlockAudio(); sfx('tick'); send({ op: 'setLevel', level: i }); } });
      ll.appendChild(b);
    });

    const startBtn = $('btn-start');
    startBtn.classList.toggle('hidden', !isHost);
    $('lobby-wait').classList.toggle('hidden', isHost);
    startBtn.disabled = room.players.length < 2;
    startBtn.textContent = room.players.length < 2 ? 'Need 2+ fighters' : (room.phase === 'lobby' ? 'Start Round' : 'Next Round');
  }

  function renderScoreboard() {
    if (!room) return;
    const lv = LEVEL_DEFS[room.level] || LEVEL_DEFS[0];
    const sb = $('scoreboard');
    let html = '<div class="sb-info">ROUND ' + room.roundNo + ' &middot; ' + lv.name.toUpperCase() + '</div><div class="sb-row">';
    for (const p of room.players) {
      const pal = PALS[p.color % 4];
      let pips = '';
      for (let i = 0; i < room.winPoints; i++) pips += '<i class="' + (i < p.score ? 'on' : '') + '"></i>';
      html += '<div class="sb' + (p.id === myId ? ' me' : '') + '" style="--c:' + pal.main + '">' +
        '<span class="dot"></span><span class="nm"></span><span class="pips">' + pips + '</span></div>';
    }
    html += '</div>';
    sb.innerHTML = html;
    const names = sb.querySelectorAll('.sb .nm');
    room.players.forEach((p, i) => { if (names[i]) names[i].textContent = p.name; });
  }

  function renderOverlay() {
    if (!room) return;
    const isHost = room.hostId === myId;
    const matchOver = room.phase === 'matchOver';
    let winner = null;
    if (snap && snap.winner) winner = room.players.find((p) => p.id === snap.winner);
    if (!winner) winner = room.players.find((p) => p.score >= room.winPoints) || null;

    $('ov-eyebrow').textContent = matchOver ? 'Match over' : 'Round ' + room.roundNo;
    const title = $('ov-title');
    if (winner) {
      title.style.color = PALS[winner.color % 4].main;
      title.textContent = matchOver ? winner.name + ' wins the match!' : winner.name + ' takes the round!';
    } else {
      title.style.color = '';
      title.textContent = 'No winner this round';
    }
    let sub;
    if (matchOver) sub = 'Great fight. Start a new match when you are ready.';
    else if (winner) sub = 'First to ' + room.winPoints + ' points wins the match.';
    else sub = 'Everyone fell out at the same time.';
    $('ov-sub').textContent = sub;

    const sc = $('ov-scores');
    sc.innerHTML = '';
    for (const p of [...room.players].sort((a, b) => b.score - a.score)) {
      const row = document.createElement('div');
      row.className = 'ov-row';
      row.style.setProperty('--c', PALS[p.color % 4].main);
      row.innerHTML = '<span class="dot"></span><span class="ov-name"></span><span class="ov-pts"></span>';
      row.querySelector('.ov-name').textContent = p.name + (p.id === myId ? ' (you)' : '');
      row.querySelector('.ov-pts').textContent = p.score;
      sc.appendChild(row);
    }

    const act = $('ov-action');
    act.classList.toggle('hidden', !isHost);
    act.textContent = matchOver ? 'New Match' : 'Next Round';
    $('ov-wait').classList.toggle('hidden', isHost);
    $('ov-lobby').classList.toggle('hidden', !isHost);
    $('ov-leave').textContent = 'Leave';
  }

  // ---------------------------------------------------------------- input

  const stick = { active: false, id: null, ox: 0, oy: 0, x: 0, y: 0, vx: 0, vy: 0 };
  const input = { x: 0, y: 0 };
  const keys = new Set();
  let lastSentX = 0, lastSentY = 0, lastSentAt = 0;

  function computeInput() {
    if (stick.active) return { x: stick.vx, y: stick.vy };
    let kx = 0, ky = 0;
    if (keys.has('ArrowLeft') || keys.has('KeyA')) kx -= 1;
    if (keys.has('ArrowRight') || keys.has('KeyD')) kx += 1;
    if (keys.has('ArrowUp') || keys.has('KeyW')) ky -= 1;
    if (keys.has('ArrowDown') || keys.has('KeyS')) ky += 1;
    const m = Math.hypot(kx, ky);
    if (m > 0) { kx /= m; ky /= m; }
    return { x: kx, y: ky };
  }

  function pumpInput(now) {
    const playing = !!room && room.phase === 'play' && currentScreen === 'game';
    const inp = playing ? computeInput() : { x: 0, y: 0 };
    input.x = inp.x;
    input.y = inp.y;
    const changed = Math.abs(inp.x - lastSentX) > 0.02 || Math.abs(inp.y - lastSentY) > 0.02;
    const nonzero = inp.x !== 0 || inp.y !== 0;
    if (changed || (nonzero && now - lastSentAt > 200)) {
      send({ op: 'input', x: Math.round(inp.x * 100) / 100, y: Math.round(inp.y * 100) / 100 });
      lastSentX = inp.x; lastSentY = inp.y; lastSentAt = now;
    } else if (!nonzero && (lastSentX !== 0 || lastSentY !== 0)) {
      send({ op: 'input', x: 0, y: 0 });
      lastSentX = 0; lastSentY = 0; lastSentAt = now;
    }
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (currentScreen !== 'game' || !room || room.phase !== 'play') return;
    if (stick.active) return;
    unlockAudio();
    stick.active = true;
    stick.id = e.pointerId;
    stick.ox = stick.x = e.clientX;
    stick.oy = stick.y = e.clientY;
    stick.vx = stick.vy = 0;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!stick.active || e.pointerId !== stick.id) return;
    stick.x = e.clientX;
    stick.y = e.clientY;
    let dx = (stick.x - stick.ox) / STICK_R;
    let dy = (stick.y - stick.oy) / STICK_R;
    const m = Math.hypot(dx, dy);
    if (m < 0.14) { dx = 0; dy = 0; }
    else if (m > 1) { dx /= m; dy /= m; }
    stick.vx = dx;
    stick.vy = dy;
    e.preventDefault();
  });

  function endStick(e) {
    if (!stick.active) return;
    if (e && e.pointerId !== undefined && e.pointerId !== stick.id) return;
    stick.active = false;
    stick.vx = 0;
    stick.vy = 0;
  }
  canvas.addEventListener('pointerup', endStick);
  canvas.addEventListener('pointercancel', endStick);
  canvas.addEventListener('lostpointercapture', endStick);

  function pressTech(k) {
    if (currentScreen !== 'game' || !room || room.phase !== 'play') return;
    unlockAudio();
    const me = cur.get(myId);
    if (me && (!me.alive || me.cd[k] > 0 || snap.countdown > 0)) return;
    send({ op: 'tech', k });
    const btn = $('tech-' + k);
    btn.classList.add('pressed');
    clearTimeout(btn._pt);
    btn._pt = setTimeout(() => btn.classList.remove('pressed'), 140);
  }

  for (const k of [0, 1]) {
    const btn = $('tech-' + k);
    btn.addEventListener('pointerdown', (e) => { e.preventDefault(); pressTech(k); });
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  window.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) e.preventDefault();
    if (e.repeat) return;
    keys.add(e.code);
    if (currentScreen === 'game' && room && room.phase === 'play') {
      if (e.code === 'Space') pressTech(0);
      else if (e.code === 'KeyF' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') pressTech(1);
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  // ---------------------------------------------------------------- menu + lobby buttons

  nameInput.value = (() => { try { return localStorage.getItem('sumo-name') || ''; } catch { return ''; } })();

  $('btn-practice').addEventListener('click', () => { unlockAudio(); menuNote(''); send({ op: 'practice', name: currentName() }); });
  $('btn-create').addEventListener('click', () => { unlockAudio(); menuNote(''); send({ op: 'create', name: currentName() }); });
  $('btn-join').addEventListener('click', () => {
    unlockAudio();
    const code = codeInput.value.trim().toUpperCase();
    if (code.length !== 4) { menuNote('Type the 4-letter room code.', true); return; }
    menuNote('');
    send({ op: 'join', code, name: currentName() });
  });
  codeInput.addEventListener('input', () => { codeInput.value = codeInput.value.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 4); });
  codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-join').click(); });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });

  $('btn-copy').addEventListener('click', () => {
    if (!room) return;
    sfx('tick');
    const done = () => showToast('Code copied: ' + room.code);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(room.code).then(done).catch(() => showToast('Code: ' + room.code));
    } else {
      showToast('Code: ' + room.code);
    }
  });
  $('btn-add-bot').addEventListener('click', () => { sfx('tick'); send({ op: 'addBot' }); });
  $('btn-remove-bot').addEventListener('click', () => { sfx('tick'); send({ op: 'removeBot' }); });
  $('btn-start').addEventListener('click', () => { unlockAudio(); sfx('tick'); send({ op: 'start' }); });
  $('btn-lobby-leave').addEventListener('click', () => send({ op: 'leave' }));
  $('btn-hud-leave').addEventListener('click', () => send({ op: 'leave' }));
  $('ov-action').addEventListener('click', () => { unlockAudio(); sfx('tick'); send({ op: 'start' }); });
  $('ov-lobby').addEventListener('click', () => { sfx('tick'); send({ op: 'toLobby' }); });
  $('ov-leave').addEventListener('click', () => send({ op: 'leave' }));

  // ---------------------------------------------------------------- snapshots + views

  // Per-player view state used for smooth drawing.
  const views = new Map();

  function onSnap(msg) {
    prevSnap = snap;
    snap = msg;
    cur = new Map(msg.players.map((p) => [p.id, p]));
    if (!room) return;

    for (const p of msg.players) {
      let v = views.get(p.id);
      if (!v) {
        v = {
          sx: p.x, sy: p.y,
          x: p.x, y: p.y,
          px: p.x, py: p.y, pvx: 0, pvy: 0,
          walk: 0, animVx: 0, animVy: 0, speed: 0, face: 1,
          koT: 0, koDx: 0, koDy: 0, koLeft: false,
          seed: Math.random() * 10,
        };
        views.set(p.id, v);
      }
      v.sx = p.x;
      v.sy = p.y;
      if (p.id === myId) {
        v.px += (p.x - v.px) * 0.3;
        v.py += (p.y - v.py) * 0.3;
        if (!p.alive || msg.countdown > 0 || Math.hypot(p.x - v.px, p.y - v.py) > 90) {
          v.px = p.x; v.py = p.y; v.pvx = 0; v.pvy = 0;
        }
      } else if (Math.hypot(p.x - v.x, p.y - v.y) > 120) {
        v.x = p.x; v.y = p.y;
      }
    }
    for (const ev of msg.events || []) handleEvent(ev);
  }

  function updateViews(dt, now) {
    if (!snap || !room) return;
    const playing = snap.phase === 'play' && snap.countdown <= 0;

    // Local prediction for my own wrestler (keeps drag control snappy).
    const me = cur.get(myId);
    const mv = views.get(myId);
    if (mv && me) {
      if (playing && me.alive) {
        if (me.dash) {
          const k = Math.min(1, dt * 18);
          mv.px += (me.x - mv.px) * k;
          mv.py += (me.y - mv.py) * k;
          mv.pvx = 0; mv.pvy = 0;
        } else {
          const lvl = LEVEL_DEFS[room.level] || LEVEL_DEFS[0];
          const k = 12 * lvl.grip;
          const a = 1 - Math.exp(-k * dt);
          mv.pvx += (input.x * PRED_SPEED - mv.pvx) * a;
          mv.pvy += (input.y * PRED_SPEED - mv.pvy) * a;
          mv.px += mv.pvx * dt;
          mv.py += mv.pvy * dt;
          const pull = Math.min(1, dt * 3);
          mv.px += (me.x - mv.px) * pull;
          mv.py += (me.y - mv.py) * pull;
          if (Math.hypot(me.x - mv.px, me.y - mv.py) > 90) { mv.px = me.x; mv.py = me.y; mv.pvx = 0; mv.pvy = 0; }
        }
      } else {
        mv.px = me.x; mv.py = me.y; mv.pvx = 0; mv.pvy = 0;
      }
      mv.x = mv.px;
      mv.y = mv.py;
    }

    for (const [id, v] of views) {
      const p = cur.get(id);
      if (!p) continue;
      if (id !== myId) {
        const k = 1 - Math.exp(-18 * dt);
        v.x += (p.x - v.x) * k;
        v.y += (p.y - v.y) * k;
        if (Math.hypot(p.x - v.x, p.y - v.y) > 120) { v.x = p.x; v.y = p.y; }
      }
      const avx = (p.vx || 0), avy = (p.vy || 0);
      const ka = Math.min(1, dt * 12);
      v.animVx += (avx - v.animVx) * ka;
      v.animVy += (avy - v.animVy) * ka;
      const sp = Math.hypot(avx, avy);
      v.speed += (sp - v.speed) * ka;
      v.walk += v.speed * dt * 0.085;
      if (!p.alive) v.koT = Math.min(1, v.koT + dt / 0.45);
      else v.koT = 0;
    }

    // countdown beeps
    if (snap.phase === 'play' && snap.countdown > 0) {
      const n = Math.ceil(snap.countdown);
      if (n !== lastCount && n <= 3) { lastCount = n; sfx('count'); }
    } else if (lastCount !== 0 && snap.countdown <= 0) {
      lastCount = 0;
    }
  }

  // ---------------------------------------------------------------- effects + events

  const fx = [];
  let shakeT = 0, shakeDur = 0, shakeMag = 0;
  let goFlash = 0;
  let lastCount = 0;

  function shake(mag, dur) {
    if (mag >= shakeMag * (shakeDur > 0 ? shakeT / shakeDur : 0)) {
      shakeMag = mag; shakeDur = dur; shakeT = dur;
    }
  }

  function spawnHit(x, y, power) {
    fx.push({ type: 'burst', x, y, t: 0, life: 0.26, r: 24 + power * 14, color: '#fff1c2' });
    for (let i = 0; i < 7; i++) {
      const a = Math.random() * TAU;
      const sp = 90 + Math.random() * 170;
      fx.push({ type: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t: 0, life: 0.2 + Math.random() * 0.14, color: i % 2 ? '#ffd27a' : '#ffffff' });
    }
    fx.push({ type: 'text', x, y: y - 22, t: 0, life: 0.5, text: 'DON!', color: '#ffd27a' });
  }

  function spawnStomp(x, y, r) {
    fx.push({ type: 'ring', x, y, r, t: 0, life: 0.42, color: '#ffcf8a', w: 8 });
    fx.push({ type: 'ring', x, y, r: r * 0.72, t: -0.05, life: 0.4, color: '#ffffff', w: 4 });
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU + Math.random() * 0.3;
      fx.push({ type: 'dust', x: x + Math.cos(a) * 16, y: y + Math.sin(a) * 16, vx: Math.cos(a) * r * 1.5, vy: Math.sin(a) * r * 1.5, t: 0, life: 0.45, r: 7 + Math.random() * 5 });
    }
  }

  function spawnDash(x, y, dx, dy) {
    fx.push({ type: 'streak', x, y, dx, dy, t: 0, life: 0.24, color: 'rgba(255,255,255,.85)' });
  }

  function spawnKO(x, y) {
    fx.push({ type: 'ring', x, y, r: 46, t: 0, life: 0.5, color: '#ff8a5c', w: 5 });
    fx.push({ type: 'text', x, y: y - 26, t: 0, life: 0.95, text: 'OUT!', color: '#ff9a6a', big: true });
  }

  function spawnBump(x, y, p) {
    fx.push({ type: 'ring', x, y, r: 12 + p * 10, t: 0, life: 0.22, color: 'rgba(255,240,220,.75)', w: 3 });
  }

  function handleEvent(ev) {
    switch (ev.t) {
      case 'go':
        goFlash = 0.9; sfx('go');
        break;
      case 'dash':
        spawnDash(ev.x, ev.y, ev.dx, ev.dy);
        if (ev.id === myId) shake(2.5, 0.12);
        sfx('dash');
        break;
      case 'hit':
        spawnHit(ev.x, ev.y, ev.p || 0.6);
        shake(5, 0.16);
        sfx('hit');
        break;
      case 'bump':
        spawnBump(ev.x, ev.y, ev.p || 0.4);
        sfx('bump');
        break;
      case 'stomp':
        spawnStomp(ev.x, ev.y, ev.r);
        shake(8, 0.3);
        sfx('stomp');
        break;
      case 'ko': {
        const v = views.get(ev.id);
        if (v) {
          v.koDx = ev.dx || 0; v.koDy = ev.dy || 0; v.koLeft = !!ev.left;
          v.koT = Math.max(v.koT, 0.001);
        }
        spawnKO(ev.x, ev.y);
        shake(9, 0.32);
        sfx('ko');
        break;
      }
      case 'roundEnd':
        sfx('gong');
        break;
      default: break;
    }
  }

  function updateFx(dt) {
    for (let i = fx.length - 1; i >= 0; i--) {
      const e = fx[i];
      e.t += dt;
      if (e.t < 0) continue;
      if (e.type === 'spark') {
        e.x += e.vx * dt; e.y += e.vy * dt;
        const d = Math.pow(0.03, dt);
        e.vx *= d; e.vy *= d;
      } else if (e.type === 'dust') {
        e.x += e.vx * dt; e.y += e.vy * dt;
        const d = Math.pow(0.06, dt);
        e.vx *= d; e.vy *= d;
      } else if (e.type === 'text') {
        e.y -= 26 * dt;
      }
      if (e.t >= e.life) fx.splice(i, 1);
    }
    if (shakeT > 0) shakeT = Math.max(0, shakeT - dt);
    if (goFlash > 0) goFlash = Math.max(0, goFlash - dt);
  }

  // ---------------------------------------------------------------- sound

  let actx = null;

  function unlockAudio() {
    if (!actx) {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) actx = new AC();
      } catch { actx = null; }
    }
    if (actx && actx.state === 'suspended') {
      try { actx.resume(); } catch { /* ignore */ }
    }
  }

  function beep(freq, dur, type, vol, slideTo, delay) {
    if (!actx) return;
    try {
      const t0 = actx.currentTime + (delay || 0);
      const o = actx.createOscillator();
      const g = actx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t0);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g);
      g.connect(actx.destination);
      o.start(t0);
      o.stop(t0 + dur + 0.03);
    } catch { /* ignore */ }
  }

  function noise(dur, vol, delay) {
    if (!actx) return;
    try {
      const t0 = actx.currentTime + (delay || 0);
      const len = Math.floor(actx.sampleRate * dur);
      const buf = actx.createBuffer(1, len, actx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = actx.createBufferSource();
      src.buffer = buf;
      const g = actx.createGain();
      g.gain.value = vol;
      const f = actx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 900;
      src.connect(f); f.connect(g); g.connect(actx.destination);
      src.start(t0);
    } catch { /* ignore */ }
  }

  function sfx(name) {
    if (!actx) return;
    switch (name) {
      case 'hit': beep(120, 0.14, 'triangle', 0.5, 55); noise(0.1, 0.32); break;
      case 'bump': beep(90, 0.07, 'triangle', 0.2, 60); break;
      case 'stomp': beep(75, 0.34, 'sine', 0.5, 32); noise(0.25, 0.36); break;
      case 'dash': beep(280, 0.12, 'sawtooth', 0.1, 620); break;
      case 'ko': beep(190, 0.3, 'square', 0.16, 70); beep(660, 0.25, 'sine', 0.14, 440, 0.05); break;
      case 'go': beep(880, 0.14, 'square', 0.13); break;
      case 'count': beep(440, 0.08, 'square', 0.11); break;
      case 'gong': beep(196, 0.7, 'sine', 0.28, 170); beep(293, 0.5, 'sine', 0.1, 250, 0.02); break;
      case 'tick': beep(520, 0.04, 'square', 0.07); break;
      default: break;
    }
  }

  // ---------------------------------------------------------------- drawing: wrestlers

  function drawLeg(c, hipX, footX, footY, pal) {
    const kneeX = hipX * 1.18;
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = pal.skinD;
    c.lineWidth = 15;
    c.beginPath(); c.moveTo(hipX, -25); c.quadraticCurveTo(kneeX, -12, footX, -4 + footY); c.stroke();
    c.strokeStyle = pal.skin;
    c.lineWidth = 11.5;
    c.beginPath(); c.moveTo(hipX, -25); c.quadraticCurveTo(kneeX, -12, footX, -4 + footY); c.stroke();
    const side = footX < 0 ? -1.5 : 1.5;
    c.fillStyle = pal.skinD;
    c.beginPath(); c.ellipse(footX + side, 0.6 + footY * 0.4, 7.6, 4.2, 0, 0, TAU); c.fill();
    c.fillStyle = pal.skin;
    c.beginPath(); c.ellipse(footX + side, -0.5 + footY * 0.4, 6.2, 3.1, 0, 0, TAU); c.fill();
    c.restore();
  }

  function drawArm(c, shX, shY, hx, hy, pal) {
    const mx = (shX + hx) / 2 + (shX < 0 ? -5 : 5);
    const my = (shY + hy) / 2 + 1.5;
    c.save();
    c.lineCap = 'round';
    c.strokeStyle = pal.skinD;
    c.lineWidth = 13;
    c.beginPath(); c.moveTo(shX, shY); c.quadraticCurveTo(mx, my, hx, hy); c.stroke();
    c.strokeStyle = pal.skin;
    c.lineWidth = 10;
    c.beginPath(); c.moveTo(shX, shY); c.quadraticCurveTo(mx, my, hx, hy); c.stroke();
    c.fillStyle = pal.skin;
    c.beginPath(); c.arc(hx, hy, 5.6, 0, TAU); c.fill();
    c.strokeStyle = 'rgba(70, 30, 10, .28)';
    c.lineWidth = 1.2;
    c.stroke();
    c.restore();
  }

  // Draws one sumo wrestler. Feet sit on (sx, sy) in screen pixels; the figure is drawn in logical units, scaled by s.
  function drawWrestler(c, sx, sy, s, o) {
    const pal = o.pal;
    const alive = o.mode !== 'ko';
    const koE = 1 - Math.pow(1 - (o.koT || 0), 2);
    const offX = (o.koDx || 0) * 30 * koE;
    const offY = (o.koDy || 0) * 30 * koE;
    const alpha = alive ? 1 : (o.koLeft ? 1 - 0.92 * koE : 1 - 0.5 * koE);

    // ground shadow
    if (alive || koE < 0.7) {
      c.save();
      c.globalAlpha = 0.3 * (alive ? 1 : 1 - koE * 0.6);
      c.fillStyle = '#000';
      c.beginPath();
      c.ellipse(sx, sy + 3 * s, 26 * s, 8.5 * s, 0, 0, TAU);
      c.fill();
      c.restore();
    }

    // ring under my own wrestler
    if (o.isSelf && alive) {
      c.save();
      c.strokeStyle = pal.main;
      c.globalAlpha = 0.85;
      c.lineWidth = 2.5 * s;
      c.beginPath();
      c.ellipse(sx, sy + 3 * s, 32 * s, 12 * s, 0, 0, TAU);
      c.stroke();
      c.restore();
    }

    c.save();
    c.globalAlpha = alpha;
    c.translate(sx + offX * s, sy + offY * s);
    c.scale(s, s);

    // fall rotation for KO, small lean for movement
    let rot;
    if (!alive) {
      const dir = (o.koDx === 0 && o.koDy === 0) ? 1 : (o.koDx >= 0 ? 1 : -1);
      rot = dir * (o.koLeft ? 0.7 : 1.3) * koE;
    } else {
      rot = o.lean;
    }
    c.rotate(rot);

    if (alive && o.hit > 0) {
      const hp = Math.min(1, o.hit / 0.3);
      c.scale(1 + 0.12 * hp, 1 - 0.1 * hp);
    }
    c.scale(o.face, 1);

    const mode = o.mode;
    const moving = mode === 'walk' || mode === 'dash';
    const sw = Math.sin(o.walk);
    const cw = Math.cos(o.walk);
    const idleBob = Math.sin(o.t * 2.2 + o.seed) * 1.1;
    const bob = moving ? Math.abs(sw) * 1.6 : idleBob;

    // ---------- legs
    const stride = mode === 'dash' ? 8 : (mode === 'walk' ? 6.5 : 0);
    const footLX = -11 + sw * stride;
    const footRX = 11 - sw * stride;
    const footLY = -Math.max(0, cw) * 3;
    const footRY = -Math.max(0, -cw) * 3;
    drawLeg(c, -10, footLX, footLY, pal);
    drawLeg(c, 10, footRX, footRY, pal);

    // ---------- upper body group (bobs a little)
    c.save();
    c.translate(0, bob * 0.6);

    // torso
    const torso = new Path2D();
    torso.moveTo(-18, -57);
    torso.bezierCurveTo(-9, -61, 9, -61, 18, -57);
    torso.bezierCurveTo(27, -53, 27, -40, 24, -33);
    torso.bezierCurveTo(23, -27, 21, -23, 17, -22);
    torso.lineTo(-17, -22);
    torso.bezierCurveTo(-21, -23, -23, -27, -24, -33);
    torso.bezierCurveTo(-27, -40, -27, -53, -18, -57);
    torso.closePath();
    const tg = c.createLinearGradient(-20, -60, 22, -20);
    tg.addColorStop(0, pal.skin);
    tg.addColorStop(1, pal.skinD);
    c.fillStyle = tg;
    c.fill(torso);
    c.lineWidth = 1.6;
    c.strokeStyle = 'rgba(60, 25, 10, .35)';
    c.stroke(torso);
    // belly highlight
    const hg = c.createRadialGradient(-8, -44, 2, -4, -40, 26);
    hg.addColorStop(0, 'rgba(255,255,255,.22)');
    hg.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = hg;
    c.fill(torso);
    // chest + belly lines
    c.strokeStyle = 'rgba(90, 40, 15, .3)';
    c.lineWidth = 1.4;
    c.lineCap = 'round';
    c.beginPath(); c.moveTo(-13, -49); c.quadraticCurveTo(-7, -45, -2, -49); c.stroke();
    c.beginPath(); c.moveTo(2, -49); c.quadraticCurveTo(7, -45, 13, -49); c.stroke();
    c.beginPath(); c.moveTo(-9, -30); c.quadraticCurveTo(0, -27.5, 9, -30); c.stroke();
    c.fillStyle = 'rgba(90, 40, 15, .45)';
    c.beginPath(); c.arc(0, -34, 1.1, 0, TAU); c.fill();

    // mawashi (belt)
    const belt = new Path2D();
    belt.moveTo(-23, -32);
    belt.lineTo(23, -32);
    belt.lineTo(23, -24);
    belt.quadraticCurveTo(13, -21, 10, -8);
    belt.quadraticCurveTo(0, -4.5, -10, -8);
    belt.quadraticCurveTo(-13, -21, -23, -24);
    belt.closePath();
    const bg2 = c.createLinearGradient(0, -33, 0, -6);
    bg2.addColorStop(0, pal.main);
    bg2.addColorStop(1, pal.dark);
    c.fillStyle = bg2;
    c.fill(belt);
    c.lineWidth = 1.5;
    c.strokeStyle = 'rgba(0,0,0,.35)';
    c.stroke(belt);
    c.save();
    c.strokeStyle = 'rgba(255,255,255,.35)';
    c.lineWidth = 1.6;
    c.beginPath(); c.moveTo(-20, -30); c.lineTo(20, -30); c.stroke();
    c.restore();
    // knot
    c.fillStyle = pal.dark;
    c.beginPath(); c.roundRect(-4.5, -28, 9, 12, 2.5); c.fill();
    c.strokeStyle = 'rgba(0,0,0,.25)';
    c.lineWidth = 1;
    c.stroke();
    c.save();
    c.globalAlpha *= 0.55;
    c.strokeStyle = pal.trim;
    c.lineWidth = 1.2;
    c.beginPath(); c.moveTo(-8.5, -8.5); c.quadraticCurveTo(0, -5.2, 8.5, -8.5); c.stroke();
    c.restore();

    // arms
    let hL, hR;
    if (mode === 'dash') {
      hL = { x: 31, y: -45 };
      hR = { x: 38, y: -39 };
    } else if (mode === 'hit') {
      hL = { x: -35, y: -43 };
      hR = { x: 35, y: -40 };
    } else if (mode === 'ko') {
      hL = { x: -34, y: -30 };
      hR = { x: 34, y: -28 };
    } else {
      const swing = moving ? sw * 5.5 : Math.sin(o.t * 2.2 + o.seed) * 1.2;
      hL = { x: -29 + swing, y: -28 - Math.abs(swing) * 0.3 };
      hR = { x: 29 - swing, y: -28 - Math.abs(swing) * 0.3 };
    }
    drawArm(c, -19, -52, hL.x, hL.y, pal);
    drawArm(c, 19, -52, hR.x, hR.y, pal);

    // head
    const hx0 = 0, hy0 = -66;
    c.fillStyle = pal.skinD;
    c.beginPath(); c.arc(hx0 - 10.5, hy0 + 0.5, 2.6, 0, TAU); c.fill();
    c.beginPath(); c.arc(hx0 + 10.5, hy0 + 0.5, 2.6, 0, TAU); c.fill();
    const fg = c.createRadialGradient(hx0 - 4, hy0 - 4, 1, hx0, hy0, 13);
    fg.addColorStop(0, pal.skin);
    fg.addColorStop(1, pal.skinD);
    c.fillStyle = fg;
    c.beginPath(); c.ellipse(hx0, hy0, 11, 10.6, 0, 0, TAU); c.fill();
    c.strokeStyle = 'rgba(60, 25, 10, .35)';
    c.lineWidth = 1.4;
    c.stroke();

    // hair cap
    c.fillStyle = pal.hair;
    c.beginPath();
    c.moveTo(hx0 - 11.4, hy0 - 1.5);
    c.quadraticCurveTo(hx0 - 12.5, hy0 - 11.5, hx0, hy0 - 11.8);
    c.quadraticCurveTo(hx0 + 12.5, hy0 - 11.5, hx0 + 11.4, hy0 - 1.5);
    c.quadraticCurveTo(hx0 + 7, hy0 - 6.2, hx0 + 2.5, hy0 - 6.6);
    c.quadraticCurveTo(hx0 - 4, hy0 - 7, hx0 - 6, hy0 - 4.6);
    c.quadraticCurveTo(hx0 - 9, hy0 - 5.4, hx0 - 11.4, hy0 - 1.5);
    c.closePath();
    c.fill();
    // sideburns
    c.beginPath(); c.moveTo(hx0 - 11, hy0 - 2.5); c.lineTo(hx0 - 9.6, hy0 + 2.4); c.lineTo(hx0 - 8.2, hy0 - 3.2); c.closePath(); c.fill();
    c.beginPath(); c.moveTo(hx0 + 11, hy0 - 2.5); c.lineTo(hx0 + 9.6, hy0 + 2.4); c.lineTo(hx0 + 8.2, hy0 - 3.2); c.closePath(); c.fill();
    // topknot (chonmage)
    c.fillRect(hx0 - 2.4, hy0 - 14, 4.8, 5);
    c.beginPath(); c.ellipse(hx0, hy0 - 16.5, 5, 3.6, 0, 0, TAU); c.fill();
    c.strokeStyle = pal.trim;
    c.lineWidth = 1.3;
    c.beginPath(); c.moveTo(hx0 - 2.6, hy0 - 11.6); c.lineTo(hx0 + 2.6, hy0 - 11.6); c.stroke();

    // face
    const ey = hy0 + 0.2;
    const ex = 4.6;
    c.strokeStyle = '#2a1a12';
    c.fillStyle = '#2a1a12';
    c.lineWidth = 1.7;
    c.lineCap = 'round';
    if (!alive || mode === 'ko') {
      for (const sgn of [-1, 1]) {
        const x0 = sgn * ex;
        c.beginPath();
        c.moveTo(x0 - 1.7, ey - 1.7); c.lineTo(x0 + 1.7, ey + 1.7);
        c.moveTo(x0 + 1.7, ey - 1.7); c.lineTo(x0 - 1.7, ey + 1.7);
        c.stroke();
      }
      c.beginPath();
      c.moveTo(-3.4, hy0 + 5.4); c.quadraticCurveTo(-1.6, hy0 + 4.2, 0, hy0 + 5.4);
      c.quadraticCurveTo(1.6, hy0 + 6.6, 3.4, hy0 + 5.4);
      c.stroke();
    } else if (mode === 'hit') {
      c.beginPath();
      c.moveTo(-ex - 1.8, ey - 1.6); c.lineTo(-ex + 1.2, ey); c.lineTo(-ex - 1.8, ey + 1.6);
      c.moveTo(ex + 1.8, ey - 1.6); c.lineTo(ex - 1.2, ey); c.lineTo(ex + 1.8, ey + 1.6);
      c.stroke();
      c.beginPath(); c.ellipse(0, hy0 + 5.4, 2, 2.4, 0, 0, TAU); c.fill();
    } else if (mode === 'dash') {
      for (const sgn of [-1, 1]) {
        c.beginPath(); c.ellipse(sgn * ex, ey, 1.7, 2.3, 0, 0, TAU); c.fill();
        c.beginPath(); c.moveTo(sgn * (ex + 3.2), ey - 4.6); c.lineTo(sgn * (ex - 2.2), ey - 2.4); c.stroke();
      }
      c.save();
      c.fillStyle = '#5a1a12';
      c.beginPath(); c.ellipse(0, hy0 + 5.6, 3.2, 2.8, 0, 0, TAU); c.fill();
      c.restore();
    } else {
      for (const sgn of [-1, 1]) {
        c.beginPath(); c.ellipse(sgn * ex, ey, 1.5, 2.1, 0, 0, TAU); c.fill();
        c.beginPath(); c.moveTo(sgn * (ex + 3), ey - 4.4); c.lineTo(sgn * (ex - 1.8), ey - 3.2); c.stroke();
      }
      c.beginPath(); c.moveTo(-2.8, hy0 + 5.2); c.lineTo(2.8, hy0 + 5.2); c.stroke();
    }
    // blush
    c.fillStyle = 'rgba(230, 90, 70, .25)';
    c.beginPath(); c.ellipse(-7.4, hy0 + 3.4, 2, 1.2, 0, 0, TAU); c.fill();
    c.beginPath(); c.ellipse(7.4, hy0 + 3.4, 2, 1.2, 0, 0, TAU); c.fill();

    c.restore(); // upper body bobs
    c.restore(); // sprite transform

    // name pill above the head (screen space)
    if (o.name && alive) {
      c.save();
      c.globalAlpha = 1;
      const fs = Math.max(10, Math.round(11 * Math.min(1.15, s / 0.8)));
      c.font = '700 ' + fs + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const tw = c.measureText(o.name).width;
      const px = sx;
      const py = sy - 93 * s;
      const bw = tw + 12, bh = fs + 7;
      c.fillStyle = 'rgba(12, 8, 6, .68)';
      c.beginPath(); c.roundRect(px - bw / 2, py - bh / 2, bw, bh, bh / 2); c.fill();
      c.fillStyle = '#fff3e0';
      c.fillText(o.name, px, py + 0.5);
      c.restore();
    }
  }

  // ---------------------------------------------------------------- drawing: arena, effects, frame

  const vf = { cx: 0, cy: 0, s: 1, shx: 0, shy: 0 };

  // The platform, floor and decor never change during a level, so render them
  // once into an offscreen canvas (in arena units) and blit it each frame.
  const arenaCache = new Map();

  function getArenaBase(lvl, th) {
    const hit = arenaCache.get(lvl.id);
    if (hit) return hit;
    const base = lvl.ring;
    const platR = base + 15;
    const E = base + 60;
    const px = Math.ceil(E * 3.2);
    const cv = document.createElement('canvas');
    cv.width = cv.height = px;
    const g = cv.getContext('2d');
    g.scale(px / (E * 2), px / (E * 2));
    g.translate(E, E);

    // platform drop shadow
    g.fillStyle = 'rgba(0,0,0,.45)';
    g.beginPath(); g.arc(0, 9, platR + 2, 0, TAU); g.fill();
    // platform rim
    const rim = g.createLinearGradient(0, -platR, 0, platR);
    rim.addColorStop(0, th.rim[0]);
    rim.addColorStop(1, th.rim[1]);
    g.fillStyle = rim;
    g.beginPath(); g.arc(0, 0, platR, 0, TAU); g.fill();
    g.lineWidth = 3.5;
    g.strokeStyle = 'rgba(0,0,0,.35)';
    g.stroke();

    // floor surface
    g.save();
    g.beginPath(); g.arc(0, 0, base, 0, TAU); g.clip();
    const sg = g.createRadialGradient(-base * 0.22, -base * 0.28, base * 0.08, 0, 0, base);
    sg.addColorStop(0, th.surf[0]);
    sg.addColorStop(0.55, th.surf[1]);
    sg.addColorStop(1, th.surf[2]);
    g.fillStyle = sg;
    g.fillRect(-base, -base, base * 2, base * 2);

    if (lvl.id === 'dohyo' || lvl.id === 'tiny') {
      g.fillStyle = '#3a2412';
      for (const d of decor.speckles) {
        g.globalAlpha = d.a;
        g.beginPath(); g.arc(d.x * base, d.y * base, d.s, 0, TAU); g.fill();
      }
      g.globalAlpha = 1;
      // center start lines (shikiri-sen)
      g.strokeStyle = 'rgba(255,255,255,.55)';
      g.lineWidth = 3.2;
      g.lineCap = 'round';
      g.beginPath(); g.moveTo(-11, -15); g.lineTo(-11, 15); g.moveTo(11, -15); g.lineTo(11, 15); g.stroke();
      g.strokeStyle = 'rgba(60, 35, 15, .22)';
      g.lineWidth = 2;
      g.beginPath(); g.arc(0, 0, base * 0.82, 0, TAU); g.stroke();
    }
    if (lvl.id === 'tiny') {
      g.strokeStyle = 'rgba(255, 232, 150, .6)';
      g.lineWidth = 3;
      g.beginPath(); g.arc(0, 0, base * 0.86, 0, TAU); g.stroke();
      g.lineWidth = 2;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU;
        g.beginPath();
        g.moveTo(Math.cos(a) * base * 0.87, Math.sin(a) * base * 0.87);
        g.lineTo(Math.cos(a) * base * 0.93, Math.sin(a) * base * 0.93);
        g.stroke();
      }
    }
    if (lvl.id === 'ice') {
      g.strokeStyle = 'rgba(255,255,255,.55)';
      g.lineWidth = 2;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      for (const cr of decor.cracks) {
        g.beginPath();
        cr.forEach((pt, i) => { if (i === 0) g.moveTo(pt[0], pt[1]); else g.lineTo(pt[0], pt[1]); });
        g.stroke();
      }
      g.fillStyle = 'rgba(255,255,255,.5)';
      for (const d of decor.speckles) {
        g.globalAlpha = d.a * 2.2;
        g.beginPath(); g.arc(d.x * base, d.y * base, d.s * 0.8, 0, TAU); g.fill();
      }
      g.globalAlpha = 1;
    }
    if (lvl.id === 'shrink') {
      g.strokeStyle = 'rgba(255, 150, 90, .5)';
      g.lineWidth = 2.4;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      for (const cr of decor.cracks) {
        g.beginPath();
        cr.forEach((pt, i) => { if (i === 0) g.moveTo(pt[0], pt[1]); else g.lineTo(pt[0], pt[1]); });
        g.stroke();
      }
    }
    g.restore();

    const out = { cv, E };
    arenaCache.set(lvl.id, out);
    return out;
  }

  function drawArena(c, lvl, th, ringR, now) {
    const base = lvl.ring;
    const { cv, E } = getArenaBase(lvl, th);
    c.drawImage(cv, -E, -E, E * 2, E * 2);

    // dark area outside the current ring when it has shrunk
    if (lvl.id === 'shrink' && ringR < base - 0.4) {
      c.beginPath();
      c.arc(0, 0, base, 0, TAU);
      c.arc(0, 0, ringR, 0, TAU);
      c.fillStyle = 'rgba(6, 3, 2, .55)';
      c.fill('evenodd');
    }

    // boundary straw ring with soft glow first
    if (lvl.id === 'ice') {
      c.strokeStyle = 'rgba(190, 235, 255, .16)';
      c.lineWidth = 26;
      c.beginPath(); c.arc(0, 0, ringR, 0, TAU); c.stroke();
    }
    if (lvl.id === 'shrink' && ringR < base - 0.4) {
      const pulse = 0.5 + 0.5 * Math.sin(now / 130);
      c.strokeStyle = 'rgba(255, 140, 80, ' + (0.18 + pulse * 0.22).toFixed(3) + ')';
      c.lineWidth = 22;
      c.beginPath(); c.arc(0, 0, ringR, 0, TAU); c.stroke();
    }
    c.lineCap = 'butt';
    c.beginPath(); c.arc(0, 0, ringR, 0, TAU); c.lineWidth = 11; c.strokeStyle = th.strawD; c.stroke();
    c.beginPath(); c.arc(0, 0, ringR, 0, TAU); c.lineWidth = 7.5; c.strokeStyle = th.straw; c.stroke();
    c.save();
    c.beginPath(); c.arc(0, 0, ringR, 0, TAU);
    c.lineWidth = 7.5;
    c.strokeStyle = th.strawD;
    c.globalAlpha = 0.55;
    c.setLineDash([2.6, 5]);
    c.stroke();
    c.restore();
    c.beginPath(); c.arc(0, 0, ringR - 9.5, 0, TAU);
    c.lineWidth = 2;
    c.strokeStyle = 'rgba(0,0,0,.22)';
    c.stroke();

    // dashed line of the original ring on the shrinking level
    if (lvl.id === 'shrink' && ringR < base - 0.4) {
      c.save();
      c.setLineDash([3, 8]);
      c.lineWidth = 2;
      c.strokeStyle = 'rgba(255, 200, 150, .4)';
      c.beginPath(); c.arc(0, 0, base, 0, TAU); c.stroke();
      c.restore();
    }
  }

  function drawPlayer(c, p, now) {
    const v = views.get(p.id);
    if (!v) return;
    const rp = room ? room.players.find((x) => x.id === p.id) : null;
    const pal = PALS[((rp ? rp.color : 0) % 4 + 4) % 4];
    const alive = p.alive;
    if (Math.abs(v.animVx) > 20) v.face = v.animVx >= 0 ? 1 : -1;
    let mode = 'idle';
    if (!alive) mode = 'ko';
    else if (p.dash) mode = 'dash';
    else if (p.hit > 0) mode = 'hit';
    else if (v.speed > 28) mode = 'walk';
    const lean = alive ? clamp(v.animVx / 190, -1, 1) * 0.12 : 0;
    const sx = vf.cx + v.x * vf.s + vf.shx;
    const sy = vf.cy + v.y * vf.s + vf.shy;

    // dash speed lines behind the wrestler
    if (p.dash && alive) {
      const ang = Math.atan2(p.vy || 0, p.vx || 0);
      c.save();
      c.translate(sx, sy - 26 * vf.s);
      c.rotate(ang);
      c.globalAlpha = 0.45;
      c.strokeStyle = '#ffffff';
      c.lineCap = 'round';
      for (const off of [-10, 0, 10]) {
        c.beginPath();
        c.moveTo(-30 * vf.s, off * vf.s);
        c.lineTo(-(48 + (off === 0 ? 14 : 0)) * vf.s, off * vf.s);
        c.lineWidth = 2 * vf.s;
        c.stroke();
      }
      c.restore();
    }

    drawWrestler(c, sx, sy, vf.s, {
      pal,
      mode,
      face: v.face || 1,
      lean,
      walk: v.walk,
      t: now / 1000,
      seed: v.seed,
      isSelf: p.id === myId,
      koT: v.koT,
      koDx: v.koDx,
      koDy: v.koDy,
      koLeft: v.koLeft,
      name: rp ? rp.name : '',
      hit: p.hit || 0,
    });
  }

  function drawFx(c) {
    for (const e of fx) {
      if (e.t < 0) continue;
      const pr = clamp(e.t / e.life, 0, 1);
      const alpha = 1 - pr;
      if (e.type === 'ring') {
        const ease = 1 - Math.pow(1 - pr, 2.2);
        c.save();
        c.globalAlpha = alpha * 0.9;
        c.strokeStyle = e.color;
        c.lineWidth = (e.w || 6) * (1 - pr * 0.75) + 1;
        c.beginPath(); c.arc(e.x, e.y, e.r * (0.25 + 0.75 * ease), 0, TAU); c.stroke();
        c.restore();
      } else if (e.type === 'burst') {
        const ease = 1 - Math.pow(1 - pr, 2);
        c.save();
        c.globalAlpha = alpha * alpha * 0.85;
        c.fillStyle = e.color;
        c.beginPath();
        const pts = 8, R = e.r * (0.5 + 0.6 * ease);
        for (let i = 0; i < pts * 2; i++) {
          const a = (i / (pts * 2)) * TAU;
          const rr = i % 2 === 0 ? R : R * 0.5;
          if (i === 0) c.moveTo(e.x + Math.cos(a) * rr, e.y + Math.sin(a) * rr);
          else c.lineTo(e.x + Math.cos(a) * rr, e.y + Math.sin(a) * rr);
        }
        c.closePath();
        c.fill();
        c.restore();
      } else if (e.type === 'spark') {
        c.save();
        c.globalAlpha = alpha;
        c.strokeStyle = e.color;
        c.lineWidth = 2.6;
        c.lineCap = 'round';
        c.beginPath();
        c.moveTo(e.x, e.y);
        c.lineTo(e.x - e.vx * 0.035, e.y - e.vy * 0.035);
        c.stroke();
        c.restore();
      } else if (e.type === 'dust') {
        c.save();
        c.globalAlpha = alpha * 0.5;
        c.fillStyle = '#ead9bc';
        c.beginPath(); c.arc(e.x, e.y, e.r * (1 + pr * 0.9), 0, TAU); c.fill();
        c.restore();
      } else if (e.type === 'streak') {
        c.save();
        c.globalAlpha = alpha * 0.8;
        c.strokeStyle = e.color;
        c.lineCap = 'round';
        const len = 14 + 55 * pr;
        for (const off of [-9, 0, 9]) {
          const px = -e.dy * off, py = e.dx * off;
          c.lineWidth = off === 0 ? 3 : 2;
          c.beginPath();
          c.moveTo(e.x + px + e.dx * (8 - len * 0.4), e.y + py + e.dy * (8 - len * 0.4));
          c.lineTo(e.x + px - e.dx * len, e.y + py - e.dy * len);
          c.stroke();
        }
        c.restore();
      } else if (e.type === 'text') {
        c.save();
        const pop = 1 + 0.45 * Math.pow(1 - pr, 2);
        const size = (e.big ? 26 : 15) * pop;
        c.globalAlpha = Math.min(1, alpha * 1.6);
        c.font = '900 ' + size.toFixed(1) + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.lineWidth = 4;
        c.lineJoin = 'round';
        c.strokeStyle = 'rgba(20, 10, 6, .85)';
        c.strokeText(e.text, e.x, e.y);
        c.fillStyle = e.color;
        c.fillText(e.text, e.x, e.y);
        c.restore();
      }
    }
  }

  function drawScreenOverlays(c, W, H, cx, cy, s, now) {
    // countdown
    if (snap && snap.phase === 'play' && snap.countdown > 0 && currentScreen === 'game') {
      const n = Math.ceil(snap.countdown);
      const frac = snap.countdown - Math.floor(snap.countdown);
      const pop = 1 + frac * 0.22;
      c.save();
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = '700 13px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      c.fillStyle = 'rgba(255, 244, 230, .85)';
      c.fillText('GET READY', cx, cy - 74);
      c.font = '900 ' + Math.round(92 * pop) + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      c.lineWidth = 10;
      c.lineJoin = 'round';
      c.strokeStyle = 'rgba(20, 10, 6, .8)';
      c.strokeText(String(n), cx, cy + 4);
      c.fillStyle = '#ffd27a';
      c.fillText(String(n), cx, cy + 4);
      c.restore();
    } else if (goFlash > 0 && currentScreen === 'game') {
      const pr = 1 - goFlash / 0.9;
      c.save();
      c.globalAlpha = Math.min(1, goFlash * 1.6);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = '900 ' + Math.round(76 + pr * 24) + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      c.lineWidth = 10;
      c.lineJoin = 'round';
      c.strokeStyle = 'rgba(20, 10, 6, .8)';
      c.strokeText('GO!', cx, cy);
      c.fillStyle = '#fff1c2';
      c.fillText('GO!', cx, cy);
      c.restore();
    }

    // joystick
    if (stick.active && currentScreen === 'game') {
      c.save();
      c.globalAlpha = 0.75;
      c.beginPath(); c.arc(stick.ox, stick.oy, STICK_R, 0, TAU);
      c.fillStyle = 'rgba(0,0,0,.28)';
      c.fill();
      c.lineWidth = 2;
      c.strokeStyle = 'rgba(255,255,255,.55)';
      c.stroke();
      const kx = stick.ox + stick.vx * (STICK_R - 12);
      const ky = stick.oy + stick.vy * (STICK_R - 12);
      c.beginPath(); c.arc(kx, ky, 20, 0, TAU);
      c.fillStyle = 'rgba(255, 240, 220, .9)';
      c.fill();
      c.restore();
    }

    // first-round hint
    if (currentScreen === 'game' && room && room.roundNo === 1 && snap && snap.phase === 'play' && snap.time < 4.5) {
      const a = clamp(4.5 - snap.time, 0, 1);
      c.save();
      c.globalAlpha = a * 0.9;
      c.font = '600 13px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const msg = 'Drag anywhere to move  ·  Dash and Stomp to shove';
      c.lineWidth = 4;
      c.strokeStyle = 'rgba(10, 6, 4, .8)';
      c.strokeText(msg, W / 2, H - 128);
      c.fillStyle = '#f4e2cc';
      c.fillText(msg, W / 2, H - 128);
      c.restore();
    }
  }

  // Screen space reserved for HUD elements, measured from the real layout so
  // landscape phones can use nearly the full height for the ring.
  function measureInsets(W, H) {
    let top = 10, bottom = 10, measured = false;
    if (screens.hud.classList.contains('hidden')) return { top, bottom };
    const zoneL = W * 0.3, zoneR = W * 0.7;
    for (const id of ['scoreboard', 'tech-buttons', 'btn-hud-leave']) {
      const el = $(id);
      if (typeof el.getBoundingClientRect !== 'function') continue;
      const r = el.getBoundingClientRect();
      measured = true;
      if (r.width === 0 || r.height === 0) continue;
      if (r.bottom <= H * 0.45) top = Math.max(top, r.bottom + 8);
      else if (r.left < zoneR && r.right > zoneL) bottom = Math.max(bottom, H - r.top + 8);
    }
    return measured ? { top, bottom } : { top: 84, bottom: 116 };
  }

  function draw(now, dt) {
    const W = window.innerWidth, H = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const cw = Math.round(W * dpr), ch = Math.round(H * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const c = ctx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    if (currentScreen !== 'game' && currentScreen !== 'over') return;

    const lvl = (room && LEVEL_DEFS[room.level]) || LEVEL_DEFS[0];
    const th = THEMES[lvl.id] || THEMES.dohyo;

    // background
    const bg = c.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, th.bg[0]);
    bg.addColorStop(1, th.bg[1]);
    c.fillStyle = bg;
    c.fillRect(0, 0, W, H);

    const ins = measureInsets(W, H);
    const availH = Math.max(120, H - ins.top - ins.bottom);
    const cx = W / 2;
    const cy = ins.top + availH / 2;
    const s = Math.min((W - 20) / 450, availH / 450);

    const glow = c.createRadialGradient(cx, cy, 10, cx, cy, Math.max(W, H) * 0.62);
    glow.addColorStop(0, th.glow);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = glow;
    c.fillRect(0, 0, W, H);

    let shx = 0, shy = 0;
    if (shakeT > 0 && shakeDur > 0) {
      const k = shakeT / shakeDur;
      shx = (Math.random() * 2 - 1) * shakeMag * k;
      shy = (Math.random() * 2 - 1) * shakeMag * k;
    }
    vf.cx = cx; vf.cy = cy; vf.s = s; vf.shx = shx; vf.shy = shy;

    const ringR = snap ? snap.ring : lvl.ring;

    c.save();
    c.translate(cx + shx, cy + shy);
    c.scale(s, s);

    drawArena(c, lvl, th, ringR, now);
    drawFx(c);
    c.restore();

    // Wrestlers are drawn in screen pixels (drawPlayer uses vf), outside the arena transform.
    if (snap) {
      const list = [];
      for (const p of snap.players) {
        const v = views.get(p.id);
        if (v) list.push({ p, v });
      }
      list.sort((a, b) => a.v.y - b.v.y);
      // fallen wrestlers first, then the ones still in the ring
      for (const it of list) if (!it.p.alive) drawPlayer(c, it.p, now);
      for (const it of list) if (it.p.alive) drawPlayer(c, it.p, now);
    }

    drawScreenOverlays(c, W, H, cx, cy, s, now);
  }

  // ---------------------------------------------------------------- HUD

  function updateHud() {
    const active = !!snap && snap.phase === 'play';
    const me = active ? cur.get(myId) : null;
    for (const k of [0, 1]) {
      const btn = $('tech-' + k);
      const cdEl = btn.querySelector('.tech-cd');
      const cd = me ? me.cd[k] : 0;
      const total = k === 0 ? DASH_TOTAL : STOMP_TOTAL;
      if (me && cd > 0) {
        btn.classList.add('cooling');
        btn.classList.remove('disabled');
        cdEl.textContent = String(Math.ceil(cd));
        cdEl.style.setProperty('--cd', (cd / total).toFixed(3));
      } else {
        btn.classList.remove('cooling');
        const ready = !!me && me.alive && snap.countdown <= 0;
        btn.classList.toggle('disabled', !ready);
      }
    }
  }

  // ---------------------------------------------------------------- main loop

  let lastFrame = performance.now();

  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;
    if (ws && ws.readyState === 1) pumpInput(now);
    if (currentScreen === 'game' || currentScreen === 'over') {
      updateViews(dt, now);
      updateFx(dt);
      draw(now, dt);
      if (currentScreen === 'game') updateHud();
    }
    requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- start

  if (location.protocol === 'file:') {
    menuNote('Open this page from the game server address (for example http://localhost:3000).', true);
  }
  unlockAudio();
  show('menu');
  connect();
  requestAnimationFrame(frame);
})();
