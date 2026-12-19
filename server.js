'use strict';

// Sumo Clash server: serves the web app and runs online rooms over WebSocket.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const sim = require('./sim');

const PORT = process.env.PORT ? Number(process.env.PORT) : 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};
const MAX_PLAYERS = 4;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const BOT_NAMES = ['Aki', 'Goro', 'Kenji', 'Taro'];

// ---------------------------------------------------------------- web server

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch {
    res.writeHead(400);
    return res.end();
  }
  if (urlPath === '/') urlPath = '/index.html';
  const file = path.normalize(path.join(PUBLIC, urlPath));
  if (!file.startsWith(PUBLIC + path.sep) && file !== PUBLIC) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

// ---------------------------------------------------------------- state

const rooms = new Map();
const clients = new Map(); // ws -> client
let nextId = 1;

function cleanName(raw) {
  const s = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 14);
  return s || 'Player';
}

function freeColor(room) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  let c = 0;
  while (used.has(c)) c++;
  return c;
}

function newCode() {
  let c;
  do {
    c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  } while (rooms.has(c));
  return c;
}

function makeRoom(client) {
  const room = {
    code: newCode(),
    hostId: client.id,
    phase: 'lobby',
    level: 0,
    roundNo: 0,
    players: new Map(),
    game: null,
    acc: 0,
    snapAcc: 0,
    pending: [],
  };
  rooms.set(room.code, room);
  return room;
}

function addHuman(room, client, name) {
  const p = { id: client.id, name, color: freeColor(room), bot: false, score: 0, ws: client.ws };
  room.players.set(p.id, p);
  client.room = room;
  return p;
}

function addBot(room) {
  if (room.players.size >= MAX_PLAYERS) return false;
  const taken = new Set([...room.players.values()].map((p) => p.name.toLowerCase()));
  const name = BOT_NAMES.find((n) => !taken.has(n.toLowerCase())) || 'Bot';
  const p = { id: 'b' + nextId++, name, color: freeColor(room), bot: true, score: 0, ws: null };
  room.players.set(p.id, p);
  return true;
}

function removeLastBot(room) {
  const bots = [...room.players.values()].filter((p) => p.bot);
  if (!bots.length) return false;
  room.players.delete(bots[bots.length - 1].id);
  return true;
}

// ---------------------------------------------------------------- messages

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function broadcast(room, obj) {
  const txt = JSON.stringify(obj);
  for (const p of room.players.values()) {
    if (p.ws && p.ws.readyState === 1) p.ws.send(txt);
  }
}

function roomState(room) {
  return {
    op: 'room',
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    level: room.level,
    roundNo: room.roundNo,
    winPoints: sim.WIN_POINTS,
    players: [...room.players.values()].map((p) => ({
      id: p.id, name: p.name, color: p.color, bot: p.bot, score: p.score,
    })),
  };
}

function broadcastRoom(room) {
  broadcast(room, roomState(room));
}

function sendErr(client, msg) {
  send(client.ws, { op: 'error', msg });
}

function leaveRoom(client) {
  const room = client.room;
  if (!room) return;
  client.room = null;
  if (room.phase === 'play' && room.game) room.game.removePlayer(client.id);
  room.players.delete(client.id);
  const humans = [...room.players.values()].filter((p) => !p.bot);
  if (!humans.length) {
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === client.id) room.hostId = humans[0].id;
  broadcastRoom(room);
}

function startRound(room) {
  if (room.phase === 'play') return false;
  if (room.players.size < 2) return false;
  if (room.phase === 'lobby' || room.phase === 'matchOver') {
    room.roundNo = 1;
    for (const p of room.players.values()) p.score = 0;
  } else if (room.phase === 'over') {
    room.roundNo += 1;
  } else {
    return false;
  }
  const list = [...room.players.values()].map((p) => ({ id: p.id, bot: p.bot }));
  room.game = new sim.Game(list, sim.LEVELS[room.level].id);
  room.phase = 'play';
  room.acc = 0;
  room.snapAcc = 0;
  room.pending = [];
  broadcastRoom(room);
  return true;
}

function finishRound(room) {
  const g = room.game;
  if (!g) return;
  const winner = g.winner ? room.players.get(g.winner) : null;
  if (winner) winner.score += 1;
  const matchOver = !!winner && winner.score >= sim.WIN_POINTS;
  room.phase = matchOver ? 'matchOver' : 'over';
  broadcast(room, { op: 'snap', ...g.snapshot(), events: room.pending.splice(0) });
  broadcastRoom(room);
}

