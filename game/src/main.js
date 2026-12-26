// Emberfall Vale — a complete open-world adventure in one canvas.
// Explore a procedural island, sail its coast, ride the roads between five
// landmarks, recover the five Ember Shards, and relight the Shrine of Embers.
// WASD/arrows move, Shift sprint, mouse aims, click/Space swings the sword,
// E talks / boards the boat, M opens the world map, P pauses.

import { TILE, MAP_W, MAP_H, T, buildWorld, tileAt, walkable } from './world.js';

const cv = document.getElementById('game');
const ctx = cv.getContext('2d');
const W = cv.width, H = cv.height;
const params = new URLSearchParams(location.search);
const seed = Number(params.get('seed') || 7);
const shot = params.get('shot');

const world = buildWorld(seed);
const lm = Object.fromEntries(world.landmarks.map(l => [l.id, l]));
const px = t => (t + 0.5) * TILE;

// ---------- state ----------
const player = {
  x: px(lm.village.x), y: px(lm.village.y + 3), vx: 0, vy: 0,
  dir: 1, walkPhase: 0, hp: 100, maxHp: 100, stamina: 100,
  shards: 0, inBoat: false, swing: 0, hurt: 0, dead: 0,
};
let mode = 'title'; // title | play | map | win | dead
let timeOfDay = 0.32; // 0..1, 0.25 = dawn, 0.5 = noon, 0.75 = dusk
let weather = 'clear', weatherT = 40;
let message = '', messageT = 0;
let questStage = 0; // 0 talk to elder, 1 collect shards, 2 return to shrine, 3 done
let startedAt = 0, elapsed = 0;
const keys = {};
const mouse = { x: W / 2, y: H / 2, down: false };
const particles = [];
const floaters = [];

const shards = world.landmarks.map((l, i) => ({
  id: l.id, x: px(l.x + (i % 2 ? 2 : -2)), y: px(l.y - 2), taken: false, bob: i * 1.3,
}));
const npcs = [
  { name: 'Elder Maren', x: px(lm.village.x), y: px(lm.village.y - 1), color: '#7b4fa6', line: 'The shrine went dark, child. Five Ember Shards sleep at our landmarks — bring them home.' },
  { name: 'Fisher Bram', x: px(lm.harbor.x + 1), y: px(lm.harbor.y), color: '#2e6f8e', line: 'Take my boat at the dock, mind the rocks. The shard glitters by the crates.' },
  { name: 'Keeper Sella', x: px(lm.lighthouse.x - 1), y: px(lm.lighthouse.y), color: '#b8860b', line: 'Storms took the light, not the shard. It waits at the tower foot.' },
  { name: 'Ser Aldric', x: px(lm.castle.x + 1), y: px(lm.castle.y + 1), color: '#8e2e2e', line: 'Castle Vane guards its shard still. Wolves guard the road — keep your sword up.' },
];
const boat = { x: px(lm.harbor.x - 3), y: px(lm.harbor.y + 2), angle: 0 };
const enemies = [];
function spawnEnemies() {
  const spots = [[lm.shrine, 3], [lm.castle, 3], [lm.lighthouse, 2], [lm.village, 2]];
  for (const [c, n] of spots) for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, r = (6 + Math.random() * 6) * TILE;
    enemies.push({ x: px(c.x) + Math.cos(a) * r, y: px(c.y) + Math.sin(a) * r, hp: 30, vx: 0, vy: 0, phase: Math.random() * 9, hit: 0, home: { x: px(c.x), y: px(c.y) } });
  }
}
spawnEnemies();

// ---------- audio (tiny WebAudio synth, no assets) ----------
let audio = null;
function beep(freq, dur = 0.12, type = 'sine', vol = 0.06) {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + dur);
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + dur);
  } catch (e) { /* silent */ }
}
const sfx = {
  swing: () => beep(320, 0.08, 'triangle', 0.03),
  hit: () => beep(140, 0.1, 'square', 0.05),
  shard: () => { beep(880, 0.15); setTimeout(() => beep(1320, 0.2), 90); },
  talk: () => beep(520, 0.07, 'sine', 0.04),
  win: () => [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => beep(f, 0.3), i * 140)),
};

// ---------- helpers ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function say(text, secs = 4) { message = text; messageT = secs; }
function burst(x, y, color, n = 14, speed = 90) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, s = speed * (0.3 + Math.random());
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 40, life: 0.7 + Math.random() * 0.5, color, r: 2 + Math.random() * 3 });
  }
}
function objective() {
  if (questStage === 0) return { x: npcs[0].x, y: npcs[0].y, label: 'Speak with Elder Maren' };
  if (questStage === 1) {
    const next = shards.filter(s => !s.taken).sort((a, b) => dist(player, a) - dist(player, b))[0];
    return next ? { x: next.x, y: next.y, label: `Recover Ember Shards (${player.shards}/5)` } : objective2();
  }
  return objective2();
}
function objective2() {
  return { x: px(lm.shrine.x), y: px(lm.shrine.y), label: 'Relight the Shrine of Embers' };
}

// ---------- update ----------
function tryMove(ent, dx, dy, inBoat) {
  if (walkable(world, ent.x + dx, ent.y, inBoat)) ent.x += dx;
  if (walkable(world, ent.x, ent.y + dy, inBoat)) ent.y += dy;
  ent.x = clamp(ent.x, TILE, MAP_W * TILE - TILE);
  ent.y = clamp(ent.y, TILE, MAP_H * TILE - TILE);
}

