'use strict';

// Quick logic checks for sim.js. Run: node tools/test-sim.js

const assert = require('assert');
const sim = require('../sim');

function makeBots(n, level) {
  const players = [];
  for (let i = 0; i < n; i++) players.push({ id: 'b' + i, bot: true });
  return new sim.Game(players, level);
}

function runUntilOver(g, maxSeconds) {
  const maxSteps = Math.floor(maxSeconds / sim.SIM_DT);
  let steps = 0;
  while (g.phase !== 'over' && steps < maxSteps) {
    g.tick(sim.SIM_DT);
    steps++;
  }
  return steps * sim.SIM_DT;
}

// 1. Countdown then play
{
  const g = makeBots(2, 'dohyo');
  assert.strictEqual(g.phase, 'countdown', 'starts in countdown');
  for (let i = 0; i < Math.ceil((sim.COUNTDOWN + 0.1) / sim.SIM_DT); i++) g.tick(sim.SIM_DT);
  assert.strictEqual(g.phase, 'play', 'countdown ends and play starts');
  console.log('ok 1: countdown -> play');
}

// 2. 2-bot rounds end with one winner, on every level
for (const lvl of sim.LEVELS) {
  const g = makeBots(2, lvl.id);
  const t = runUntilOver(g, 60);
  assert.strictEqual(g.phase, 'over', `${lvl.id}: round ends`);
  assert.ok(g.winner, `${lvl.id}: has a winner`);
  assert.ok(t < 60, `${lvl.id}: ended in ${t.toFixed(1)}s`);
  console.log(`ok 2: ${lvl.id} 2-bot round ended in ${t.toFixed(1)}s, winner ${g.winner}`);
}

// 3. 4-bot round ends with one winner
{
  const g = makeBots(4, 'dohyo');
  const t = runUntilOver(g, 90);
  assert.strictEqual(g.phase, 'over');
  assert.ok(g.winner, '4-bot round has a winner');
  console.log(`ok 3: 4-bot round ended in ${t.toFixed(1)}s, winner ${g.winner}`);
}

// 4. Stomp pushes a nearby player away
{
  const g = makeBots(2, 'dohyo');
  for (let i = 0; i < Math.ceil((sim.COUNTDOWN + 0.1) / sim.SIM_DT); i++) g.tick(sim.SIM_DT);
  const a = g.players[0], b = g.players[1];
  // turn off bots so they stand still
  a.bot = false; b.bot = false;
  g.setInput(a.id, 0, 0); g.setInput(b.id, 0, 0);
  // place b right next to a
  a.x = 0; a.y = 0; b.x = 40; b.y = 0;
  a.vx = a.vy = b.vx = b.vy = 0; a.kx = a.ky = b.kx = b.ky = 0;
  const startD = Math.hypot(b.x - a.x, b.y - a.y);
  assert.ok(g.useTech(a.id, 1), 'stomp cast ok');
  for (let i = 0; i < 30; i++) g.tick(sim.SIM_DT);
  const endD = Math.hypot(b.x - a.x, b.y - a.y);
  assert.ok(endD > startD + 15, `stomp pushed b away: ${startD} -> ${endD}`);
  assert.ok(g.events.some((e) => e.t === 'stomp'), 'stomp event sent');
  console.log(`ok 4: stomp pushed target from ${startD} to ${endD.toFixed(1)}, events: ${g.events.map((e) => e.t).join(',')}`);
}

// 5. Dash hit gives a big push and ends the dash
{
  const g = makeBots(2, 'dohyo');
  for (let i = 0; i < Math.ceil((sim.COUNTDOWN + 0.1) / sim.SIM_DT); i++) g.tick(sim.SIM_DT);
  const a = g.players[0], b = g.players[1];
  a.bot = false; b.bot = false;
  a.x = -70; a.y = 0; b.x = 0; b.y = 0;
  a.kx = a.ky = b.kx = b.ky = 0;
  a.vx = a.vy = b.vx = b.vy = 0;
  g.setInput(a.id, 1, 0);
  assert.ok(g.useTech(a.id, 0), 'dash cast ok');
  let hit = false;
  for (let i = 0; i < 60; i++) {
    g.tick(sim.SIM_DT);
    if (g.events.some((e) => e.t === 'hit')) { hit = true; break; }
  }
  assert.ok(hit, 'dash made a hit');
  for (let i = 0; i < 30; i++) g.tick(sim.SIM_DT);
  assert.ok(b.x > 60, `target was pushed right: b.x=${b.x.toFixed(1)}`);
  console.log(`ok 5: dash hit pushed target to x=${b.x.toFixed(1)}`);
}

