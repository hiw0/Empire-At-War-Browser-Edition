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
const { loadPrioritySets } = await import('../public/js/game/priorities.js');
await loadPrioritySets();
const { LandWorld } = await import('../public/js/game/land.js');
const { Shooter } = await import('../public/js/game/shooter.js');
const { CAT } = await import('../public/js/game/projflight.js');

const trooper = db.type('Imperial_Stormtrooper') || db.type('Stormtrooper');
assert(trooper);

const world = Object.assign(Object.create(LandWorld.prototype), {
  time: 0,
  wild: 3,
  shots: [],
  units: [],
  squads: [],
  points: [],
  team: [0, 1, 2, 3],
  factions: [],
  mods: [],
  shields: [],
  fowOn: false
});
world.fireDelay = () => 1;
const fired = [];
world.fire = (u, t) => fired.push({ u, t, at: world.time });
world.foesNear = () => world.units;
world.attack = (sq, foe) => (sq.foe = foe);
world.isOpen = () => true;
world.nearestOpen = (x, y) => ({ x, y });

const laser = { _cat: CAT.LASER },
  rocket = { _cat: CAT.ROCKET };
const unit = (x, y, side, o = {}) => {
  const u = {
    type: trooper,
    x,
    y,
    z: 0,
    side,
    heading: 0,
    foot: true,
    kind: 'INFANTRY',
    dead: false,
    hitRadius: 2,
    path: [],
    speed: 30,
    need: 1,
    health: 100,
    maxHealth: 100,
    range: 200,
    mvx: 0,
    mvy: 0,
    ...o
  };
  u.squad = { members: [u], side, native: false };
  u.weapon = { proj: laser, damage: 10, recharge: 0.5, cooldown: 0, left: 0, pulses: 1, pulseDelay: 0.1, timer: 0, reach: u.range };
  world.units.push(u);
  world.squads.push(u.squad);
  return u;
};

const sh = Object.assign(Object.create(Shooter.prototype), {
  world,
  game: { players: [{}, { difficulty: 'normal' }, {}], factions: ['A', 'B'] },
  me: 0,
  body: null,
  aimOf: new Map(),
  supp: new Map(),
  bots: new Map(),
  los: new Map(),
  armorKill: new Map(),
  ammoOf: new Map(),
  teams: [],
  teamOf: new Map(),
  teamN: 0,
  vstate: new Map()
});
sh.sees = () => true;
sh.home = () => null;
world.shooter = sh;

// --- firing on the move -------------------------------------------------------------------------
const bot = unit(0, 0, 1),
  ahead = unit(120, 20, 0),
  behind = unit(-120, 0, 0);
bot.v = 30;
const readyAfter = (u, t) => {
  sh.aimOf.delete(u);
  sh.ready(u, t, u.weapon);
  world.time += 1;
  return sh.ready(u, t, u.weapon);
};
assert.equal(readyAfter(bot, ahead), true, 'a walking bot fires at a foe ahead of it');
assert.equal(readyAfter(bot, behind), false, 'but not at one behind it, whom the walk turns its back on');
bot.v = 0;
assert.equal(readyAfter(bot, behind), true, 'a halted bot fires all round as before');
bot.v = 30;
bot.weapon.proj = rocket;
sh.armorKill.clear();
assert.equal(readyAfter(bot, ahead), false, 'a rocket trooper still stands to fire');
bot.weapon.proj = laser;
sh.armorKill.clear();

// the land world keeps the bot walking while it shoots, instead of cutting its path
bot.path = [{ x: 200, y: 0 }];
bot.target = ahead;
fired.length = 0;
sh.aimOf.delete(bot);
for (let i = 0; i < 40; i++) {
  world.time += 1 / 30;
  assert.equal(world.fight(bot, 1 / 30), false, 'fight leaves a walking bot to its walk');
}
assert(fired.length > 0 && fired.every(f => f.t === ahead), 'and it fires on the way: ' + fired.length);
assert.equal(bot.path.length, 1, 'without dropping its path');
bot.target = behind;
fired.length = 0;
for (let i = 0; i < 40; i++) {
  world.time += 1 / 30;
  world.fight(bot, 1 / 30);
}
assert.equal(fired.length, 0, 'a foe behind a walking bot is not shot at');
bot.path = [];
bot.target = null;