function update(dt) {
  timeOfDay = (timeOfDay + dt / 240) % 1;
  weatherT -= dt;
  if (weatherT <= 0) { weather = Math.random() < 0.3 ? 'rain' : 'clear'; weatherT = 35 + Math.random() * 40; }
  if (messageT > 0) messageT -= dt;
  for (const p of particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 160 * dt; p.life -= dt; }
  for (let i = particles.length - 1; i >= 0; i--) if (particles[i].life <= 0) particles.splice(i, 1);
  for (const f of floaters) { f.y -= 26 * dt; f.life -= dt; }
  for (let i = floaters.length - 1; i >= 0; i--) if (floaters[i].life <= 0) floaters.splice(i, 1);
  if (mode !== 'play') return;
  elapsed += dt;

  // movement
  let mx = (keys.d || keys.arrowright ? 1 : 0) - (keys.a || keys.arrowleft ? 1 : 0);
  let my = (keys.s || keys.arrowdown ? 1 : 0) - (keys.w || keys.arrowup ? 1 : 0);
  const len = Math.hypot(mx, my) || 1; mx /= len; my /= len;
  const sprint = (keys.shift) && player.stamina > 1 && (mx || my);
  player.stamina = clamp(player.stamina + (sprint ? -26 : 16) * dt, 0, 100);
  const speed = player.inBoat ? 235 : sprint ? 265 : 175;
  const tile = tileAt(world, Math.floor(player.x / TILE), Math.floor(player.y / TILE));
  const terrainSlow = !player.inBoat && tile === T.FOREST ? 0.78 : !player.inBoat && tile === T.SAND ? 0.88 : 1;
  tryMove(player, mx * speed * terrainSlow * dt, my * speed * terrainSlow * dt, player.inBoat);
  if (mx) player.dir = Math.sign(mx);
  if (mx || my) player.walkPhase += dt * (sprint ? 13 : 9);
  if (player.inBoat) { boat.x = player.x; boat.y = player.y; if (mx || my) boat.angle = Math.atan2(my, mx); }
  if (player.swing > 0) player.swing -= dt * 3.2;
  if (player.hurt > 0) player.hurt -= dt;
  player.hp = clamp(player.hp + dt * 0.7, 0, player.maxHp);

  // shards
  for (const s of shards) {
    if (!s.taken && dist(player, s) < 34 && !player.inBoat) {
      s.taken = true; player.shards++;
      burst(s.x, s.y, '#ffb347', 26, 130); sfx.shard();
      floaters.push({ x: s.x, y: s.y - 30, text: `Ember Shard ${player.shards}/5`, life: 2 });
      if (player.shards >= 5) { questStage = 2; say('All five shards burn bright. Return to the Shrine of Embers!', 6); }
      else say(`Ember Shard recovered (${player.shards}/5). Follow the golden route.`, 4);
    }
  }
  // shrine win
  if (questStage === 2 && dist(player, { x: px(lm.shrine.x), y: px(lm.shrine.y) }) < 60) {
    questStage = 3; mode = 'win'; sfx.win();
    burst(player.x, player.y - 20, '#ffd27d', 80, 200);
  }

  // enemies: wolves that prowl near landmarks
  for (const e of enemies) {
    if (e.hp <= 0) continue;
    e.phase += dt * 7;
    if (e.hit > 0) e.hit -= dt;
    const d = dist(player, e);
    let tx = e.home.x + Math.cos(e.phase * 0.23) * TILE * 4;
    let ty = e.home.y + Math.sin(e.phase * 0.19) * TILE * 4;
    if (d < TILE * 7 && !player.inBoat) { tx = player.x; ty = player.y; }
    const a = Math.atan2(ty - e.y, tx - e.x);
    const sp = d < TILE * 7 ? 118 : 42;
    tryMove(e, Math.cos(a) * sp * dt, Math.sin(a) * sp * dt, false);
    if (d < 30 && player.hurt <= 0 && !player.inBoat) {
      player.hp -= 9; player.hurt = 0.8; sfx.hit();
      burst(player.x, player.y, '#e74c3c', 8, 70);
      if (player.hp <= 0) { mode = 'dead'; player.dead = elapsed; }
    }
  }
}

function swingSword() {
  if (mode !== 'play' || player.inBoat || player.swing > 0.35) return;
  player.swing = 1; sfx.swing();
  const cam = camera();
  const aim = Math.atan2(mouse.y + cam.y - player.y, mouse.x + cam.x - player.x);
  for (const e of enemies) {
    if (e.hp <= 0) continue;
    const d = dist(player, e);
    const ea = Math.atan2(e.y - player.y, e.x - player.x);
    let diff = Math.abs(ea - aim); if (diff > Math.PI) diff = Math.PI * 2 - diff;
    if (d < 62 && diff < 1.15) {
      e.hp -= 15; e.hit = 0.25;
      e.x += Math.cos(ea) * 16; e.y += Math.sin(ea) * 16;
      burst(e.x, e.y, '#f39c12', 10, 90); sfx.hit();
      if (e.hp <= 0) { burst(e.x, e.y, '#95a5a6', 22, 120); floaters.push({ x: e.x, y: e.y - 24, text: 'Wolf driven off!', life: 1.6 }); }
    }
  }
}

function interact() {
  if (mode !== 'play') return;
  // boat boarding
  if (!player.inBoat && dist(player, boat) < 56) {
    player.inBoat = true; player.x = boat.x; player.y = boat.y;
    say('You board the boat. Sail the coast — press E near shore to land.', 4); sfx.talk(); return;
  }
  if (player.inBoat) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      const nx = player.x + dx * TILE * 1.4, ny = player.y + dy * TILE * 1.4;
      if (walkable(world, nx, ny, false)) {
        player.inBoat = false; boat.x = player.x; boat.y = player.y;
        player.x = nx; player.y = ny; say('You step ashore.', 2.5); return;
      }
    }
    say('No shore close enough to land.', 2.5); return;
  }
  for (const n of npcs) {
    if (dist(player, n) < 54) {
      say(`${n.name}: “${n.line}”`, 6); sfx.talk();
      if (n.name === 'Elder Maren' && questStage === 0) questStage = 1;
      return;
    }
  }
}

function camera() {
  return {
    x: clamp(player.x - W / 2, 0, MAP_W * TILE - W),
    y: clamp(player.y - H / 2, 0, MAP_H * TILE - H),
  };
}

// ---------- rendering ----------
const TILE_COLORS = {
  [T.DEEP]: '#14406e', [T.WATER]: '#1f6fb2', [T.SAND]: '#e8d29a', [T.GRASS]: '#58a34c',
  [T.MEADOW]: '#7fbf57', [T.FOREST]: '#3d7a3a', [T.ROCK]: '#8a8d94', [T.SNOW]: '#eef4f8',
  [T.ROAD]: '#c2a06b', [T.BRIDGE]: '#9a6b43', [T.PLAZA]: '#b8a888',
};
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const r = clamp(((n >> 16) & 255) * f, 0, 255), g = clamp(((n >> 8) & 255) * f, 0, 255), b = clamp((n & 255) * f, 0, 255);
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}
function daylight() {
  // 0 at midnight, 1 at noon; warm tint near dawn/dusk
  const s = Math.sin((timeOfDay - 0.25) * Math.PI * 2);
  return clamp(0.25 + s * 0.85, 0.18, 1);
}

