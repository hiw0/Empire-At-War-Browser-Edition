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
// rawmouse.js listens for the setting on window when it loads
globalThis.addEventListener ??= () => {};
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

// ---- Improvement 8: the aim ray stops at rock; the blocked reticle ----
const foe = unit(rebel, 200, 100, 1);
me.x = 100;
me.y = 100;
me.z = 0;
const o = new THREE.Vector3(70, 100, 9),
  fwd = new THREE.Vector3(1, 0, 0);
assert.equal(sh.aimRay(o, fwd), foe, 'open ground: the ray finds the foe');
rock(160, 168, 0, 800, 30);
assert.equal(sh.aimRay(o, fwd), null, 'a rock in front of the foe hides him');
assert(sh.aim.x >= 160 && sh.aim.x <= 168, 'and the aim point is on the rock: ' + sh.aim.x);
clearRocks();
rock(80, 88, 0, 800, 30);
assert.equal(sh.aimRay(o, fwd), foe, 'rock between the camera and the player is behind the gun');
clearRocks();
const bunker = unit(rebel, 260, 100, 1, { structure: true, foot: false, kind: 'STRUCTURE', hitRadius: 12 });
foe.dead = true;
rock(248, 272, 88, 112, 30);
assert.equal(sh.aimRay(o, fwd), bunker, 'a building is still aimed at through its own rock');
clearRocks();
bunker.dead = true;
foe.dead = false;
// Gun line: a wall at chest height the camera looks over still stops the shot.
rock(130, 138, 0, 800, 8);
sh.aimRay(o, fwd);
assert.equal(sh.aimHit, foe, 'the camera, higher up, sees the foe over the low wall');
const gz = me.z + 10 * 0.55;
assert(A.gunBlock(sh, me.x, me.y, gz, sh.aimHit), 'but the gun line meets the wall: blocked');
assert(sh.aimBlock.x >= 128 && sh.aimBlock.x <= 138, 'at the wall: ' + sh.aimBlock.x);
Object.assign(sh.aim, { x: 131, y: 100, z: 5 });
assert.equal(A.gunBlock(sh, me.x, me.y, gz, null), null, 'aiming at the wall itself is not blocked');
clearRocks();
sh.aimRay(o, fwd);
assert.equal(A.gunBlock(sh, me.x, me.y, gz, sh.aimHit), null, 'open line: not blocked');
pads((x, y) => (x > 140 && x < 150 ? 12 : null));
Object.assign(sh.aim, { x: 200, y: 100, z: 5 });
assert(A.gunBlock(sh, me.x, me.y, gz, foe), 'a ridge of ground in the way blocks too');
pads(null);
// Aim assist does not lock through rock.
sh.eyeAt.set(70, 100, 9);
sh.yaw = 0;
sh.pitch = 0;
sh.aimHit = null;
assert.equal(sh.assistTarget(), true, 'assist slows on a foe in the open');
rock(160, 168, 0, 800, 30);
sh.los = new Map();
assert.equal(sh.assistTarget(), false, 'but not on one behind rock');
clearRocks();
sh.los = new Map();
foe.dead = true;

// ---- Improvement 6: rocket lock hysteresis and occlusion grace; detonators never fail "out of reach" ----
const car = (x, y) => unit(tank, x, y, 1, { foot: false, kind: 'VEHICLE', hitRadius: 8, aimZ: 0 });
const v1 = car(400, 100 + 300 * Math.tan(0.06)),
  v2 = car(400, 100 + 300 * Math.tan(0.08));
