// Emberfall Vale — world generation: a procedurally grown island with biomes,
// landmarks joined by roads, forests, and a shrine at its heart.
// Everything is deterministic from the seed so screenshots and play agree.

export const TILE = 32;
export const MAP_W = 160;
export const MAP_H = 120;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Value-noise heightfield with fBm octaves, shaped into an island by a radial falloff.
function makeHeightfield(rand) {
  const grids = [];
  for (const cells of [6, 12, 24, 48]) {
    const g = new Float32Array((cells + 1) * (cells + 1));
    for (let i = 0; i < g.length; i++) g[i] = rand();
    grids.push({ cells, g });
  }
  const sample = ({ cells, g }, x, y) => {
    const fx = x * cells, fy = y * cells;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const at = (i, j) => g[Math.min(cells, j) * (cells + 1) + Math.min(cells, i)];
    const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * sx;
    const bot = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * sx;
    return top + (bot - top) * sy;
  };
  const h = new Float32Array(MAP_W * MAP_H);
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const nx = x / MAP_W, ny = y / MAP_H;
      let v = 0, amp = 0.55;
      for (const grid of grids) { v += sample(grid, nx, ny) * amp; amp *= 0.55; }
      const dx = nx - 0.5, dy = (ny - 0.5) * 1.25;
      const d = Math.sqrt(dx * dx + dy * dy) * 2;
      v = v * 1.25 - Math.pow(Math.max(0, d - 0.35), 2) * 1.5 + 0.08;
      h[y * MAP_W + x] = v;
    }
  }
  return h;
}

export const T = { DEEP: 0, WATER: 1, SAND: 2, GRASS: 3, MEADOW: 4, FOREST: 5, ROCK: 6, SNOW: 7, ROAD: 8, BRIDGE: 9, PLAZA: 10 };

export function buildWorld(seed) {
  const rand = mulberry32(seed);
  const height = makeHeightfield(rand);
  const tiles = new Uint8Array(MAP_W * MAP_H);
  const moisture = new Float32Array(MAP_W * MAP_H);
  for (let i = 0; i < moisture.length; i++) moisture[i] = rand();
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const i = y * MAP_W + x, v = height[i];
      let t;
      if (v < 0.30) t = T.DEEP;
      else if (v < 0.40) t = T.WATER;
      else if (v < 0.445) t = T.SAND;
      else if (v < 0.62) t = moisture[i] > 0.62 ? T.MEADOW : T.GRASS;
      else if (v < 0.74) t = T.FOREST;
      else if (v < 0.86) t = T.ROCK;
      else t = T.SNOW;
      tiles[i] = t;
    }
  }

  const at = (x, y) => tiles[y * MAP_W + x];
  const landNear = (cx, cy, wantHigh) => {
    let best = null, bestScore = -1e9;
    for (let y = 6; y < MAP_H - 6; y++) for (let x = 6; x < MAP_W - 6; x++) {
      const t = at(x, y);
      if (t === T.DEEP || t === T.WATER || t === T.SNOW) continue;
      const dist = Math.hypot(x - cx, y - cy);
      const score = -dist * 2 + (wantHigh ? height[y * MAP_W + x] * 60 : -Math.abs(height[y * MAP_W + x] - 0.52) * 60);
      if (score > bestScore) { bestScore = score; best = { x, y }; }
    }
    return best;
  };

  // Landmarks spread across the island: home village, harbor, lighthouse, castle, shrine.
  const village = landNear(MAP_W * 0.30, MAP_H * 0.62, false);
  const harbor = landNear(MAP_W * 0.16, MAP_H * 0.34, false);
  const lighthouse = landNear(MAP_W * 0.82, MAP_H * 0.78, false);
  const castle = landNear(MAP_W * 0.74, MAP_H * 0.26, true);
  const shrine = landNear(MAP_W * 0.52, MAP_H * 0.48, true);
  const landmarks = [
    { id: 'village', name: 'Ember Village', icon: '🏠', ...village },
    { id: 'harbor', name: 'Gull Harbor', icon: '⚓', ...harbor },
    { id: 'lighthouse', name: 'Storm Lighthouse', icon: '🗼', ...lighthouse },
    { id: 'castle', name: 'Castle Vane', icon: '🏰', ...castle },
    { id: 'shrine', name: 'Shrine of Embers', icon: '🔥', ...shrine },
  ];

  // Roads: carve L-shaped paths with a gentle wobble between landmarks; bridges over water.
  const carveRoad = (a, b) => {
    let x = a.x, y = a.y;
    const stamp = (px, py) => {
      for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
        const i = (py + dy) * MAP_W + (px + dx);
        if (tiles[i] === T.DEEP || tiles[i] === T.WATER) tiles[i] = T.BRIDGE;
        else if (tiles[i] !== T.PLAZA) tiles[i] = T.ROAD;
      }
    };
    let guard = 0;
    while ((x !== b.x || y !== b.y) && guard++ < 900) {
      stamp(x, y);
      const dx = Math.sign(b.x - x), dy = Math.sign(b.y - y);
      if (Math.abs(b.x - x) > Math.abs(b.y - y)) x += dx; else y += dy;
      if (rand() < 0.16 && x > 2 && x < MAP_W - 3) x += rand() < 0.5 ? 1 : -1;
    }
    stamp(b.x, b.y);
  };
  const plaza = (c, r) => {
    for (let y = c.y - r; y <= c.y + r; y++) for (let x = c.x - r; x <= c.x + r; x++) {
      if (x < 1 || y < 1 || x >= MAP_W - 1 || y >= MAP_H - 1) continue;
      if (Math.hypot(x - c.x, y - c.y) <= r + 0.4) tiles[y * MAP_W + x] = T.PLAZA;
    }
  };
  for (const lm of landmarks) plaza(lm, lm.id === 'village' ? 4 : 3);
  carveRoad(village, harbor);
  carveRoad(village, shrine);
  carveRoad(shrine, castle);
  carveRoad(village, lighthouse);
  carveRoad(shrine, lighthouse);

  // Trees and rocks as decoration/collision props, denser in forest.
  const props = [];
  for (let y = 2; y < MAP_H - 2; y++) for (let x = 2; x < MAP_W - 2; x++) {
    const t = at(x, y), r = rand();
    if (t === T.FOREST && r < 0.55) props.push({ kind: 'pine', x, y, s: 0.8 + rand() * 0.7 });
    else if ((t === T.GRASS || t === T.MEADOW) && r < 0.045) props.push({ kind: 'oak', x, y, s: 0.8 + rand() * 0.6 });
    else if (t === T.ROCK && r < 0.22) props.push({ kind: 'rock', x, y, s: 0.7 + rand() * 0.8 });
    else if (t === T.MEADOW && r < 0.3) props.push({ kind: 'flowers', x, y, s: 1, hue: Math.floor(rand() * 4) });
    else if (t === T.SAND && r < 0.02) props.push({ kind: 'palm', x, y, s: 0.9 + rand() * 0.5 });
  }

  return { seed, tiles, height, landmarks, props, rand };
}

export function tileAt(world, tx, ty) {
  if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return T.DEEP;
  return world.tiles[ty * MAP_W + tx];
}

export function walkable(world, px, py, inBoat) {
  const t = tileAt(world, Math.floor(px / TILE), Math.floor(py / TILE));
  if (inBoat) return t === T.DEEP || t === T.WATER || t === T.BRIDGE;
  return t !== T.DEEP && t !== T.WATER && t !== T.ROCK && t !== T.SNOW;
}
