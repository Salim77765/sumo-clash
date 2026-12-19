'use strict';

// Shared game logic for Sumo Clash. Runs on the server and is tested directly.

const SIM_DT = 1 / 60;
const PLAYER_RADIUS = 15;
const BASE_SPEED = 132;
const DASH_SPEED = 440;
const DASH_TIME = 0.26;
const DASH_CD = 2.2;
const DASH_HIT = 380;
const STOMP_CD = 6;
const STOMP_RADIUS = 110;
const STOMP_PUSH_MIN = 160;
const STOMP_PUSH_MAX = 420;
const PUSH_XFER = 0.85;
const WIN_POINTS = 3;
const COUNTDOWN = 2.8;
const MAX_KB = 760;
const OUT_GRACE = 2;
const SUDDEN_DEATH = 45;

const LEVELS = [
  { id: 'dohyo', name: 'Classic Dohyo', desc: 'The clay ring. A fair fight.', ring: 200, grip: 1, slide: 1, shrink: 9, shrinkDelay: 16, minRing: 138 },
  { id: 'ice', name: 'Ice Ring', desc: 'Slippery floor. Hard to stop.', ring: 200, grip: 0.16, slide: 0.24, shrink: 6, shrinkDelay: 16, minRing: 138 },
  { id: 'tiny', name: 'Tiny Ring', desc: 'A small ring. Fast knockouts.', ring: 150, grip: 1, slide: 1, shrink: 8, shrinkDelay: 12, minRing: 100 },
  { id: 'shrink', name: 'Shrinking Ring', desc: 'The ring closes in fast from the start.', ring: 200, grip: 1, slide: 1, shrink: 24, shrinkDelay: 2, minRing: 118 },
];

class Game {
  constructor(players, levelId) {
    this.level = LEVELS.find((l) => l.id === levelId) || LEVELS[0];
    this.ring = this.level.ring;
    this.countdown = COUNTDOWN;
    this.phase = 'countdown';
    this.time = 0;
    this.winner = null;
    this.events = [];
    const n = Math.max(1, players.length);
    this.players = players.map((p, i) => {
      const ang = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      const r = this.level.ring * 0.52;
      const x = Math.cos(ang) * r;
      const y = Math.sin(ang) * r;
      return {
        id: p.id,
        bot: !!p.bot,
        x, y,
        vx: 0, vy: 0, kx: 0, ky: 0,
        ix: 0, iy: 0,
        fx: -Math.cos(ang), fy: -Math.sin(ang),
        dashT: 0, dashDx: 0, dashDy: 0, dashHit: false,
        cds: [0, 0],
        alive: true,
        hitT: 0,
      };
    });
    this.byId = new Map(this.players.map((p) => [p.id, p]));
  }

  setInput(id, x, y) {
    const p = this.byId.get(id);
    if (!p || !p.alive) return;
    let m = Math.hypot(x, y);
    if (!isFinite(m)) return;
    if (m > 1) { x /= m; y /= m; m = 1; }
    p.ix = x;
    p.iy = y;
    if (m > 0.2) {
      p.fx = x / m;
      p.fy = y / m;
    }
  }

  useTech(id, k) {
    const p = this.byId.get(id);
    if (!p || !p.alive || this.phase !== 'play' || (k !== 0 && k !== 1)) return false;
    if (p.cds[k] > 0) return false;
    if (k === 0) {
      // DASH: a fast palm thrust in the move or facing direction.
      let dx = p.ix, dy = p.iy;
      let m = Math.hypot(dx, dy);
      if (m < 0.25) { dx = p.fx; dy = p.fy; m = Math.hypot(dx, dy); }
      if (m < 0.1) {
        // No direction at all: dash toward the center of the ring.
        const dc = Math.hypot(p.x, p.y);
        dx = dc > 0.01 ? -p.x / dc : 1;
        dy = dc > 0.01 ? -p.y / dc : 0;
        m = 1;
      }
      dx /= m; dy /= m;
      p.dashT = DASH_TIME;
      p.dashDx = dx; p.dashDy = dy;
      p.dashHit = false;
      p.cds[0] = DASH_CD;
      p.vx = dx * DASH_SPEED * 0.6;
      p.vy = dy * DASH_SPEED * 0.6;
      this.events.push({ t: 'dash', id: p.id, x: p.x, y: p.y, dx, dy });
    } else {
      // STOMP: a shockwave that pushes nearby fighters away.
      p.cds[1] = STOMP_CD;
      this.events.push({ t: 'stomp', id: p.id, x: p.x, y: p.y, r: STOMP_RADIUS });
      for (const o of this.players) {
        if (o === p || !o.alive) continue;
        let dx = o.x - p.x, dy = o.y - p.y;
        let d = Math.hypot(dx, dy);
        if (d > STOMP_RADIUS + PLAYER_RADIUS) continue;
        if (d < 0.001) { dx = 1; dy = 0; d = 1; }
        const f = 1 - Math.min(1, d / (STOMP_RADIUS + PLAYER_RADIUS));
        const push = STOMP_PUSH_MIN + (STOMP_PUSH_MAX - STOMP_PUSH_MIN) * f;
        o.kx += (dx / d) * push;
        o.ky += (dy / d) * push;
        o.hitT = Math.max(o.hitT, 0.3);
      }
    }
    return true;
  }