// 6. Cooldowns work
{
  const g = makeBots(2, 'dohyo');
  for (let i = 0; i < Math.ceil((sim.COUNTDOWN + 0.1) / sim.SIM_DT); i++) g.tick(sim.SIM_DT);
  const a = g.players[0];
  assert.ok(g.useTech(a.id, 1), 'first stomp ok');
  assert.ok(!g.useTech(a.id, 1), 'second stomp blocked by cooldown');
  for (let i = 0; i < 10; i++) g.tick(sim.SIM_DT);
  assert.ok(!g.useTech(a.id, 1), 'still blocked');
  const snap = g.snapshot();
  assert.ok(snap.players[0].cd[1] > 5, 'cooldown visible in snapshot');
  console.log('ok 6: cooldowns block reuse');
}

// 7. Shrinking ring gets smaller, others stay fixed
{
  const g = makeBots(2, 'shrink');
  for (let i = 0; i < Math.ceil((sim.COUNTDOWN + 0.1 + 4) / sim.SIM_DT); i++) g.tick(sim.SIM_DT);
  assert.ok(g.ring < 200 - 30, `ring shrank to ${g.ring}`);
  const g2 = makeBots(2, 'dohyo');
  for (let i = 0; i < Math.ceil((sim.COUNTDOWN + 0.1 + 4) / sim.SIM_DT); i++) g2.tick(sim.SIM_DT);
  assert.strictEqual(g2.ring, 200, 'dohyo ring does not shrink');
  console.log(`ok 7: shrink ring at ${g.ring.toFixed(1)} after 4s`);
}

// 8. Ice ring slides more than dohyo for the same push
{
  function slideDist(level) {
    const g = makeBots(2, level);
    for (let i = 0; i < Math.ceil((sim.COUNTDOWN + 0.1) / sim.SIM_DT); i++) g.tick(sim.SIM_DT);
    const a = g.players[0], b = g.players[1];
    a.bot = false; b.bot = false;
    a.x = -50; a.y = 0; b.x = 0; b.y = 0;
    a.vx = a.vy = b.vx = b.vy = 0; a.kx = a.ky = b.kx = b.ky = 0;
    g.setInput(a.id, 0, 0); g.setInput(b.id, 0, 0);
    b.kx = 300; // same knockback
    for (let i = 0; i < 90; i++) g.tick(sim.SIM_DT);
    return b.x;
  }
  const clay = slideDist('dohyo');
  const ice = slideDist('ice');
  assert.ok(ice > clay * 2, `ice slides more: ice=${ice.toFixed(1)} clay=${clay.toFixed(1)}`);
  console.log(`ok 8: slide dist clay=${clay.toFixed(1)} ice=${ice.toFixed(1)}`);
}

// 9. Foot/center out of ring means knockout
{
  const g = makeBots(2, 'tiny');
  for (let i = 0; i < Math.ceil((sim.COUNTDOWN + 0.1) / sim.SIM_DT); i++) g.tick(sim.SIM_DT);
  const a = g.players[0], b = g.players[1];
  a.bot = false; b.bot = false;
  a.x = 0; a.y = 0; b.x = 0; b.y = 0;
  a.kx = -9000; // shove a out of the ring
  a.x = -(g.ring + 10); // put a past the line
  g.tick(sim.SIM_DT);
  assert.strictEqual(a.alive, false, 'a is out');
  assert.strictEqual(g.phase, 'over', 'round is over');
  assert.strictEqual(g.winner, b.id, 'b wins');
  console.log('ok 9: ring-out gives the win to the last fighter inside');
}

console.log('\nAll sim checks passed.');
