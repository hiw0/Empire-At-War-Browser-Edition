import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { openGame } from './megfs.mjs';
let gameDir = fileURLToPath(new URL('../../Star Wars Empire at War', import.meta.url));
for (let up = new URL('../../../', import.meta.url); !existsSync(gameDir) && up.pathname.split('/').length > 3; up = new URL('../', up))
  gameDir = fileURLToPath(new URL('Star Wars Empire at War', up));
const archive = openGame(gameDir);
globalThis.fetch = async input => {
  const path = String(input);
  if (path.startsWith('api/find?q=')) {
    const re = new RegExp(decodeURIComponent(path.slice(11)), 'i');
    return new Response(JSON.stringify([...archive.index.keys()].filter(n => re.test(n))));
  }
  const key = archive.resolve(decodeURIComponent(path.replace(/^asset\//, '').split('?')[0])),
    bytes = key && archive.read(key);
  return new Response(bytes ? new Uint8Array(bytes) : null, { status: bytes ? 200 : 404 });
};
globalThis.window ??= globalThis;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const { db, loadGameData } = await import('../public/js/gamedata.js');
await loadGameData();
const THREE = await import('three');
const { LandWorld } = await import('../public/js/game/land.js');
const { Shooter } = await import('../public/js/game/shooter.js');
const { heightAt } = await import('../public/js/game/terrain.js');
const { ACTIONS } = await import('../public/js/game/keybinds.js');
const A = await import('../public/js/game/shooteraim.js');

const trooper = db.type('Stormtrooper') || db.type('Imperial_Stormtrooper'),
  rebel = db.type('Rebel_Trooper') || trooper,
  tank = db.type('T2B_Tank');
assert(trooper && rebel && tank);

// A flat 800 x 800 map; padTop (a 10-unit grid of raised tops, as landing pads make) gives ledges and cliffs.
const N = 41,
  PC = 10,
  PW = 81;
const terrain = { size: N, heights: new Float32Array(N * N), padTop: null };
const pads = (fn = null) => {
  if (!fn) return (terrain.padTop = null);
  const a = new Float32Array(PW * PW).fill(-Infinity);
  for (let j = 0; j < PW; j++) for (let i = 0; i < PW; i++) a[j * PW + i] = fn((i + 0.5) * PC, (j + 0.5) * PC) ?? -Infinity;
  terrain.padTop = { cell: PC, w: PW, a };
};
const world = Object.assign(Object.create(LandWorld.prototype), {
  time: 0,
  wild: 3,
  n: N,
  shots: [],
  units: [],
  team: [0, 1, 2, 3],
  factions: [],
  points: [],
  terrain
});
Object.assign(world, {
  foesNear: () => world.units,
  setAnim: () => {},
  moveRate: () => {},
  show: () => {}
});
const unit = (type, x, y, side, extra = {}) => {
  const u = {
    type,
    x,
    y,
    z: 0,
    aimZ: 6,
    side,
    heading: 0,
    foot: true,
    kind: 'INFANTRY',
    dead: false,
    health: 48,
    maxHealth: 48,
    shield: 0,
    hitRadius: 2,
    path: [],
    speed: 30,
    need: 1,
    holder: { position: { set() {} }, rotation: {} },
    ...extra
  };
  u.squad = { members: [u], native: false };
  u.weapon = { proj: db.type(type.list('Projectile_Types')[0]), damage: 2, cooldown: 0, reach: 200 };
  world.units.push(u);
  return u;
};
const me = unit(trooper, 100, 100, 0);
const sh = Object.assign(Object.create(Shooter.prototype), {
  world,
  game: {},
  body: me,
  me: 0,
  role: 'trooper',
  state: 'alive',
  heights: new Map([
    [trooper, 10],
    [rebel, 10]
  ]),
  los: new Map(),
  blockersAt: 0,
  rideQ: null,
  gunQ: null,
  post: null,
  third: true,
  melee: false,
  swing: null,
  zoom: false,
  pitch: 0,
  yaw: 0,
  eye: 9,
  dip: 0,
  bloom: 0,
  spread: 0,
  lockK: 0,
  lockT: null,
  dodgeAt: -9,
  twist: {},
  eyeAt: new THREE.Vector3(),
  aim: { x: 0, y: 0, z: 0, aimZ: 0, hitRadius: 0, kind: 'INFANTRY', dead: true, side: -1, mvx: 0, mvy: 0, mvz: 0, path: [], spot: true },
  spot: { x: 0, y: 0, z: 0, aimZ: 0, spot: true },
  nadeSpot: {
    x: 0,
    y: 0,
    z: 0,
    aimZ: 0,
    hitRadius: 0,
    kind: 'INFANTRY',
    dead: true,
    side: -1,
    mvx: 0,
    mvy: 0,
    mvz: 0,
    path: [],
    spot: true
  },
  P: {
    f: 0,
    s: 0,
    run: false,
    sprinting: false,
    crouch: false,
    jump: false,
    h: 0,
    vz: 0,
    fire: false,
    zoom: false,
    spot: null,
    yaw: 0,
    dodge: false,
    dash: null
  },
  A: {}
});
world.shooter = sh;
const sfx = [];
sh.sfx = k => sfx.push(k);
sh.walkable = () => true;

// The rock grid (8-unit cells, a column from lo to a in each), as rockLayer builds it from props and buildings.
const RW = 101,
  rocks = { cell: 8, w: RW, a: new Float32Array(RW * RW), lo: new Float32Array(RW * RW) };
const clearRocks = () => {
  rocks.a.fill(-Infinity);
  rocks.lo.fill(Infinity);
};
const rock = (x0, x1, y0, y1, hi, lo = 0) => {
  for (let j = Math.floor(y0 / 8); j * 8 < y1; j++)
    for (let i = Math.floor(x0 / 8); i * 8 < x1; i++) {
      rocks.a[j * RW + i] = hi;
      rocks.lo[j * RW + i] = lo;
    }
};
clearRocks();
sh.rocks = rocks;

// ---- Improvement 14: movement feel ----
const P = sh.P,
  dt = 1 / 30;
me.pilot = P;
const step = (o = {}, n = 1) => {
  Object.assign(P, o);
  for (let i = 0; i < n; i++) {
    world.time += dt;
    sh.pilotStep(me, dt);
  }
};
const place = (x, y = 100) => {
  me.x = x;
  me.y = y;
  me.z = heightAt(terrain, x, y);
  Object.assign(P, { f: 0, s: 0, run: false, jump: false, jumpAt: -Infinity, h: 0, vz: 0, vx: 0, vy: 0, at: null });
  step({}, 1);
  step({}, 20);
};
place(100);
assert(P.h === 0 && me.z === 0 && Math.hypot(P.vx, P.vy) === 0, 'a placed body stands still on the ground');
step({ f: 1 });
assert(me.v > 0 && me.v < 30 * 0.6, 'the first step only starts the walk: ' + me.v);
step({ f: 1 }, 10);
assert(Math.abs(me.v - 30) < 1e-6, 'then walks at full speed: ' + me.v);
step({ f: 0 });
assert(me.v > 0 && me.v < 30, 'letting go slows down over a moment: ' + me.v);
step({ f: 0 }, 10);
assert.equal(me.v, 0, 'and stops');
// A walk into a wall loses that part of the speed at once (no stored push into the wall).
step({ f: 1 }, 10);
sh.walkable = x => x <= me.x;
step({ f: 1 });
assert.equal(P.vx, 0, 'a blocked axis drops its speed');
sh.walkable = () => true;
step({ f: 0 }, 10);

// A jump carries its run-up: let go in the air and the body still drifts forward, unlike on the ground.
step({ f: 1, run: true }, 15);
const run = P.vx;
P.jump = true;
step({ f: 1, run: true });
assert(P.h > 0 && P.vz > 0, 'jumped');
step({ f: 0, run: false }, 5);
assert(P.h > 0 && P.vx > run * 0.5, 'in the air letting go keeps most of the run-up: ' + P.vx + ' of ' + run);
step({ f: 0 }, 40);
assert(P.h === 0 && me.z === 0, 'and lands');

// Ledges: a pad 24 high ends at x 200. Walking off it falls, not snaps to the ground below.
pads((x, y) => (x < 200 ? 24 : null));
place(185);
assert.equal(me.z, 24, 'stands on the pad');
step({ f: 1 }, 12);
let fell = false,
  last = me.z,
  frames = 0;
for (; frames < 60 && !(me.x > 200 && P.h === 0); frames++) {
  step({ f: 1 });
  if (me.x > 200 && P.h > 0) {
    fell = true;
    assert(me.z < last + 1e-9 && me.z > 0, 'falling gradually: ' + me.z);
  }
  last = me.z;
}
assert(fell, 'walking off the ledge falls');
assert(frames > 5, 'the fall takes a while (24 units): ' + frames + ' frames');
assert(me.z === 0 && P.h === 0 && sh.dip > 0, 'and lands with a dip');
// Walking down an ordinary slope stays on the ground: the terrain falls 0.8 per unit from x 160 to 200.
pads(null);
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) terrain.heights[j * N + i] = Math.max(0, Math.min(40, 40 - (i * 20 - 160) * 0.8));
place(150);
assert.equal(me.z, 40);
for (let i = 0; i < 40; i++) {
  step({ f: 1, run: true });
  assert.equal(P.h, 0, 'down a slope stays grounded at x ' + me.x.toFixed(1));
}
assert(me.x > 200 && me.z < 10, 'walked down it: ' + me.x + ', ' + me.z);
terrain.heights.fill(0);
// Coyote time: a jump pressed just after walking off the edge still jumps.
pads((x, y) => (x < 200 ? 60 : null));
place(190);
step({ f: 1, run: true }, 6);
while (me.x <= 200) step({ f: 1, run: true });
assert(P.h > 0 && !(P.vz > 0), 'walked off: falling');
step({ f: 1, run: true });
P.jump = true;
step({ f: 1, run: true });
assert(P.vz > 0, 'a jump just after the edge (coyote time) still jumps');
// Too late: half a second into the fall a press does not jump (and runs out before the landing).
place(190);
while (me.x <= 200) step({ f: 1, run: true });
step({ f: 1, run: true }, 12);
P.jump = true;
step({ f: 1, run: true });
assert(P.h > 0 && !(P.vz > 0), 'a late press in mid-air does not jump');
for (let i = 0; i < 60 && P.h > 0; i++) step({ f: 0 });
step({ f: 0 }, 3);
assert(P.h === 0 && !(P.vz > 0), 'nor on landing long after');
// Jump buffer: a press just before landing jumps as the body lands.
pads(null);
place(100);
P.jump = true;
step({});
let n = 0;
while (P.vz > -60 || P.h > 4) {
  step({});
  assert(++n < 120);
}
P.jump = true;
step({});
assert(!(P.vz > 0), 'no jump in mid-air');
for (n = 0; n < 10 && !(P.vz > 0); n++) step({});
assert(P.vz > 0 && P.h > 0, 'a press shortly before landing jumps again on landing');
step({}, 60);
// A body moved away (respawn, seat) starts still and on the ground.
step({ f: 1 }, 10);
me.x += 300;
me.z = 77;
step({ f: 0 });
assert(me.v < 30 * 0.6 && me.z === 0 && P.h === 0, 'a moved body starts afresh: v ' + me.v + ' z ' + me.z);
// Dodge cooldown indicator.
sh.dodgeAt = world.time;
assert.equal(A.dodgeLeft(sh, 1.4), 1, 'just dodged: the whole cooldown left');
world.time += 0.7;
assert(Math.abs(A.dodgeLeft(sh, 1.4) - 0.5) < 1e-9, 'half way');
world.time += 1;
assert.equal(A.dodgeLeft(sh, 1.4), 0, 'ready');

// ---- Improvement 7: camera collision and shoulder swap ----
const cam = { position: new THREE.Vector3() };
clearRocks();
cam.position.set(40, 100, 10);
sh.camK = 1;
A.camClear(sh, cam, 100, 100, 10, 1 / 60);
assert.equal(cam.position.x, 40, 'nothing in the way: the camera stays at its spot');
rock(64, 72, 0, 800, 40);
cam.position.set(40, 100, 10);
A.camClear(sh, cam, 100, 100, 10, 1 / 60);
assert(cam.position.x >= 72 && cam.position.x < 100, 'a rock behind the player stops the camera in front of it: ' + cam.position.x);
const pulled = sh.camK;
clearRocks();
cam.position.set(40, 100, 10);
A.camClear(sh, cam, 100, 100, 10, 1 / 60);
assert(sh.camK > pulled && sh.camK < 1, 'once clear it eases back out: ' + sh.camK);
for (let i = 0; i < 400; i++) {
  cam.position.set(40, 100, 10);
  A.camClear(sh, cam, 100, 100, 10, 1 / 60);
}
assert(Math.abs(cam.position.x - 40) < 1e-3, 'all the way');
// A gun post is itself in the rock grid: the boom only counts rock once it has left it.
rock(88, 112, 88, 112, 30);
cam.position.set(40, 100, 10);
A.camClear(sh, cam, 100, 100, 10, 1 / 60);
assert(Math.abs(cam.position.x - 40) < 1e-3, 'the pivot inside its own post does not pull the camera in: ' + cam.position.x);
clearRocks();
// Shoulder swap, bound under the Battlefront controls.
const act = ACTIONS.find(a => a.id === 'SHOOTER_SHOULDER');
assert(act && act.page === 5 && /^Battlefront: /.test(act.label) && act.keys.length, 'the shoulder swap is a Battlefront key bind');
const taken = new Set(ACTIONS.filter(a => a.id.startsWith('SHOOTER_') && a !== act).flatMap(a => a.keys));
assert(!act.keys.some(k => taken.has(k)), 'on a key no other Battlefront action uses');
assert(
  !ACTIONS.some(a => a !== act && a.page === 5 && a.extra && a.extra.col === act.extra.col && a.extra.row === act.extra.row),
  'in its own slot of the controls page'
);
sh.shoulder = undefined;
sh.shoulderAt = undefined;
assert.equal(A.shoulderNow(sh, 1 / 60), 1, 'over the right shoulder by default');
A.swapShoulder(sh);
const mid = A.shoulderNow(sh, 1 / 60);
assert(mid < 1 && mid > -1, 'swapping slides across: ' + mid);
for (let i = 0; i < 120; i++) A.shoulderNow(sh, 1 / 60);
assert(Math.abs(A.shoulderNow(sh, 1 / 60) + 1) < 1e-6, 'to the left shoulder');
A.swapShoulder(sh);
assert.equal(sh.shoulder, 1, 'and back');

console.log(
  'PASS: shooter aim - movement ramps, ledge falls, coyote time, jump buffer, dodge cooldown, camera rock collision, shoulder swap'
);
process.exit(0);