  removePlayer(id) {
    const p = this.byId.get(id);
    if (!p || !p.alive) return;
    p.alive = false;
    p.vx = p.vy = p.kx = p.ky = 0;
    this.events.push({ t: 'ko', id, x: p.x, y: p.y, dx: 0, dy: 0, left: 1 });
    this.checkEnd();
  }

  tick(dt) {
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      if (this.countdown <= 0) {
        this.countdown = 0;
        this.phase = 'play';
        this.events.push({ t: 'go' });
      }
      return;
    }
    if (this.phase !== 'play') return;

    this.time += dt;
    const L = this.level;
    if (L.shrink > 0) {
      this.ring = Math.max(L.minRing, L.ring - L.shrink * Math.max(0, this.time - L.shrinkDelay));
    }
    const mK = 12 * L.grip;
    const kbDecay = Math.exp(-4.3 * L.slide * dt);

    for (const p of this.players) {
      if (!p.alive) continue;
      if (p.bot) botThink(this, p);
      if (p.cds[0] > 0) p.cds[0] = Math.max(0, p.cds[0] - dt);
      if (p.cds[1] > 0) p.cds[1] = Math.max(0, p.cds[1] - dt);
      if (p.hitT > 0) p.hitT = Math.max(0, p.hitT - dt);

      let desiredX, desiredY, k;
      if (p.dashT > 0) {
        p.dashT -= dt;
        desiredX = p.dashDx * DASH_SPEED;
        desiredY = p.dashDy * DASH_SPEED;
        k = 22;
      } else {
        desiredX = p.ix * BASE_SPEED;
        desiredY = p.iy * BASE_SPEED;
        k = mK;
      }
      const a = 1 - Math.exp(-k * dt);
      p.vx += (desiredX - p.vx) * a;
      p.vy += (desiredY - p.vy) * a;
      p.kx *= kbDecay;
      p.ky *= kbDecay;
      const kb = Math.hypot(p.kx, p.ky);
      if (kb > MAX_KB) { p.kx *= MAX_KB / kb; p.ky *= MAX_KB / kb; }
      p.x += (p.vx + p.kx) * dt;
      p.y += (p.vy + p.ky) * dt;
    }