Object.assign(sh, { role: 'rocket', zoom: true, lockT: null, lockK: 0 });
me.range = 300;
sh.eyeAt.set(100, 100, 0);
const look = a => new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
sh.lockOn(dt, look(0));
assert.equal(sh.lockT, v1, 'locks the target nearest the centre');
sh.lockOn(0.3, look(0));
const k0 = sh.lockK;
assert(k0 > 0 && k0 < 1, 'building the lock: ' + k0);
// Turn so v1 is just outside the lock cone and v2 near the centre: the half-built lock stays on v1.
sh.lockOn(dt, look(0.16));
assert.equal(sh.lockT, v1, 'another target crossing nearer the centre does not steal the lock');
assert(sh.lockK > k0, 'and the lock keeps building');
sh.lockOn(dt, look(0.06 + 0.2));
assert.notEqual(sh.lockT, v1, 'well outside the hold cone it lets go');
sh.lockT = null;
sh.lockK = 0;
sh.lockOn(dt, look(0.06));
sh.lockOn(0.5, look(0.06));
assert.equal(sh.lockT, v1);
const k1 = sh.lockK;
v2.dead = true;
// v1 slips behind a rock.
rock(300, 308, 100 + 200 * Math.tan(0.06) - 3, 100 + 200 * Math.tan(0.06) + 4, 30);
assert.equal(sh.lineClear(me, v1), false, 'the rock hides v1');
world.time += 0.1;
sh.lockOn(dt, look(0.06));
assert.equal(sh.lockT, v1, 'a moment behind cover keeps the lock');
assert.equal(sh.lockK, k1, 'paused, not building');
world.time += 0.15;
sh.lockOn(dt, look(0.06));
assert.equal(sh.lockT, v1, 'still within the grace');
world.time += 0.2;
sh.lockOn(dt, look(0.06));
assert.notEqual(sh.lockT, v1, 'after the grace it is lost');
clearRocks();
world.time += 1;
sh.lockOn(dt, look(0.06));
sh.lockOn(dt, look(0.06));
assert.equal(sh.lockT, v1, 'back in the open it locks again');
assert(sh.lockK < k1, 'from the start');
Object.assign(sh, { role: 'trooper', zoom: false, lockT: null, lockK: 0 });
v1.dead = v2.dead = true;

const W = sh.nadeWeapon();
assert(W && W.range > 40, 'the detonator weapon is found: range ' + W?.range);
sh.nadeW = W;
me.x = 100;
me.y = 100;
me.z = 0;
Object.assign(sh.aim, { x: 100 + W.range * 3, y: 100, z: 0 });
let T = sh.nadeTarget();
assert(Math.abs(T.x - (100 + W.range)) < 1e-6, 'far on flat ground: thrown to the full range');
// A cliff 120 high starts half way: the full range uphill is out of the lob's reach.
const cliff = 100 + W.range * 0.5;
pads((x, y) => (x > cliff ? 120 : null));
const z0 = me.z + me.aimZ;
assert.equal(sh.lobPlan(W, W.range, 120 - z0), null, 'the old aim point up the cliff could not be reached');
T = sh.nadeTarget();
assert(T.x > 100 && T.x < 100 + W.range, 'the throw lands short instead: ' + T.x);
assert(sh.lobPlan(W, Math.hypot(T.x - me.x, T.y - me.y), T.z + T.aimZ - z0), 'and the lob reaches it, as world.fire will judge');
assert(
  sh.lobPlan(W, Math.hypot(T.x - me.x, T.y - me.y), T.z + T.aimZ - (z0 - A.NADE.slack)),
  "even from the host's slightly late copy of the body"
);
Object.assign(sh.aim, { x: 100 + W.range * 0.3, y: 100, z: 0 });
T = sh.nadeTarget();
assert(Math.abs(T.x - (100 + W.range * 0.3)) < 1e-6, 'an aim point in reach is thrown at exactly');
pads(null);

// ---- Review follow-ups ----
// A melee lunge (or any shove) down an ordinary slope is movement too: the body stays on the ground.
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) terrain.heights[j * N + i] = Math.max(0, 200 - i * 20 * 0.4);
place(100);
for (let i = 0; i < 7; i++) {
  me.x += 6.3;
  step({});
  assert.equal(P.h, 0, 'a lunge down a 0.4 slope stays grounded at x ' + me.x.toFixed(1));
}
// The ledge test does not depend on the tick: a steep hillside (2.5) stays grounded, a pad's edge falls, at 30 and
// 144 steps a second alike.
const airFrames = (rate, slope) => {
  const h = 1 / rate;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) terrain.heights[j * N + i] = Math.max(0, 400 - Math.max(0, i * 20 - 100) * slope);
  place(100);
  let air = 0;
  for (let t = 0; t < 2; t += h) {
    Object.assign(P, { f: 1, run: true });
    world.time += h;
    sh.pilotStep(me, h);
    if (P.h > 0) air++;
  }
  return air;
};
assert.equal(airFrames(30, 2.5), 0, 'sprinting down a 2.5 hillside at 30 Hz stays grounded');
assert.equal(airFrames(144, 2.5), 0, 'and at 144 Hz');
terrain.heights.fill(0);
pads((x, y) => (x < 200 ? 24 : null));
for (const rate of [30, 60, 144]) {
  place(190);
  let fellAt = 0;
  for (let t = 0; t < 1 && !fellAt; t += 1 / rate) {
    Object.assign(P, { f: 1, run: false });
    world.time += 1 / rate;
    sh.pilotStep(me, 1 / rate);
    if (P.h > 0) fellAt = me.z;
  }
  assert(fellAt > 20, 'walking off the pad falls at ' + rate + ' Hz: ' + fellAt);
}
pads(null);
// A body that sat in a vehicle (pilotStep skipped it) gets out still, whatever its run-up was.
place(100);
step({ f: 1, run: true }, 15);
assert(P.vx > 40, 'sprinting');
world.time += 1.5;
me.x += 20;
step({ f: 0, run: false });
assert.equal(me.v, 0, 'out of the vehicle: no slide from the old sprint');
// Back from a hitch (one long step) the run carries on.
step({ f: 1, run: true }, 15);
world.time += 0.2;
sh.pilotStep(me, 0.2);
assert(P.vx > 40, 'a long step is no seat: ' + P.vx);
place(100);