// a bot marching a long way does not halt for a foe it can shoot on the move, but does for one behind it
const far = { x: 600, y: 0 };
for (const [foe, keeps] of [
  [ahead, true],
  [behind, false]
]) {
  const s0 = sh.newBot(0);
  for (const u of [ahead, behind]) u.dead = u !== foe;
  bot.path = [far];
  bot.target = null;
  sh.combat(bot.squad, bot, s0, world.time);
  assert.equal(bot.target, foe);
  assert.equal(bot.path.length, keeps ? 1 : 0, keeps ? 'the march goes on with the foe ahead' : 'the march halts for a foe behind');
}
ahead.dead = behind.dead = false;
bot.path = [];
bot.target = null;

// melee fighters and weapons without a projectile still stand to strike
const blades = db.type('Urai_Fen');
assert(blades);
const fencer = unit(0, 0, 1, { type: blades, range: 18, v: 30 }),
  close = unit(15, 0, 0);
fencer.weapon.proj = { _cat: CAT.DEFAULT };
fencer.weapon.reach = 18;
assert(sh.meleeOf(fencer), 'Urai Fen fights hand to hand');
assert.equal(sh.walkGun(fencer, fencer.weapon), false, 'so he does not strike on the move');
assert.equal(readyAfter(fencer, close), false, 'and holds his blow while he walks');
fencer.path = [{ x: 200, y: 0 }];
fencer.target = close;
assert.equal(sh.walkTarget(fencer, fencer.weapon, 18), null, 'the land world gets no walking target from him');
assert.equal(sh.walkGun(bot, { proj: null }), false, 'a weapon without a projectile is no walking gun either');
for (const u of [fencer, close]) world.units.splice(world.units.indexOf(u), 1);

// aim: walking costs accuracy, and a better tier pays less for it
const spread = (u, t) => {
  const off = { x: 0, y: 0, z: 0 };
  let s = 0;
  for (let i = 0; i < 6000; i++) {
    off.x = off.y = off.z = 0;
    sh.aimError(u, t, 120, off);
    s += Math.hypot(off.x, off.y);
  }
  return s / 6000;
};
sh.aimOf.set(bot, { t: ahead, since: world.time - 10, at: 0 });
const still = spread(bot, ahead);
bot.mvx = 30;
const walking = spread(bot, ahead);
assert(walking > still * 1.8, 'shooting on the move scatters wider: ' + still.toFixed(3) + ' -> ' + walking.toFixed(3));
sh.game.players[1].difficulty = 'easy';
const easy = spread(bot, ahead);
sh.game.players[1].difficulty = 'hard';
const hard = spread(bot, ahead);
assert(
  easy > walking && walking > hard,
  'easy bots scatter most on the move, hard ones least: ' + [easy, walking, hard].map(v => v.toFixed(3))
);
bot.mvx = 0;
assert(spread(bot, ahead) < hard, 'standing still a hard bot aims tighter again');
sh.game.players[1].difficulty = 'normal';

// --- target choice --------------------------------------------------------------------------------
for (const u of [ahead, behind]) world.units.splice(world.units.indexOf(u), 1);
const st = sh.newBot(0),
  flier = unit(40, 0, 0, { flies: true, kind: 'AIR', foot: false }),
  rifle = unit(150, 0, 0);