    this.collide();
    this.checkOut();
    this.checkEnd();
    // Sudden death: if the round drags on (e.g. everyone is stuck inside the
    // minimum ring), the survivor closest to the center wins by judge's decision.
    if (this.phase === 'play' && this.time > SUDDEN_DEATH) {
      let best = null, bd = Infinity;
      for (const p of this.players) {
        if (!p.alive) continue;
        const d = p.x * p.x + p.y * p.y;
        if (d < bd) { bd = d; best = p; }
      }
      this.winner = best ? best.id : null;
      this.phase = 'over';
      this.events.push({ t: 'roundEnd', winner: this.winner });
    }
  }

  collide() {
    const ps = this.players;
    const minD = PLAYER_RADIUS * 2;
    for (let i = 0; i < ps.length; i++) {
      const a = ps[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < ps.length; j++) {
        const b = ps[j];
        if (!b.alive) continue;
        let dx = b.x - a.x, dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        if (d >= minD) continue;
        let nx, ny;
        if (d < 0.0001) { nx = 1; ny = 0; d = 0.0001; } else { nx = dx / d; ny = dy / d; }
        const overlap = minD - d;
        a.x -= nx * overlap * 0.5; a.y -= ny * overlap * 0.5;
        b.x += nx * overlap * 0.5; b.y += ny * overlap * 0.5;

        const avx = a.vx + a.kx, avy = a.vy + a.ky;
        const bvx = b.vx + b.kx, bvy = b.vy + b.ky;
        const closing = (avx - bvx) * nx + (avy - bvy) * ny;

        if (a.dashT > 0 && !a.dashHit) {
          a.dashHit = true;
          a.dashT = 0;
          b.kx += nx * DASH_HIT; b.ky += ny * DASH_HIT;
          b.hitT = 0.32;
          a.kx -= nx * 60; a.ky -= ny * 60;
          this.events.push({ t: 'hit', id: b.id, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, p: 1 });
        }
        if (b.dashT > 0 && !b.dashHit) {
          b.dashHit = true;
          b.dashT = 0;
          a.kx -= nx * DASH_HIT; a.ky -= ny * DASH_HIT;
          a.hitT = 0.32;
          b.kx += nx * 60; b.ky += ny * 60;
          this.events.push({ t: 'hit', id: a.id, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, p: 1 });
        }
        if (closing > 0) {
          const imp = closing * PUSH_XFER;
          a.kx -= nx * imp * 0.5; a.ky -= ny * imp * 0.5;
          b.kx += nx * imp * 1.0; b.ky += ny * imp * 1.0;
          if (closing > 70) {
            this.events.push({ t: 'bump', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, p: Math.min(1, closing / 240) });
          }
        }
      }
    }
  }

  checkOut() {
    for (const p of this.players) {
      if (!p.alive) continue;
      const d = Math.hypot(p.x, p.y);
      if (d > this.ring + OUT_GRACE) {
        p.alive = false;
        const nx = d > 0.001 ? p.x / d : 1;
        const ny = d > 0.001 ? p.y / d : 0;
        this.events.push({ t: 'ko', id: p.id, x: p.x, y: p.y, dx: nx, dy: ny });
      }
    }
  }

  checkEnd() {
    if (this.phase !== 'play') return;
    const alive = this.players.filter((p) => p.alive);
    if (alive.length <= 1) {
      this.winner = alive.length === 1 ? alive[0].id : null;
      this.phase = 'over';
      this.events.push({ t: 'roundEnd', winner: this.winner });
    }
  }

  snapshot() {
    return {
      ring: Math.round(this.ring * 10) / 10,
      time: Math.round(this.time * 100) / 100,
      countdown: Math.round(this.countdown * 100) / 100,
      phase: this.phase,
      winner: this.winner,
      players: this.players.map((p) => ({
        id: p.id,
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        vx: Math.round((p.vx + p.kx) * 10) / 10,
        vy: Math.round((p.vy + p.ky) * 10) / 10,
        alive: p.alive,
        dash: p.dashT > 0 ? 1 : 0,
        hit: Math.round(p.hitT * 100) / 100,
        cd: [Math.round(p.cds[0] * 100) / 100, Math.round(p.cds[1] * 100) / 100],
      })),
    };
  }
}

function botThink(g, p) {
  let target = null;
  let bd = Infinity;
  for (const o of g.players) {
    if (o === p || !o.alive) continue;
    const d = Math.hypot(o.x - p.x, o.y - p.y);
    if (d < bd) { bd = d; target = o; }
  }
  if (!target) { g.setInput(p.id, 0, 0); return; }

  const dx = target.x - p.x, dy = target.y - p.y;
  const d = Math.hypot(dx, dy) || 1;
  let mx = dx / d, my = dy / d;

  // Stay away from the edge: pull toward the center when close to it.
  const dc = Math.hypot(p.x, p.y);
  const danger = dc / g.ring;
  if (danger > 0.62) {
    const w = Math.min(1, (danger - 0.62) / 0.26);
    const cx = dc > 0.001 ? -p.x / dc : 1;
    const cy = dc > 0.001 ? -p.y / dc : 0;
    mx = mx * (1 - w) + cx * w * 1.8;
    my = my * (1 - w) + cy * w * 1.8;
    const m = Math.hypot(mx, my) || 1;
    if (m > 1) { mx /= m; my /= m; }
  }
  g.setInput(p.id, mx, my);

  if (p.cds[0] <= 0 && bd < 110 && danger < 0.85 && Math.random() < 0.05) {
    g.setInput(p.id, dx / d, dy / d);
    g.useTech(p.id, 0);
  } else if (p.cds[1] <= 0 && bd < 90 && Math.random() < 0.05) {
    g.useTech(p.id, 1);
  }
}

module.exports = {
  Game, LEVELS, botThink,
  SIM_DT, PLAYER_RADIUS, BASE_SPEED, DASH_CD, DASH_TIME, STOMP_CD, STOMP_RADIUS,
  WIN_POINTS, COUNTDOWN,
};