// Camera: a ridge of ground between the player and the camera stops it; looking up on flat ground (camera low
// behind) only slides along the ground as before.
pads((x, y) => (x > 64 && x < 72 ? 30 : null));
sh.camK = 1;
cam.position.set(40, 100, 12);
A.camClear(sh, cam, 100, 100, 10, 1 / 60);
assert(cam.position.x >= 72, 'a ridge behind the player stops the camera in front of it: ' + cam.position.x);
pads(null);
sh.camK = 1;
cam.position.set(40, 100, -6);
A.camClear(sh, cam, 100, 100, 10, 1 / 60);
assert(cam.position.x === 40 && cam.position.z === 2, 'looking up: the camera is on the ground behind, not pulled in: ' + cam.position.x);
// The shoulder lasts between battles (the Battlefront settings).
let saved = 0;
Object.assign(sh, { shoulder: undefined, shoulderAt: undefined, cfg: { bob: false, fov: 70 }, saveCfg: () => saved++ });
A.swapShoulder(sh);
assert(sh.cfg.shoulder === -1 && saved === 1, 'the swap is saved');
sh.shoulder = undefined;
sh.shoulderAt = undefined;
assert.equal(A.shoulderNow(sh, 1 / 60), -1, 'and the next battle starts on it');
sh.cfg.shoulder = 1;
sh.shoulder = undefined;
sh.shoulderAt = undefined;

// The gun line starts where world.fire starts the bolt: the weapon's muzzle bone, which drops with a crouch.
const muzzle = new THREE.Object3D();
me.weapon.muzzles = [{ bone: muzzle }];
muzzle.position.set(102, 100, 9);
muzzle.updateMatrixWorld(true);
let G = A.gunFrom(sh, me);
assert(G.x === 102 && G.z === 9, 'from the muzzle bone');
delete me.weapon.muzzles;
G = A.gunFrom(sh, me);
assert(G.x === me.x && G.z === me.z + me.aimZ, "else from aimZ, as world.fire's own fallback");

// One frame through frameCore: the hooks pick the boom pivot, collide it, slide the shoulder and judge the gun line.
Object.assign(sh, {
  game: { setup: {}, over: false, view: {} },
  keys: new Set(),
  padMove: { f: 0, s: 0, run: false },
  gamepad: () => {},
  kickDebt: 0,
  smoothZ: null,
  bobPhase: 0,
  ov: null,
  camBack: 40,
  shake: 0,
  fovNow: 70,
  setFov: () => {},
  scopeEl: { style: {} },
  cross: { style: {} },
  pose: () => {},
  feedGround: () => {},
  clutterAt: Infinity,
  drawHud: () => {},
  drawTags: () => {},
  targetHud: () => {},
  fire: false,
  gunD: null,
  crouched: false,
  heightOfSeat: v => 20
});
me.holder.visible = true;
const view = new THREE.PerspectiveCamera(70, 1, 0.3, 5000);
const frame = (n = 1) => {
  for (let i = 0; i < n; i++) sh.frameCore(1 / 60, view);
};
me.x = 100;
me.y = 100;
me.z = 0;
Object.assign(sh, { yaw: 0, pitch: 0, camK: 1 });
frame(30);
assert(
  Math.abs(view.position.x - 60) < 1 && view.position.y < 100,
  'open ground: 40 back over the right shoulder: ' + view.position.x.toFixed(1) + ', ' + view.position.y.toFixed(1)
);
rock(64, 72, 0, 800, 40);
frame();
assert(view.position.x >= 72 && view.position.x < 100, 'a rock behind: the frame camera stops in front of it: ' + view.position.x);
clearRocks();
A.swapShoulder(sh);
frame(60);
assert(view.position.y > 100, 'swapped to the left shoulder: ' + view.position.y);
A.swapShoulder(sh);
frame(60);
// The blocked reticle follows the crouch through the muzzle bone: a wall 6 high (under the crouched camera), a foe
// beyond it.
foe.dead = false;
foe.x = 200;
foe.y = 100;
rock(130, 138, 0, 800, 6);
me.weapon.muzzles = [{ bone: muzzle }];
muzzle.position.set(100, 100, 10);
muzzle.updateMatrixWorld(true);
frame();
assert.equal(sh.aimBlock, null, 'standing, the muzzle is over the wall: clear');
sh.crouched = true;
muzzle.position.set(100, 100, 4);
muzzle.updateMatrixWorld(true);
frame();
assert(sh.aimBlock && sh.aimBlock.x >= 128 && sh.aimBlock.x <= 138, 'crouched, the lower muzzle meets the wall: blocked');
// The reticle dims and the blocked mark is drawn; the dodge ring shows while it cools down.
const marks = [],
  ctx = {
    canvas: { width: 800, height: 600 },
    beginPath() {},
    arc: (x, y, r) => marks.push({ x, y, r }),
    moveTo() {},
    lineTo() {},
    stroke() {}
  };