bot.antiAir = false;
bot.prioSet = {};
world.priorityFor = () => 1;
sh.combat(bot.squad, bot, st, world.time);
assert.equal(bot.target, rifle, 'a rifle bot leaves the aircraft it cannot hit and takes the soldier');
st.attacker = flier;
st.attackedAt = world.time;
bot.target = null;
sh.combat(bot.squad, bot, st, world.time);
assert.equal(bot.target, rifle, 'even when the aircraft is the one shooting at it');
bot.antiAir = true;
bot.target = null;
sh.combat(bot.squad, bot, st, world.time);
assert.equal(bot.target, flier, 'an anti-air bot does take the aircraft');
bot.antiAir = false;
st.attacker = null;
const runner = unit(30, 0, 0, { retreating: true });
bot.target = null;
sh.combat(bot.squad, bot, st, world.time);
assert.equal(bot.target, rifle, 'a unit retreating off the field is let go');
runner.dead = true;
const shunned = unit(20, 0, 0);
world.priorityFor = (set, e) => (e === shunned ? -1 : 1);
bot.target = null;
sh.combat(bot.squad, bot, st, world.time);
assert.equal(bot.target, rifle, 'a foe its Targeting_Priority set rules out is not picked');
delete world.priorityFor;
shunned.dead = true;

// with the real sets: a Rebel trooper's set rules out turrets and buildings, which stay a last choice, not a never
const rebel = db.type('Rebel_Trooper'),
  towerT = db.type('Empire_Anti_Infantry_Turret');
assert(rebel && towerT);
bot.type = rebel;
bot.prioSet = undefined;
const tower = unit(60, 0, 0, { type: towerT, structure: true, foot: false, kind: 'STRUCTURE', speed: 0 });
assert(sh.shunned(bot, tower), 'the Rebel trooper set excludes the anti-infantry turret');
assert(sh.worth(bot, tower), 'but it may still be picked');
bot.target = null;
sh.combat(bot.squad, bot, st, world.time);
assert.equal(bot.target, rifle, 'a soldier in view comes before the nearer turret');
rifle.dead = true;
bot.target = null;
sh.combat(bot.squad, bot, st, world.time);
assert.equal(bot.target, tower, 'with nothing else in view the bot shoots the turret');
rifle.dead = false;
st.attacker = tower;
st.attackedAt = world.time;
bot.target = null;
sh.combat(bot.squad, bot, st, world.time);
assert.equal(bot.target, tower, 'and a turret shooting at the bot is answered even with a soldier in view');
st.attacker = null;
bot.type = trooper;
for (const u of [flier, rifle, runner, shunned, tower]) world.units.splice(world.units.indexOf(u), 1);

// --- hunts ----------------------------------------------------------------------------------------
const team = (x, y, o = {}) => {
  const L = unit(x, y, 1, o);
  const T = {
    side: 1,
    lead: L,
    mates: [L],
    post: null,
    role: '',
    prey: null,
    spot: null,
    moveAt: 0,
    swapAt: 0,
    phase: 0,
    n: ++sh.teamN,
    fails: 0,
    avoid: null,
    sx: x,
    sy: y,
    sAt: 0,
    pushFoe: 0
  };
  sh.teams.push(T);
  sh.teamOf.set(L, T);
  return T;
};
world.units.length = 0;
const H = team(0, 0, { range: 300 });
H.lead.weapon.proj = rocket;
H.lead.type = db.type('Rebel_Infantry_Plex') || db.type('Imperial_Anti_Infantry') || trooper;
sh.armorKill.set(H.lead.type, true);
team(500, 0);
team(0, 500);
const vehicle = (x, y) => {
  const v = unit(x, y, 0, { kind: 'VEHICLE', foot: false });
  v.squad.crew = null;
  return v;
};
const island = vehicle(100, 0),
  road = vehicle(400, 0);
let asked = 0;
world.reaches = (ax, ay, bx) => (asked++, bx !== island.x);
sh.directSide(1);
assert.equal(H.role, 'hunt', 'the team with the launcher hunts');
assert.equal(H.prey, road, 'it passes over the nearer vehicle it has no way to and takes the one it can reach');
assert(H.avoid && H.avoid.get(island) > world.time, 'and remembers the unreachable one');
asked = 0;
sh.directSide(1);
assert.equal(H.prey, road, 'the next round keeps the prey');
assert.equal(asked, 0, 'without asking the pathfinder again');
sh.giveUp(H);
assert(H.avoid.get(road) > world.time, 'prey the team gives up on is remembered too');
sh.directSide(1);
assert.notEqual(H.role, 'hunt', 'so with every vehicle out of reach the team is not sent hunting the same prey again');
world.time += 61;
sh.directSide(1);
assert.equal(H.prey, road, 'after a while it may try again');