function drawWorld(cam, t) {
  const x0 = Math.max(0, Math.floor(cam.x / TILE)), x1 = Math.min(MAP_W - 1, x0 + W / TILE + 2);
  const y0 = Math.max(0, Math.floor(cam.y / TILE)), y1 = Math.min(MAP_H - 1, y0 + H / TILE + 2);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const tile = world.tiles[y * MAP_W + x];
    const h = world.height[y * MAP_W + x];
    let c = TILE_COLORS[tile];
    const vary = 0.92 + ((x * 73856093 ^ y * 19349663) % 17) / 17 * 0.16;
    ctx.fillStyle = shade(c, vary * (0.82 + h * 0.35));
    ctx.fillRect(x * TILE - cam.x, y * TILE - cam.y, TILE + 1, TILE + 1);
    if (tile === T.WATER || tile === T.DEEP) {
      const w = Math.sin(t * 1.6 + x * 0.9 + y * 1.7) * 0.5 + 0.5;
      ctx.fillStyle = `rgba(255,255,255,${0.05 + w * 0.10})`;
      ctx.fillRect(x * TILE - cam.x + 4 + w * 10, y * TILE - cam.y + 12, 14, 2.5);
    }
    if (tile === T.BRIDGE) {
      ctx.fillStyle = 'rgba(60,35,15,.45)';
      ctx.fillRect(x * TILE - cam.x, y * TILE - cam.y + 6, TILE, 3);
      ctx.fillRect(x * TILE - cam.x, y * TILE - cam.y + 22, TILE, 3);
    }
    if (tile === T.ROAD || tile === T.PLAZA) {
      ctx.fillStyle = 'rgba(90,65,35,.25)';
      ctx.beginPath(); ctx.arc(x * TILE - cam.x + 9 + ((x * 31 + y * 17) % 14), y * TILE - cam.y + 9 + ((x * 13 + y * 29) % 14), 2.2, 0, 7); ctx.fill();
    }
  }
  // route to objective: golden dotted trail
  if (mode === 'play' || shot === 'play') {
    const o = objective();
    ctx.save();
    ctx.strokeStyle = 'rgba(255,190,60,.85)'; ctx.lineWidth = 3.5;
    ctx.setLineDash([2, 14]); ctx.lineCap = 'round'; ctx.lineDashOffset = -t * 46;
    ctx.beginPath(); ctx.moveTo(player.x - cam.x, player.y - cam.y);
    const mxp = (player.x + o.x) / 2, myp = (player.y + o.y) / 2 - Math.min(160, dist(player, o) * 0.18);
    ctx.quadraticCurveTo(mxp - cam.x, myp - cam.y, o.x - cam.x, o.y - cam.y);
    ctx.stroke(); ctx.restore();
    const pulse = 12 + Math.sin(t * 4) * 4;
    ctx.strokeStyle = 'rgba(255,190,60,.9)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(o.x - cam.x, o.y - cam.y, pulse, 0, 7); ctx.stroke();
  }
  // props sorted by y for depth
  const visible = world.props.filter(p => p.x >= x0 - 1 && p.x <= x1 + 1 && p.y >= y0 - 1 && p.y <= y1 + 1);
  const drawables = visible.map(p => ({ y: p.y * TILE, fn: () => drawProp(p, cam, t) }));
  for (const l of world.landmarks) drawables.push({ y: px(l.y) + 10, fn: () => drawLandmark(l, cam, t) });
  for (const n of npcs) drawables.push({ y: n.y, fn: () => drawPerson(n.x - cam.x, n.y - cam.y, n.color, 0, 1, t, n.name) });
  for (const e of enemies) if (e.hp > 0) drawables.push({ y: e.y, fn: () => drawWolf(e, cam) });
  drawables.push({ y: boat.y - 4, fn: () => drawBoat(cam, t) });
  if (!player.inBoat) drawables.push({ y: player.y, fn: () => drawPlayer(cam, t) });
  drawables.sort((a, b) => a.y - b.y).forEach(d => d.fn());
  // shards float above all
  for (const s of shards) if (!s.taken) drawShard(s, cam, t);
}

function drawProp(p, cam, t) {
  const x = px(p.x) - cam.x, y = px(p.y) - cam.y, s = p.s;
  ctx.fillStyle = 'rgba(0,0,0,.22)';
  ctx.beginPath(); ctx.ellipse(x, y + 12 * s, 15 * s, 5 * s, 0, 0, 7); ctx.fill();
  if (p.kind === 'pine' || p.kind === 'oak' || p.kind === 'palm') {
    ctx.fillStyle = '#6b4423'; ctx.fillRect(x - 3 * s, y - 4 * s, 6 * s, 16 * s);
    const sway = Math.sin(t * 1.3 + p.x * 1.7 + p.y) * 2;
    if (p.kind === 'pine') {
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = ['#1e5631', '#276b3d', '#2f7d47'][i];
        const wdt = (30 - i * 7) * s, top = y - (16 + i * 15) * s;
        ctx.beginPath(); ctx.moveTo(x - wdt / 2 + sway * i * 0.4, top + 18 * s);
        ctx.lineTo(x + sway * i * 0.4, top); ctx.lineTo(x + wdt / 2 + sway * i * 0.4, top + 18 * s);
        ctx.closePath(); ctx.fill();
      }
    } else if (p.kind === 'oak') {
      for (const [dx, dy, r, c] of [[-11, -20, 15, '#2e7d32'], [11, -20, 15, '#388e3c'], [0, -32, 18, '#43a047'], [0, -18, 13, '#66bb6a']]) {
        ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x + dx * s + sway, y + dy * s, r * s, 0, 7); ctx.fill();
      }
      ctx.fillStyle = 'rgba(255,120,80,.9)';
      for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.arc(x + Math.sin(i * 2.4 + p.x) * 13 * s, y - 22 * s + Math.cos(i * 3.1) * 9 * s, 2.4 * s, 0, 7); ctx.fill(); }
    } else {
      ctx.strokeStyle = '#2e8b57'; ctx.lineWidth = 4 * s; ctx.lineCap = 'round';
      for (let i = 0; i < 6; i++) {
        const a = -Math.PI / 2 + (i - 2.5) * 0.55;
        ctx.beginPath(); ctx.moveTo(x, y - 22 * s);
        ctx.quadraticCurveTo(x + Math.cos(a) * 20 * s, y - 22 * s + Math.sin(a) * 16 * s,
          x + Math.cos(a) * 30 * s, y - 22 * s + Math.sin(a) * 16 * s + 12 * s); ctx.stroke();
      }
    }
  } else if (p.kind === 'rock') {
    ctx.fillStyle = '#7d838c';
    ctx.beginPath(); ctx.moveTo(x - 15 * s, y + 10 * s); ctx.lineTo(x - 6 * s, y - 10 * s);
    ctx.lineTo(x + 7 * s, y - 14 * s); ctx.lineTo(x + 15 * s, y + 10 * s); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#a7adb6';
    ctx.beginPath(); ctx.moveTo(x - 6 * s, y - 10 * s); ctx.lineTo(x + 7 * s, y - 14 * s); ctx.lineTo(x + 4 * s, y + 2 * s); ctx.closePath(); ctx.fill();
  } else if (p.kind === 'flowers') {
    const cols = ['#ff6b9d', '#ffd93d', '#c084fc', '#ffffff'];
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = cols[(p.hue + i) % 4];
      ctx.beginPath(); ctx.arc(x + Math.sin(i * 2.7 + p.x * 3) * 11, y + Math.cos(i * 1.9 + p.y) * 8, 2.6, 0, 7); ctx.fill();
    }
  }
}