sh.cross = { style: {} };
view.updateMatrixWorld(true);
sh.dodgeAt = -99;
A.drawFootAids(sh, ctx, view, 1, 1.4);
assert(sh.cross.style.opacity === '0.35' && marks.length === 1, 'blocked: a dimmed reticle and one mark');
marks.length = 0;
sh.crouched = false;
delete me.weapon.muzzles;
clearRocks();
frame();
sh.dodgeAt = world.time - 0.5;
A.drawFootAids(sh, ctx, view, 1, 1.4);
assert(
  sh.cross.style.opacity === '' && marks.length === 2 && Math.abs(marks[0].x - 400) < 1e-9,
  'clear: full reticle; the dodge ring under it'
);
foe.dead = true;
// A gun post: the boom pivots on the post (itself in the rock grid) and still stops at rock beyond it.
const postU = unit(rebel, 100, 100, 0, { structure: true, foot: false, kind: 'STRUCTURE', hitRadius: 10 });
rock(92, 108, 92, 108, 20);
sh.post = postU;
frame(30);
const open = view.position.x;
assert(Math.abs(open - 60) < 1, 'the post camera sits 40 back, out of its own rock: ' + open);
rock(64, 72, 0, 800, 60);
frame();
assert(view.position.x >= 72 && view.position.x < 92, 'and a rock behind the post stops it: ' + view.position.x);
clearRocks();
sh.post = null;
postU.dead = true;

// Detonators: the host fires a client's throw from its late copy of the body, a few units further back.
pads((x, y) => (x > cliff ? 120 : null));
me.x = 100;
me.z = 0;
Object.assign(sh.aim, { x: 100 + W.range * 3, y: 100, z: 0 });
T = sh.nadeTarget();
for (const back of [3.5, 6.5])
  assert(sh.lobPlan(W, Math.hypot(T.x - (me.x - back), T.y - me.y), T.z + T.aimZ - z0), 'reachable from ' + back + ' units further back');
// And where it still cannot, the host lands it short (nadeShort) rather than dropping it.
const spot = { x: 100 + W.range, y: 100, z: 120, aimZ: 0 };
assert(A.nadeShort(sh, me, W, spot) && spot.x < 100 + W.range, 'an unreachable spot is pulled in: ' + spot.x);
assert(sh.lobPlan(W, spot.x - me.x, spot.z - z0), 'to one the lob reaches');
// A cliff face right in front: no throw at the thrower's own feet, it stays "out of reach".
pads((x, y) => (x > 104 ? 400 : null));
T = sh.nadeTarget();
assert(T.x > 104, 'the aim point is kept: ' + T.x);
assert.equal(sh.lobPlan(W, T.x - me.x, T.z - z0), null, 'so the throw fails as before');
pads(null);

console.log(
  'PASS: shooter aim - movement ramps, ledge falls, coyote time, jump buffer, dodge cooldown, camera rock collision, shoulder swap, aim ray stops at rock, blocked reticle, assist through rock, lock-on hysteresis and grace, detonator reach, lunge and tick-rate ledges, seat exit, ground ridge, saved shoulder, muzzle gun line, frameCore hooks, host detonator margin'
);
process.exit(0);
