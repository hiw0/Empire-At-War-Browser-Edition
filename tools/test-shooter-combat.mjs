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
const { LandWorld } = await import('../public/js/game/land.js');
const { Shooter } = await import('../public/js/game/shooter.js');
const { ShooterNet } = await import('../public/js/game/shooternet.js');
const { MOD } = await import('../public/js/game/combatmods.js');
const { Overlord } = await import('../public/js/game/overlord.js');

const han = db.type('Han_Solo'),
  vader = db.type('Darth_Vader'),
  trooper = db.type('Imperial_Stormtrooper') || db.type('Stormtrooper');
assert(han && vader && trooper);

const world = Object.assign(Object.create(LandWorld.prototype), {
  time: 0,
  wild: 3,
  n: 50,
  shots: [],
  units: [],
  squads: [],
  team: [0, 1, 2, 3],
  factions: [],
  mods: [],
  shields: [],
  sideMods: null,
  terrain: { size: 11, heights: new Float32Array(121) }
});
const unit = (type, x, side, extra = {}) => {
  const u = {
    type,
    x,
    y: 0,
    z: 0,
    side,
    heading: 0,
    foot: true,
    kind: 'INFANTRY',
    dead: false,
    hitRadius: 2,
    aimZ: 6,
    path: [],
    speed: 30,
    ...extra
  };
  u.weapon = {
    proj: db.type(type.list('Projectile_Types')[0]),
    damage: 100,
    recharge: 1,
    cooldown: 0,
    left: 0,
    reach: type.num('Targeting_Max_Attack_Distance', 200)
  };
  u.squad = { members: [u], side };
  world.units.push(u);
  return u;
};
const sh = Object.assign(Object.create(Shooter.prototype), {
  world,
  game: { factions: ['EMPIRE', 'REBEL'], shooterNet: null },
  heights: new Map(),
  blockersAt: 0,
  ammoOf: new WeakMap(),
  reloadOf: new WeakMap(),
  antiArmor: () => false,
  aiShooter: () => false
});

// #7: rapid fire cuts the gun's own bolts, not the unit's damage.
const me = unit(trooper, 0, 0);
assert.equal(sh.meleeOf(me), false);
sh.rapid(me);
assert.equal(me.rapid, true);
assert(Math.abs(world.combatFactor(me, MOD.FIRE_RATE) - 3.5) < 1e-9, 'rapid fire fires 3.5x as fast');
assert.equal(world.combatFactor(me, MOD.DAMAGE), 1, 'no unit-wide damage cut, so grenades and abilities hit in full');
const bolt = { from: me, w: me.weapon, damage: 90, mult: 1 },
  nade = { from: me, w: { proj: me.weapon.proj }, damage: 90, mult: 1 };
sh.shotFired(bolt);
sh.shotFired(nade);
assert(Math.abs(bolt.damage - 30) < 1e-9 && Math.abs(bolt.mult - 1 / 3) < 1e-9, 'a bolt of the rapid gun does a third, splash included');
assert.equal(nade.damage, 90, 'a grenade or other weapon is not cut');
world.addCombatMod(me, MOD.DAMAGE, 12345, 'aura', 0.5);
assert.equal(world.combatFactor(me, MOD.DAMAGE), 1.5, 'an aura scales on top instead of adding to a -2/3 mod');
world.addCombatMod(me, MOD.DAMAGE, 12346, 'debuff', -0.34);
assert(world.combatFactor(me, MOD.DAMAGE) > 1, 'a small debuff no longer clamps all damage to zero');

// #8: a hero a peer plays is rapid on the host too, and handed back clean.
const hq = { members: [], side: 0 },
  h = unit(han, 200, 0);
h.squad = hq;
hq.members.push(h);
Object.assign(sh, {
  remotes: new Map(),
  tickets: null,
  body: null,
  waves: { on: () => false },
  peerSide: () => 0,
  classes: () => [{ company: { name: 'Han_Solo_Team' }, unit: han, cost: 0, hero: hq }],
  remoteExit: () => {}
});
const got = await sh.remoteDeploy(7, 'Han_Solo_Team', 200, 0);
assert.equal(got, h, 'the peer takes the hero on the field');
assert.equal(h.rapid, true, 'the host copy of a client hero fires rapid, as in single player');
const hb = { from: h, w: h.weapon, damage: 60, mult: 1 };
sh.shotFired(hb);
assert(Math.abs(hb.damage - 20) < 1e-9, "so the client's 3.5x rate does a third per bolt on the host");
const N = Object.assign(Object.create(ShooterNet.prototype), { game: { shooter: sh } });
N.release(7);
assert.equal(h.rapid, false, 'released hero is no longer rapid');
assert.equal(world.combatFactor(h, MOD.FIRE_RATE), 1, 'and keeps no stale fire-rate mod');
assert.equal(hq.noAI, false, 'and the AI has it back');

// #7/#8 through commander mode: a peer taking a unit on the field is rapid on the host, and every hand-back to
// the AI (the peer's sh-free, or the local player opening command view) leaves it clean.
const ov = Object.assign(Object.create(Overlord.prototype), { sh, on: true, held: new Set() }),
  tq = { members: [], side: 0 },
  t = unit(trooper, 300, 0);