function handleMessage(client, msg) {
  const room = client.room;
  const isHost = room && room.hostId === client.id;

  switch (msg.op) {
    case 'create': {
      if (room) leaveRoom(client);
      const r = makeRoom(client);
      addHuman(r, client, cleanName(msg.name));
      broadcastRoom(r);
      break;
    }
    case 'practice': {
      if (room) leaveRoom(client);
      const r = makeRoom(client);
      addHuman(r, client, cleanName(msg.name));
      while (r.players.size < MAX_PLAYERS) addBot(r);
      startRound(r);
      broadcastRoom(r);
      break;
    }
    case 'join': {
      const code = String(msg.code || '').trim().toUpperCase();
      const r = rooms.get(code);
      if (!r) return sendErr(client, 'Room not found. Check the code.');
      if (r.phase !== 'lobby') return sendErr(client, 'That game is in progress. Try again soon.');
      if (r.players.size >= MAX_PLAYERS) return sendErr(client, 'That room is full.');
      if (room) leaveRoom(client);
      addHuman(r, client, cleanName(msg.name));
      broadcastRoom(r);
      break;
    }
    case 'leave': {
      leaveRoom(client);
      send(client.ws, { op: 'left' });
      break;
    }
    case 'setLevel': {
      if (!isHost || room.phase === 'play') return;
      const i = Number(msg.level);
      if (!Number.isInteger(i) || !sim.LEVELS[i]) return;
      room.level = i;
      broadcastRoom(room);
      break;
    }
    case 'addBot': {
      if (!isHost || room.phase === 'play') return;
      if (addBot(room)) broadcastRoom(room);
      break;
    }
    case 'removeBot': {
      if (!isHost || room.phase === 'play') return;
      if (removeLastBot(room)) broadcastRoom(room);
      break;
    }
    case 'start': {
      if (!isHost) return;
      if (!startRound(room)) sendErr(client, 'Need at least 2 fighters. Add a bot or invite a friend.');
      break;
    }
    case 'toLobby': {
      if (!isHost || room.phase === 'play') return;
      room.phase = 'lobby';
      room.game = null;
      room.roundNo = 0;
      for (const p of room.players.values()) p.score = 0;
      broadcastRoom(room);
      break;
    }
    case 'input': {
      if (!room || room.phase !== 'play' || !room.game) return;
      const x = Number(msg.x), y = Number(msg.y);
      if (!isFinite(x) || !isFinite(y)) return;
      room.game.setInput(client.id, Math.max(-1, Math.min(1, x)), Math.max(-1, Math.min(1, y)));
      break;
    }
    case 'tech': {
      if (!room || room.phase !== 'play' || !room.game) return;
      room.game.useTech(client.id, msg.k === 1 ? 1 : 0);
      break;
    }
    default:
      break;
  }
}

// ---------------------------------------------------------------- socket setup

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  const client = { id: 'p' + nextId++, ws, room: null };
  clients.set(ws, client);
  send(ws, { op: 'welcome', id: client.id });

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.op !== 'string') return;
    try {
      handleMessage(client, msg);
    } catch (err) {
      console.error('message error:', err);
    }
  });
  ws.on('close', () => {
    leaveRoom(client);
    clients.delete(ws);
  });
  ws.on('error', () => {});
});

// ---------------------------------------------------------------- game loop

let lastLoop = performance.now();
setInterval(() => {
  const now = performance.now();
  const elapsed = Math.min(0.1, Math.max(0, (now - lastLoop) / 1000));
  lastLoop = now;

  for (const room of rooms.values()) {
    if (room.phase !== 'play' || !room.game) continue;
    const g = room.game;
    if (g.phase === 'over') {
      finishRound(room);
      continue;
    }
    room.acc += elapsed;
    let steps = 0;
    while (room.acc >= sim.SIM_DT && steps < 5 && g.phase !== 'over') {
      g.tick(sim.SIM_DT);
      room.acc -= sim.SIM_DT;
      steps++;
    }
    if (room.acc > sim.SIM_DT * 5) room.acc = 0;
    if (g.events.length) room.pending.push(...g.events.splice(0));

    if (g.phase === 'over') {
      finishRound(room);
      continue;
    }
    room.snapAcc += elapsed;
    if (room.snapAcc >= 1 / 30) {
      room.snapAcc = 0;
      broadcast(room, { op: 'snap', ...g.snapshot(), events: room.pending.splice(0) });
    }
  }
}, 16);

// ---------------------------------------------------------------- listen

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Sumo Clash is running on http://localhost:${PORT}`);
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) {
        console.log(`On your phone (same Wi-Fi): http://${n.address}:${PORT}`);
      }
    }
  }
});