// an aircraft is kept as prey only while someone in the team can still hit it
road.dead = true;
const gunship = unit(50, 0, 0, { kind: 'AIR', flies: true, foot: false });
gunship.squad.crew = null;
H.lead.antiAir = true;
sh.directSide(1);
assert.equal(H.prey, gunship, 'a team with anti-air hunts the aircraft');
H.lead.antiAir = false;
sh.directSide(1);
assert.notEqual(H.role, 'hunt', 'once nobody can hit it the team stops chasing it');
assert.notEqual(sh.nearestFoe(H.lead), gunship, 'and a push team heads for the nearest foe it can shoot, not the aircraft');
H.lead.antiAir = true;
assert.equal(sh.nearestFoe(H.lead), gunship, 'an anti-air lead may push at the aircraft');
H.lead.antiAir = false;
world.units.length = 0;
sh.teams.length = 0;
sh.teamOf.clear();

// --- capture arrival --------------------------------------------------------------------------------
const C = team(100, 0),
  post = { x: 0, y: 0, radius: 100, side: -1 },
  sent = [];
sh.send = (sq, x, y) => (sent.push({ x, y }), true);
Object.assign(C, { role: 'attack', post, spot: { x: 45, y: 0 }, sx: 100, sy: 0, sAt: world.time });
sh.march();
assert.equal(sent.length, 1, 'a lead near its spot but outside the capture ring is not there yet');
assert.deepEqual(sent[0], { x: 45, y: 0 }, 'it walks on to the spot');
sent.length = 0;
C.lead.x = 70;
C.moveAt = 0;
sh.march();
assert.equal(sent.length, 0, 'well inside the ring it settles');
C.spot = null;
world.nearestOpen = (x, y) => (Math.hypot(x, y) < 1 ? { x, y } : { x: 95, y: 0 });
const spot = sh.goalOf(C);
assert(Math.hypot(spot.x, spot.y) <= 80, 'a spot pushed out of the ring by the open-cell search falls back inside it');
world.nearestOpen = (x, y) => ({ x, y });
// where no open cell lies deep inside the ring, the team holds the spot it was given instead of giving up on it
C.spot = { x: 90, y: 0 };
C.lead.x = 90;
C.moveAt = 0;
C.sAt = world.time;
sent.length = 0;
sh.march();
assert.equal(sent.length, 0, 'a spot outside the inner ring is good enough when it is all there is');
world.time += 20;
C.moveAt = 0;
sh.march();
assert(!(C.avoid && C.avoid.get(post) > world.time), 'and the team does not give the point up as stalled');

// --- objective choice -----------------------------------------------------------------------------
world.units.length = 0;
sh.teams.length = 0;
sh.teamOf.clear();
const D = team(0, 0);
const mine = { x: 600, y: 0, radius: 100, side: 1, taker: -1 },
  soft = { x: 0, y: 900, radius: 100, side: 0, taker: -1 },
  hardP = { x: 0, y: -800, radius: 100, side: 0, taker: -1 };
world.points = [mine, soft, hardP];
sh.home = () => ({ x: 0, y: 0 });
const raider = unit(700, 0, 0);
for (let i = 0; i < 6; i++) unit(0, -800 + i * 5, 0);
sh.directSide(1);
assert.equal(D.post, mine, 'a foe at an own point raises the alarm and the team defends it');
raider.x = 1100;
world.time += 2;
sh.directSide(1);
assert.equal(D.post, mine, 'the alarm stays up when the raider steps back over the guard line');
world.time += 20;
sh.directSide(1);
assert.equal(D.role, 'attack', 'and drops after a while');
assert.equal(D.post, soft, 'a point guarded by more foes than the side has ranks below an empty one, though it is nearer');

console.log(
  'PASS: shooter bots fire on the move with an aim penalty, filter targets, give up unreachable prey, capture inside the ring, keep defend alarms'
);
process.exit(0);