t.squad = tq;
tq.members.push(t);
sh.game.shooterNet = { byId: new Map([[42, t]]), ids: new Map([[t, 42]]) };
Object.assign(sh, { teamOf: new Map(), bots: new Set(), me: 0 });
assert.deepEqual(ov.remoteTake(9, 42), { unit: t, seat: '' }, 'the peer takes the trooper');
assert.equal(t.rapid, true, 'a unit a peer takes over fires rapid on the host, as on the client');
const tb = { from: t, w: t.weapon, damage: 60, mult: 1 };
sh.shotFired(tb);
assert(Math.abs(tb.damage - 20) < 1e-9, 'so each of its bolts does a third');
ov.remoteFree(9);
assert.equal(t.rapid, false, 'freed by the peer, it is no longer rapid');
assert.equal(world.combatFactor(t, MOD.FIRE_RATE), 1, 'and keeps no stale fire-rate mod');
assert.equal(tq.noAI, false, 'and the AI has it back');
Object.assign(sh, { body: t, gunQ: null, post: null, rideQ: null, netClient: false, untwist: () => {}, holder: null });
t.holder = { visible: false };
sh.rapid(t);
assert.equal(ov.release(), tq, 'opening command view hands the body back');
assert.equal(t.rapid, false, 'and the AI-run unit is not left rapid');
assert.equal(world.combatFactor(t, MOD.FIRE_RATE), 1, 'nor with the rapid fire-rate mod');
const tb2 = { from: t, w: t.weapon, damage: 60, mult: 1 };
sh.shotFired(tb2);
assert.equal(tb2.damage, 60, 'so its bolts do full damage again');
sh.game.shooterNet = null;

// #9: a barricade in front of the target covers it whether the shooter is a bot or the player.
const W = 160,
  a = new Float32Array(W * W).fill(-Infinity),
  lo = new Float32Array(W * W).fill(Infinity),
  wall = (x0, x1) => {
    a.fill(-Infinity);
    lo.fill(Infinity);
    for (let i = Math.floor(x0 / 8); i * 8 < x1; i++)
      for (let j = 0; j < W; j++) {
        a[j * W + i] = 40;
        lo[j * W + i] = 0;
      }
  };
sh.rocks = { cell: 8, w: W, a, lo };
const Y = 100,
  bot = unit(trooper, 0, 1, { y: Y }),
  // At x 58 the whole barricade [48, 56) lies within the target's rock radius (8.4), which the old rule skipped.
  player = unit(trooper, 58, 0, { y: Y }),
  spot = { x: 58, y: Y, z: 5, spot: true },
  cut = (from, target, hit, x1 = 62) => sh.rockCut({ from, target }, from.x, Y, 5, x1, Y, 5, hit);
wall(48, 56);
assert(cut(bot, player, player) > 0, 'a bot shot at a player crouched behind a thin barricade is stopped');
// The player at x 0 aims at a bare spot; the bolt meets the bot standing where the player stood above.
const p2 = { ...player, x: 0 },
  b2 = { ...bot, x: 58 };
assert(
  sh.rockCut({ from: p2, target: spot }, 0, Y, 5, 62, Y, 5, b2) > 0,
  "and the player's spot shot at a bot behind it is stopped the same way"
);
assert.equal(sh.lineClear(bot, player), false, 'and a bot does not see through it either');
wall(56, 64);
assert.equal(cut(bot, player, player), -1, "rock in the target's own cell does not shield it");
assert.equal(sh.rockCut({ from: p2, target: spot }, 0, Y, 5, 62, Y, 5, b2), -1, 'for a player shot too');
wall(64, 72);
assert.equal(cut(bot, player, player, 66), -1, 'rock just behind the target does not eat the shot');
wall(48, 56);
const turret = unit(trooper, 58, 0, { y: Y, structure: true, hitRadius: 10 });
assert.equal(cut(bot, turret, turret), -1, 'a structure is still hit through its own rasterised rock');
wall(-8, -1);
assert.equal(sh.lineClear(bot, player), true, 'open ground stays clear');

// #17: a conquest bot respawn never rolls the hero card as a vehicle.
const queued = [],
  foot = { company: trooper, unit: trooper, units: [trooper], foot: true, cost: 0, gid: 1, spare: 5 },
  heroCard = { company: vader, unit: vader, cost: 0, hero: { members: [] } };
Object.assign(sh, {
  conquest: { ready: true, pools: new Map([[1, { pending: 0 }]]) },
  classes: () => [foot, heroCard],
  options: [],
  optionsAt: [],
  noFootClass: [],
  spawningN: [],
  carsComing: [],
  points: () => [{ x: 300, y: 300 }],
  reachOfClass: () => 999,
  claimFor: () => {},
  waves: { on: () => true, add: e => queued.push(e) }
});
world.nearestOpen = (x, y) => ({ x, y });
// open ground everywhere for upstream's spawnNear (respawnOne): one zone, all of it in play
Object.assign(world, { isOpen: () => true, placeZone: () => 0, inPlay: () => true });
const rnd = Math.random;
Math.random = () => 0;
for (let i = 0; i < 5; i++) assert.equal(sh.respawnOne(0), true);
Math.random = rnd;
assert.equal(queued.length, 5);
assert(
  queued.every(e => e.unit === trooper && !e.car),
  'every respawn is a soldier: ' + queued.map(e => e.unit.name)
);
assert.equal(sh.carsComing[0] || 0, 0, 'no vehicle slot taken by a hero');

console.log(
  'PASS: shooter combat - rapid fire per bolt, client hero and taken unit rapid on host and released clean, symmetric cover, no free hero respawns'
);
process.exit(0);