function drawHouse(x, y, w, h, wall, roof) {
  ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(x, y + 4, w * 0.62, 9, 0, 0, 7); ctx.fill();
  ctx.fillStyle = wall; ctx.fillRect(x - w / 2, y - h, w, h);
  ctx.fillStyle = 'rgba(0,0,0,.12)'; ctx.fillRect(x - w / 2, y - h, w, 5);
  ctx.fillStyle = roof;
  ctx.beginPath(); ctx.moveTo(x - w / 2 - 8, y - h); ctx.lineTo(x, y - h - w * 0.52); ctx.lineTo(x + w / 2 + 8, y - h); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#5d3a1a'; ctx.fillRect(x - 7, y - 24, 14, 24);
  const lit = daylight() < 0.75;
  ctx.fillStyle = lit ? '#ffd97a' : '#bfe3f2';
  ctx.fillRect(x - w / 2 + 8, y - h + 14, 12, 12); ctx.fillRect(x + w / 2 - 20, y - h + 14, 12, 12);
  ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 1.5;
  ctx.strokeRect(x - w / 2 + 8, y - h + 14, 12, 12); ctx.strokeRect(x + w / 2 - 20, y - h + 14, 12, 12);
}

function drawLandmark(l, cam, t) {
  const x = px(l.x) - cam.x, y = px(l.y) - cam.y;
  if (x < -260 || x > W + 260 || y < -320 || y > H + 200) return;
  if (l.id === 'village') {
    drawHouse(x - 92, y - 30, 74, 56, '#f3e2c2', '#b3543f');
    drawHouse(x + 96, y - 44, 66, 50, '#e8d8b8', '#8e5aa8');
    drawHouse(x - 70, y + 66, 62, 48, '#f7ecd4', '#3f7d8c');
    drawHouse(x + 88, y + 58, 70, 52, '#eed9ae', '#c0392b');
    // well + banner
    ctx.fillStyle = '#8a8d94'; ctx.beginPath(); ctx.ellipse(x, y + 26, 20, 9, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#5d3a1a'; ctx.fillRect(x - 2, y - 58, 4, 62);
    ctx.fillStyle = '#e67e22';
    ctx.beginPath(); ctx.moveTo(x + 2, y - 58); ctx.lineTo(x + 40 + Math.sin(t * 3) * 4, y - 48); ctx.lineTo(x + 2, y - 36); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#fff3d6'; ctx.font = 'bold 17px Georgia'; ctx.textAlign = 'center';
    ctx.fillText('🔥', x + 16, y - 42);
  } else if (l.id === 'harbor') {
    drawHouse(x + 70, y - 20, 64, 48, '#d9e6ec', '#2e6f8e');
    drawHouse(x + 30, y + 74, 56, 44, '#f3e2c2', '#b3543f');
    ctx.fillStyle = '#8a5a33';
    for (let i = 0; i < 7; i++) ctx.fillRect(x - 120 + i * 4, y - 40 + i * 16, 66, 9);
    for (const [dx, dy] of [[-40, 30], [-18, 44], [52, 26]]) {
      ctx.fillStyle = '#a9743f'; ctx.fillRect(x + dx, y + dy, 24, 24);
      ctx.strokeStyle = '#6b4423'; ctx.lineWidth = 2; ctx.strokeRect(x + dx, y + dy, 24, 24);
      ctx.beginPath(); ctx.moveTo(x + dx, y + dy); ctx.lineTo(x + dx + 24, y + dy + 24); ctx.stroke();
    }
    ctx.fillStyle = '#c0392b'; ctx.beginPath(); ctx.arc(x - 96, y + 66 + Math.sin(t * 2) * 3, 9, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillRect(x - 105, y + 62 + Math.sin(t * 2) * 3, 18, 6);
  } else if (l.id === 'lighthouse') {
    ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(x, y + 6, 40, 10, 0, 0, 7); ctx.fill();
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = i % 2 ? '#e74c3c' : '#f5f0e6';
      const wdt = 52 - i * 5;
      ctx.fillRect(x - wdt / 2, y - 34 - i * 34, wdt, 34);
    }
    ctx.fillStyle = '#2c3e50'; ctx.fillRect(x - 20, y - 224, 40, 26);
    const glow = daylight() < 0.8 ? 0.95 : 0.45;
    ctx.fillStyle = `rgba(255,220,120,${glow})`; ctx.beginPath(); ctx.arc(x, y - 211, 13, 0, 7); ctx.fill();
    ctx.fillStyle = '#2c3e50';
    ctx.beginPath(); ctx.moveTo(x - 27, y - 224); ctx.lineTo(x, y - 256); ctx.lineTo(x + 27, y - 224); ctx.closePath(); ctx.fill();
    if (daylight() < 0.85) {
      const a = t * 0.55;
      const grad = ctx.createRadialGradient(x, y - 211, 10, x, y - 211, 330);
      grad.addColorStop(0, 'rgba(255,225,140,.34)'); grad.addColorStop(1, 'rgba(255,225,140,0)');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.moveTo(x, y - 211);
      ctx.arc(x, y - 211, 330, a - 0.16, a + 0.16); ctx.closePath(); ctx.fill();
    }
    drawHouse(x + 84, y + 30, 54, 42, '#f3e2c2', '#b3543f');
  } else if (l.id === 'castle') {
    ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.beginPath(); ctx.ellipse(x, y + 10, 120, 16, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#9aa1ab'; ctx.fillRect(x - 92, y - 120, 184, 126);
    ctx.fillStyle = '#7d838c';
    for (let i = 0; i < 8; i++) ctx.fillRect(x - 92 + i * 24, y - 138, 15, 20);
    for (const dx of [-112, 112]) {
      ctx.fillStyle = '#8a919b'; ctx.fillRect(x + dx - 27, y - 196, 54, 202);
      ctx.fillStyle = '#5b4a8a';
      ctx.beginPath(); ctx.moveTo(x + dx - 36, y - 196); ctx.lineTo(x + dx, y - 258); ctx.lineTo(x + dx + 36, y - 196); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#e74c3c';
      ctx.beginPath(); ctx.moveTo(x + dx, y - 258); ctx.lineTo(x + dx + 30 + Math.sin(t * 3.4 + dx) * 4, y - 248); ctx.lineTo(x + dx, y - 238); ctx.closePath(); ctx.fill();
      ctx.fillStyle = daylight() < 0.75 ? '#ffd97a' : '#2c3e50';
      ctx.fillRect(x + dx - 6, y - 168, 12, 20);
    }
    ctx.fillStyle = '#4a3220';
    ctx.beginPath(); ctx.moveTo(x - 24, y + 6); ctx.lineTo(x - 24, y - 44);
    ctx.quadraticCurveTo(x, y - 66, x + 24, y - 44); ctx.lineTo(x + 24, y + 6); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#6e2450'; ctx.fillRect(x - 34, y - 118, 68, 40);
    ctx.fillStyle = '#ffd27d'; ctx.font = 'bold 24px Georgia'; ctx.textAlign = 'center';
    ctx.fillText('♜', x, y - 90);
  } else if (l.id === 'shrine') {
    const lit = questStage >= 3;
    ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(x, y + 14, 92, 15, 0, 0, 7); ctx.fill();
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.4;
      const sx = x + Math.cos(a) * 78, sy = y + Math.sin(a) * 34;
      ctx.fillStyle = i % 2 ? '#8a8d94' : '#767b84';
      ctx.fillRect(sx - 10, sy - 58 - (i % 3) * 10, 20, 62 + (i % 3) * 10);
      ctx.fillStyle = '#a7adb6'; ctx.fillRect(sx - 10, sy - 58 - (i % 3) * 10, 20, 7);
    }
    ctx.fillStyle = '#6e5a44'; ctx.beginPath(); ctx.ellipse(x, y + 4, 42, 15, 0, 0, 7); ctx.fill();
    const flame = lit ? 1 : 0.35 + player.shards * 0.13;
    for (let i = 0; i < 3; i++) {
      const fh = (34 + i * 16) * flame * (1 + Math.sin(t * 6 + i * 2) * 0.14);
      ctx.fillStyle = ['rgba(230,90,20,.85)', 'rgba(245,150,30,.9)', 'rgba(255,210,110,.95)'][i];
      ctx.beginPath();
      ctx.moveTo(x - 17 + i * 5, y + 2);
      ctx.quadraticCurveTo(x - 8 + i * 4, y - fh * 0.6, x + Math.sin(t * 5 + i) * 5, y - fh);
      ctx.quadraticCurveTo(x + 9 - i * 4, y - fh * 0.6, x + 17 - i * 5, y + 2);
      ctx.closePath(); ctx.fill();
    }
    const grad = ctx.createRadialGradient(x, y - 30, 8, x, y - 30, 190 * flame + 40);
    grad.addColorStop(0, `rgba(255,170,60,${0.30 * flame})`); grad.addColorStop(1, 'rgba(255,170,60,0)');
    ctx.fillStyle = grad; ctx.beginPath(); ctx.arc(x, y - 30, 190 * flame + 40, 0, 7); ctx.fill();
    if (Math.random() < 0.5) particles.push({ x: x + (Math.random() - 0.5) * 26, y: y - 20, vx: (Math.random() - 0.5) * 22, vy: -55 - Math.random() * 45, life: 1.1, color: '#ffb347', r: 2.4 });
  }
  // name plate
  ctx.font = 'bold 15px Georgia'; ctx.textAlign = 'center';
  const label = `${l.icon} ${l.name}`;
  const wdt = ctx.measureText(label).width + 20;
  ctx.fillStyle = 'rgba(20,16,8,.62)';
  ctx.beginPath(); ctx.roundRect(x - wdt / 2, y + 24, wdt, 24, 12); ctx.fill();
  ctx.fillStyle = '#ffe9bd'; ctx.fillText(label, x, y + 41);
}

function drawPerson(x, y, color, phase, dir, t, name) {
  const bob = Math.abs(Math.sin(phase)) * 3;
  ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(x, y + 14, 13, 4.5, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#3a2c20';
  ctx.fillRect(x - 8 + Math.sin(phase) * 5, y + 2, 6, 12);
  ctx.fillRect(x + 2 - Math.sin(phase) * 5, y + 2, 6, 12);
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.roundRect(x - 11, y - 20 - bob, 22, 26, 7); ctx.fill();
  ctx.fillStyle = shade(color, 0.75); ctx.fillRect(x - 11, y - 2 - bob, 22, 5);
  ctx.fillStyle = '#f2c79b'; ctx.beginPath(); ctx.arc(x, y - 30 - bob, 10, 0, 7); ctx.fill();
  ctx.fillStyle = '#4a3220'; ctx.beginPath(); ctx.arc(x, y - 34 - bob, 10.5, Math.PI, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#2c2118';
  ctx.beginPath(); ctx.arc(x + dir * 4, y - 29 - bob, 1.7, 0, 7); ctx.fill();
  if (name) {
    ctx.font = 'bold 12.5px Georgia'; ctx.textAlign = 'center';
    const wdt = ctx.measureText(name).width + 14;
    ctx.fillStyle = 'rgba(20,16,8,.55)';
    ctx.beginPath(); ctx.roundRect(x - wdt / 2, y - 62 - bob, wdt, 19, 9); ctx.fill();
    ctx.fillStyle = '#fff3d6'; ctx.fillText(name, x, y - 49 - bob);
  }
}

function drawPlayer(cam, t) {
  const x = player.x - cam.x, y = player.y - cam.y;
  if (player.hurt > 0.55) { ctx.save(); ctx.globalAlpha = 0.55; }
  drawPerson(x, y, '#c0392b', player.walkPhase, player.dir, t, null);
  // scarf + sword
  ctx.fillStyle = '#f39c12'; ctx.fillRect(x - 9, y - 23, 18, 6);
  const swingA = player.swing > 0 ? (1 - player.swing) * 2.4 - 1.2 : 0.5;
  const handX = x + player.dir * 13, handY = y - 12;
  const tipX = handX + Math.cos(swingA) * player.dir * 34, tipY = handY + Math.sin(swingA) * 34;
  if (player.swing > 0) {
    ctx.strokeStyle = 'rgba(200,230,255,.55)'; ctx.lineWidth = 9; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(handX, handY, 34, player.dir > 0 ? swingA - 0.9 : Math.PI - swingA - 0.9, player.dir > 0 ? swingA : Math.PI - swingA, player.dir < 0); ctx.stroke();
  }
  ctx.strokeStyle = '#dfe6ee'; ctx.lineWidth = 4.5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(handX, handY); ctx.lineTo(tipX, tipY); ctx.stroke();
  ctx.strokeStyle = '#8a5a33'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(handX - player.dir * 5, handY + 3); ctx.lineTo(handX, handY); ctx.stroke();
  if (player.hurt > 0.55) ctx.restore();
}

function drawWolf(e, cam) {
  const x = e.x - cam.x, y = e.y - cam.y;
  const dir = player.x >= e.x ? 1 : -1;
  ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(x, y + 12, 19, 5, 0, 0, 7); ctx.fill();
  ctx.fillStyle = e.hit > 0 ? '#e8e8e8' : '#5d6670';
  ctx.beginPath(); ctx.ellipse(x, y, 21, 11, 0, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.arc(x + dir * 20, y - 7, 9.5, 0, 7); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x + dir * 15, y - 15); ctx.lineTo(x + dir * 19, y - 24); ctx.lineTo(x + dir * 23, y - 14);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = e.hit > 0 ? '#e8e8e8' : '#4c545d'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x - dir * 20, y - 3);
  ctx.quadraticCurveTo(x - dir * 30, y - 12 + Math.sin(e.phase) * 3, x - dir * 33, y - 4); ctx.stroke();
  ctx.lineWidth = 4.5;
  for (const [dx, ph] of [[-13, 0], [-6, 3.1], [9, 3.1], [15, 0]]) {
    ctx.beginPath(); ctx.moveTo(x + dx, y + 7);
    ctx.lineTo(x + dx + Math.sin(e.phase + ph) * 6, y + 16); ctx.stroke();
  }
  ctx.fillStyle = '#ff4757'; ctx.beginPath(); ctx.arc(x + dir * 24, y - 9, 2.2, 0, 7); ctx.fill();
  if (e.hp < 30) {
    ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fillRect(x - 18, y - 32, 36, 5);
    ctx.fillStyle = '#e74c3c'; ctx.fillRect(x - 18, y - 32, 36 * clamp(e.hp / 30, 0, 1), 5);
  }
}

function drawBoat(cam, t) {
  const x = boat.x - cam.x, y = boat.y - cam.y + Math.sin(t * 1.8) * 2.5;
  ctx.save(); ctx.translate(x, y); ctx.rotate(player.inBoat ? boat.angle : -0.4);
  ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(0, 12, 34, 8, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#8a5a33';
  ctx.beginPath(); ctx.moveTo(-36, -11); ctx.lineTo(26, -13); ctx.lineTo(42, 0); ctx.lineTo(26, 13); ctx.lineTo(-36, 11);
  ctx.quadraticCurveTo(-44, 0, -36, -11); ctx.fill();
  ctx.fillStyle = '#a9743f'; ctx.fillRect(-32, -8, 58, 16);
  ctx.fillStyle = '#6b4423'; ctx.fillRect(-4, -34, 4, 36);
  ctx.fillStyle = '#f7ecd4';
  ctx.beginPath(); ctx.moveTo(0, -33); ctx.lineTo(0, -4); ctx.lineTo(26 + Math.sin(t * 2.2) * 3, -6); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#e67e22'; ctx.font = 'bold 15px Georgia'; ctx.textAlign = 'center';
  ctx.fillText('🔥', 9, -12);
  ctx.restore();
  if (player.inBoat) drawPerson(x, y - 8, '#c0392b', 0, player.dir, t, null);
  if (!player.inBoat && dist(player, boat) < 90 && mode === 'play') {
    ctx.font = 'bold 13px Georgia'; ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(20,16,8,.65)';
    ctx.beginPath(); ctx.roundRect(x - 62, y - 64, 124, 22, 11); ctx.fill();
    ctx.fillStyle = '#ffe9bd'; ctx.fillText('⛵ Press E to sail', x, y - 49);
  }
}

function drawShard(s, cam, t) {
  const x = s.x - cam.x, y = s.y - cam.y + Math.sin(t * 2.4 + s.bob) * 6;
  const grad = ctx.createRadialGradient(x, y, 4, x, y, 52);
  grad.addColorStop(0, 'rgba(255,180,70,.55)'); grad.addColorStop(1, 'rgba(255,180,70,0)');
  ctx.fillStyle = grad; ctx.beginPath(); ctx.arc(x, y, 52, 0, 7); ctx.fill();
  ctx.save(); ctx.translate(x, y); ctx.rotate(Math.sin(t * 1.8 + s.bob) * 0.25);
  ctx.fillStyle = '#ff8c1a';
  ctx.beginPath(); ctx.moveTo(0, -24); ctx.lineTo(13, 2); ctx.lineTo(0, 24); ctx.lineTo(-13, 2); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#ffc46b';
  ctx.beginPath(); ctx.moveTo(0, -24); ctx.lineTo(13, 2); ctx.lineTo(0, 6); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#fff3d6'; ctx.beginPath(); ctx.arc(0, -4, 4.5, 0, 7); ctx.fill();
  ctx.restore();
  if (Math.random() < 0.35) particles.push({ x: s.x + (Math.random() - 0.5) * 22, y: s.y + 8, vx: 0, vy: -34, life: 0.9, color: '#ffb347', r: 2 });
}

function panel(x, y, w, h, alpha = 0.66) {
  ctx.fillStyle = `rgba(18,14,8,${alpha})`;
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(255,210,130,.45)'; ctx.lineWidth = 1.6; ctx.stroke();
}
function bar(x, y, w, h, frac, color, label) {
  ctx.fillStyle = 'rgba(0,0,0,.55)';
  ctx.beginPath(); ctx.roundRect(x, y, w, h, h / 2); ctx.fill();
  ctx.fillStyle = color;
  if (frac > 0.01) { ctx.beginPath(); ctx.roundRect(x, y, w * clamp(frac, 0, 1), h, h / 2); ctx.fill(); }
  ctx.fillStyle = '#fff'; ctx.font = 'bold 11px Georgia'; ctx.textAlign = 'left';
  ctx.fillText(label, x + 8, y + h - 4);
}

function drawMinimap(x, y, size, full) {
  const sx = size / (MAP_W * TILE), sy = size * (MAP_H / MAP_W) / (MAP_H * TILE);
  const hgt = size * MAP_H / MAP_W;
  panel(x - 8, y - 8, size + 16, hgt + 16, full ? 0.88 : 0.72);
  for (let ty = 0; ty < MAP_H; ty += 2) for (let tx = 0; tx < MAP_W; tx += 2) {
    ctx.fillStyle = TILE_COLORS[world.tiles[ty * MAP_W + tx]];
    ctx.fillRect(x + tx * TILE * sx, y + ty * TILE * sy, TILE * 2 * sx + 0.6, TILE * 2 * sy + 0.6);
  }
  // route
  const o = objective();
  ctx.strokeStyle = 'rgba(255,190,60,.95)'; ctx.lineWidth = full ? 3.4 : 2.2;
  ctx.setLineDash([1, full ? 9 : 6]); ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x + player.x * sx, y + player.y * sy);
  ctx.lineTo(x + o.x * sx, y + o.y * sy); ctx.stroke(); ctx.setLineDash([]);
  for (const l of world.landmarks) {
    const lx = x + px(l.x) * sx, ly = y + px(l.y) * sy;
    ctx.font = `${full ? 21 : 14}px Georgia`; ctx.textAlign = 'center';
    ctx.fillText(l.icon, lx, ly + 5);
    if (full) {
      ctx.font = 'bold 14.5px Georgia';
      const wdt = ctx.measureText(l.name).width + 16;
      ctx.fillStyle = 'rgba(18,14,8,.7)';
      ctx.beginPath(); ctx.roundRect(lx - wdt / 2, ly + 10, wdt, 21, 10); ctx.fill();
      ctx.fillStyle = '#ffe9bd'; ctx.fillText(l.name, lx, ly + 25);
    }
  }
  for (const s of shards) if (!s.taken) {
    ctx.fillStyle = '#ff8c1a';
    ctx.save(); ctx.translate(x + s.x * sx, y + s.y * sy); ctx.rotate(Math.PI / 4);
    const r = full ? 6 : 4; ctx.fillRect(-r / 1.4, -r / 1.4, r * 1.4, r * 1.4); ctx.restore();
  }
  // player arrow
  ctx.save(); ctx.translate(x + player.x * sx, y + player.y * sy);
  ctx.fillStyle = '#fff'; ctx.strokeStyle = '#c0392b'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(0, 0, full ? 7 : 5.5, 0, 7); ctx.fill(); ctx.stroke();
  ctx.restore();
  ctx.font = 'bold 13px Georgia'; ctx.textAlign = 'left'; ctx.fillStyle = '#ffe9bd';
  ctx.fillText(full ? '🗺  EMBERFALL VALE — press M to close' : '🗺 Vale', x + 4, y + 18);
}

function drawHUD(t) {
  panel(16, 14, 300, 96);
  ctx.fillStyle = '#ffe9bd'; ctx.font = 'bold 19px Georgia'; ctx.textAlign = 'left';
  ctx.fillText('🔥 Emberfall Vale', 32, 42);
  bar(32, 52, 190, 15, player.hp / player.maxHp, '#e74c3c', `♥ ${Math.ceil(player.hp)}`);
  bar(32, 73, 190, 13, player.stamina / 100, '#2ecc71', '⚡ stamina');
  // shards
  for (let i = 0; i < 5; i++) {
    const x = 244 + i * 17, y = 60;
    ctx.save(); ctx.translate(x, y); ctx.rotate(Math.PI / 4);
    ctx.fillStyle = i < player.shards ? '#ff8c1a' : 'rgba(255,255,255,.22)';
    ctx.fillRect(-6, -6, 12, 12); ctx.restore();
  }
  ctx.fillStyle = '#ffe9bd'; ctx.font = 'bold 12px Georgia'; ctx.textAlign = 'center';
  ctx.fillText('shards', 278, 84);
  // quest tracker
  const o = objective();
  const meters = Math.round(dist(player, o) / TILE * 10);
  panel(16, 122, 352, 58);
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffd27d'; ctx.font = 'bold 13px Georgia';
  ctx.fillText('✦ QUEST — THE DARKENED SHRINE', 32, 144);
  ctx.fillStyle = '#fff3d6'; ctx.font = '16px Georgia';
  ctx.fillText(`${o.label}  ·  ${meters} m`, 32, 167);
  // compass + clock
  panel(W / 2 - 130, 14, 260, 44);
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const ang = Math.atan2(o.y - player.y, o.x - player.x);
  const dirIdx = ((Math.round((ang + Math.PI / 2) / (Math.PI / 4)) % 8) + 8) % 8;
  ctx.textAlign = 'center'; ctx.fillStyle = '#ffe9bd'; ctx.font = 'bold 17px Georgia';
  const phase = timeOfDay < 0.28 ? '🌅 dawn' : timeOfDay < 0.45 ? '☀ morning' : timeOfDay < 0.62 ? '☀ afternoon' : timeOfDay < 0.78 ? '🌇 dusk' : '🌙 night';
  ctx.fillText(`🧭 ${dirs[dirIdx]} to objective   ·   ${phase}${weather === 'rain' ? '   ·   🌧 rain' : ''}`, W / 2, 42);
  drawMinimap(W - 252, 40, 224, false);
  // controls hint
  panel(16, H - 52, 560, 38, 0.5);
  ctx.textAlign = 'left'; ctx.fillStyle = 'rgba(255,243,214,.92)'; ctx.font = '14.5px Georgia';
  ctx.fillText('WASD move · Shift sprint · Click sword · E talk / sail · M map', 32, H - 28);
  if (messageT > 0 && message) {
    ctx.font = '17px Georgia';
    const wdt = Math.min(W - 120, ctx.measureText(message).width + 44);
    panel(W / 2 - wdt / 2, H - 118, wdt, 46, 0.8);
    ctx.fillStyle = '#fff3d6'; ctx.textAlign = 'center';
    ctx.fillText(message, W / 2, H - 89, wdt - 30);
  }
}

function drawAtmosphere(t) {
  const dl = daylight();
  if (dl < 0.98) {
    ctx.fillStyle = `rgba(16,22,64,${(1 - dl) * 0.52})`;
    ctx.fillRect(0, 0, W, H);
    // warm pools of light around player and landmarks
    const cam = camera();
    const lights = [[player.x, player.y, 240], ...world.landmarks.map(l => [px(l.x), px(l.y), 300])];
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    for (const [lx, ly, r] of lights) {
      const g = ctx.createRadialGradient(lx - cam.x, ly - cam.y, 10, lx - cam.x, ly - cam.y, r);
      g.addColorStop(0, `rgba(255,176,84,${(1 - dl) * 0.30})`); g.addColorStop(1, 'rgba(255,176,84,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(lx - cam.x, ly - cam.y, r, 0, 7); ctx.fill();
    }
    ctx.restore();
    if (dl < 0.45) { // stars
      ctx.fillStyle = 'rgba(255,255,255,.8)';
      for (let i = 0; i < 70; i++) {
        const sx = (i * 197.3) % W, sy = (i * 113.7) % (H * 0.5);
        ctx.globalAlpha = 0.3 + 0.7 * Math.abs(Math.sin(t * 1.4 + i));
        ctx.fillRect(sx, sy, 2, 2);
      }
      ctx.globalAlpha = 1;
    }
  }
  // dawn/dusk warmth
  const warm = Math.max(0, 1 - Math.abs(timeOfDay - 0.72) * 7) + Math.max(0, 1 - Math.abs(timeOfDay - 0.27) * 7);
  if (warm > 0.03) { ctx.fillStyle = `rgba(255,140,60,${warm * 0.13})`; ctx.fillRect(0, 0, W, H); }
  if (weather === 'rain') {
    ctx.strokeStyle = 'rgba(180,210,255,.5)'; ctx.lineWidth = 1.6; ctx.beginPath();
    for (let i = 0; i < 130; i++) {
      const rx = (i * 89.7 + t * 420) % (W + 60) - 30;
      const ry = (i * 57.3 + t * 640) % (H + 40) - 20;
      ctx.moveTo(rx, ry); ctx.lineTo(rx - 5, ry + 17);
    }
    ctx.stroke();
    ctx.fillStyle = 'rgba(40,55,85,.16)'; ctx.fillRect(0, 0, W, H);
  }
  // vignette
  const vg = ctx.createRadialGradient(W / 2, H / 2, H * 0.42, W / 2, H / 2, H * 0.95);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.34)');
  ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
}

function bigTitle(text, y, size, color) {
  ctx.textAlign = 'center';
  ctx.font = `bold ${size}px Georgia`;
  ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillText(text, W / 2 + 3, y + 4);
  ctx.fillStyle = color; ctx.fillText(text, W / 2, y);
}

function drawTitle(t) {
  ctx.fillStyle = 'rgba(10,12,28,.38)'; ctx.fillRect(0, 0, W, H);
  bigTitle('🔥 EMBERFALL VALE 🔥', 168, 74, '#ffd27d');
  ctx.textAlign = 'center'; ctx.fillStyle = '#fff3d6'; ctx.font = 'italic 23px Georgia';
  ctx.fillText('An open-world adventure — five shards, one darkened shrine, a whole island to cross.', W / 2, 212);
  panel(W / 2 - 330, 248, 660, 196, 0.78);
  ctx.fillStyle = '#ffe9bd'; ctx.font = 'bold 19px Georgia';
  ctx.fillText('✦  YOUR QUEST  ✦', W / 2, 284);
  ctx.fillStyle = '#fff3d6'; ctx.font = '18.5px Georgia';
  const lines = [
    'Speak with Elder Maren in Ember Village.',
    'Recover the 5 Ember Shards from the island landmarks —',
    '🏠 village · ⚓ harbor · 🗼 lighthouse · 🏰 castle · 🔥 shrine',
    'Sail the coast, follow the golden route, mind the wolves,',
    'then relight the Shrine of Embers before night swallows the vale.',
  ];
  lines.forEach((l, i) => ctx.fillText(l, W / 2, 318 + i * 27));
  const pulse = 1 + Math.sin(t * 3.2) * 0.04;
  ctx.save(); ctx.translate(W / 2, 512); ctx.scale(pulse, pulse);
  ctx.fillStyle = '#e67e22';
  ctx.beginPath(); ctx.roundRect(-190, -34, 380, 68, 34); ctx.fill();
  ctx.strokeStyle = '#ffd27d'; ctx.lineWidth = 3; ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.font = 'bold 27px Georgia';
  ctx.fillText('▶  BEGIN THE QUEST', 0, 10);
  ctx.restore();
  ctx.fillStyle = 'rgba(255,243,214,.95)'; ctx.font = '16.5px Georgia';
  ctx.fillText('WASD / arrows move · Shift sprint · mouse aim, click sword · E talk & sail · M world map', W / 2, 592);
  ctx.fillText('Press Enter or click to start', W / 2, 622);
}

function drawEnd(t, won) {
  ctx.fillStyle = won ? 'rgba(30,18,4,.55)' : 'rgba(20,4,4,.62)';
  ctx.fillRect(0, 0, W, H);
  if (won) {
    for (let i = 0; i < 90; i++) {
      const fx = (i * 149.3) % W, fy = ((i * 83.7 + t * 60) % (H + 30)) - 15;
      ctx.fillStyle = ['#ffb347', '#ffd27d', '#ff8c1a', '#fff3d6'][i % 4];
      ctx.beginPath(); ctx.arc(fx + Math.sin(t * 2 + i) * 14, fy, 3.2, 0, 7); ctx.fill();
    }
    bigTitle('🔥 THE SHRINE BURNS BRIGHT 🔥', 230, 58, '#ffd27d');
    ctx.textAlign = 'center'; ctx.fillStyle = '#fff3d6'; ctx.font = 'italic 24px Georgia';
    ctx.fillText('Emberfall Vale is safe. The five shards sing in the fire once more.', W / 2, 282);
    panel(W / 2 - 250, 322, 500, 128, 0.8);
    ctx.fillStyle = '#ffe9bd'; ctx.font = 'bold 21px Georgia';
    const mins = Math.floor(elapsed / 60), secs = Math.floor(elapsed % 60);
    ctx.fillText(`Quest complete in ${mins}:${String(secs).padStart(2, '0')}`, W / 2, 366);
    ctx.font = '18px Georgia'; ctx.fillStyle = '#fff3d6';
    ctx.fillText('◆ ◆ ◆ ◆ ◆  all five Ember Shards restored', W / 2, 400);
    ctx.fillText('Press Enter to explore the vale again', W / 2, 430);
  } else {
    bigTitle('🌑 THE VALE GOES DARK', 260, 56, '#e8b4b4');
    ctx.textAlign = 'center'; ctx.fillStyle = '#fff3d6'; ctx.font = 'italic 23px Georgia';
    ctx.fillText('The wolves were too many this time. The shards still wait…', W / 2, 312);
    ctx.font = '19px Georgia';
    ctx.fillText(`You recovered ${player.shards} of 5 Ember Shards. Press Enter to try again.`, W / 2, 356);
  }
}

function render(t) {
  const cam = camera();
  drawWorld(cam, t);
  for (const p of particles) {
    ctx.globalAlpha = clamp(p.life, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x - cam.x, p.y - cam.y, p.r, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  for (const f of floaters) {
    ctx.font = 'bold 19px Georgia'; ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillText(f.text, f.x - cam.x + 2, f.y - cam.y + 2);
    ctx.fillStyle = '#ffd27d'; ctx.fillText(f.text, f.x - cam.x, f.y - cam.y);
  }
  drawAtmosphere(t);
  if (mode === 'play' || mode === 'map') drawHUD(t);
  if (mode === 'map') {
    ctx.fillStyle = 'rgba(8,10,24,.72)'; ctx.fillRect(0, 0, W, H);
    drawMinimap(W / 2 - 430, 66, 860, true);
    ctx.textAlign = 'center'; ctx.fillStyle = '#fff3d6'; ctx.font = 'italic 18px Georgia';
    ctx.fillText('Golden dashes mark your route. ◆ are Ember Shards still waiting.', W / 2, H - 34);
  }
  if (mode === 'title') drawTitle(t);
  if (mode === 'win') drawEnd(t, true);
  if (mode === 'dead') drawEnd(t, false);
}

// ---------- input ----------
function startGame() {
  if (mode === 'title') { mode = 'play'; startedAt = performance.now(); say('Speak with Elder Maren — follow the golden route.', 5); }
  else if (mode === 'win' || mode === 'dead') location.reload();
}
addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  keys[k] = true;
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  if (k === 'enter') startGame();
  if (k === 'e') interact();
  if (k === ' ') swingSword();
  if (k === 'm' && (mode === 'play' || mode === 'map')) mode = mode === 'map' ? 'play' : 'map';
});
addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
cv.addEventListener('mousemove', e => {
  const r = cv.getBoundingClientRect();
  mouse.x = (e.clientX - r.left) * W / r.width;
  mouse.y = (e.clientY - r.top) * H / r.height;
});
cv.addEventListener('mousedown', () => { mouse.down = true; if (mode === 'title') startGame(); else swingSword(); });
addEventListener('mouseup', () => { mouse.down = false; });

// ---------- screenshot staging (?shot=start|play|map|end) ----------
if (shot === 'start') {
  mode = 'title'; timeOfDay = 0.70; weather = 'clear';
  player.x = px(lm.village.x) - TILE * 6; player.y = px(lm.village.y) + TILE * 7;
} else if (shot === 'play') {
  mode = 'play'; questStage = 1; player.shards = 2; shards[0].taken = shards[1].taken = true;
  timeOfDay = 0.52; weather = 'clear';
  player.x = px(lm.village.x) + TILE * 9; player.y = px(lm.village.y) - TILE * 4;
  say('Ember Shard recovered (2/5). Follow the golden route.', 99);
} else if (shot === 'map') {
  mode = 'map'; questStage = 1; player.shards = 2; shards[0].taken = shards[1].taken = true;
  timeOfDay = 0.52;
  player.x = px(lm.village.x) + TILE * 9; player.y = px(lm.village.y) - TILE * 4;
} else if (shot === 'end') {
  mode = 'win'; questStage = 3; player.shards = 5; elapsed = 754; timeOfDay = 0.74;
  player.x = px(lm.shrine.x); player.y = px(lm.shrine.y) + TILE * 4;
}

// ---------- main loop ----------
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  update(dt);
  render(now / 1000);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
