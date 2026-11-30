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
const { LandWorld } = await import('../public/js/game/land.js');
const { Shooter } = await import('../public/js/game/shooter.js');

const trooper = db.type('Stormtrooper') || db.type('Imperial_Stormtrooper'),
  rebel = db.type('Rebel_Trooper') || trooper;
assert(trooper && rebel);

const world = Object.assign(Object.create(LandWorld.prototype), {
  time: 0,
  wild: 3,
  shots: [],
  units: [],
  team: [0, 1, 2, 3],
  beaten: new Set(),
  factions: [],
  points: [],
  transports: [],
  terrain: { size: 2, heights: new Float32Array(4), padTop: null }
});
world.hurt = function (u, amount) {
  if (u.dead || u.invulnUntil > this.time) return;
  amount *= this.shooter.footTaken(u);
  const soak = Math.min(u.shield, amount);
  u.shield -= soak;
  u.health -= amount - soak;
  if (u.health <= 0) u.dead = true;
};
Object.assign(world, {
  deflects: () => false,
  shotMeets: () => true,
  absorbs: () => 1,
  shotDamage: s => s.damage,
  foesNear: () => world.units,
  blastReaches: (o, side) => !world.ally(side, o.side),
  order: () => true,
  advance: () => {},
  setAnim: () => {},
  moveRate: () => {},
  show: () => {}
});
const unit = (type, x, side, hp = 48) => {
  const u = {
    type,
    x,
    y: 0,
    z: 0,
    aimZ: 6,
    side,
    heading: 0,
    foot: true,
    kind: 'INFANTRY',
    dead: false,
    health: hp,
    maxHealth: hp,
    shield: 0,
    hitRadius: 2,
    path: [],
    speed: 30,
    range: 100,
    need: 1,
    holder: { position: { set() {} }, rotation: {} }
  };
  u.squad = { members: [u], native: false };
  u.weapon = { proj: db.type(type.list('Projectile_Types')[0]), damage: 2, cooldown: 0, reach: 20 };
  world.units.push(u);
  return u;
};
const me = unit(trooper, 0, 0);

const pops = [],
  said = [],
  banners = [];
const sh = Object.assign(Object.create(Shooter.prototype), {
  world,
  game: { audio: null, factions: ['Empire', 'Rebels', 'Pirates', 'Wild'], over: false, setup: {}, players: [] },
  body: me,
  me: 0,
  role: 'trooper',
  state: 'alive',
  hooked: false,
  padsDone: true,
  vstate: new Map(),
  teamOf: new Map(),
  bots: new Map(),
  heights: new Map([
    [trooper, 10],
    [rebel, 10]
  ]),
  scopedShots: new Set(),
  dealt: new Map(),
  peerDealt: new Map(),
  counted: new Set(),
  hurtMarks: [],
  losses: {},
  ledger: new Map(),
  names: new Map(),
  nameCount: {},
  feed: [],
  tickets: null,
  stats: { heads: 0, vehicles: 0 },
  kills: 0,
  assists: 0,
  matchScore: 0,
  hitUntil: 0,
  killUntil: 0,
  headUntil: 0,
  feelAt: 0,
  feelRank: 0,
  headOn: null,
  rideQ: null,
  gunQ: null,
  post: null,
  zoom: false,
  melee: false,
  cfg: { sens: 1, ads: 1, invert: false, assist: false },
  P: { jump: false, dodge: false },
  A: {}
});
world.shooter = sh;
sh.popup = t => pops.push(t);
sh.announce = (t, tone) => said.push([t, tone]);
sh.banner = t => banners.push(t);
sh.sfx = sh.hitSound = () => {};
sh.react = () => {};
sh.wrecked = () => {};
sh.nearMiss = sh.shotLanded = sh.flashAt = () => {};
const STOP = new Error('hooked');
Object.defineProperty(sh, 'state', {
  configurable: true,
  get() {
    throw STOP;
  }
});
assert.throws(
  () => sh.tick(1 / 30),
  e => e === STOP
);
delete sh.state;
sh.state = 'alive';
assert(sh.hooked, 'the world hooks are installed');

// Bug 12: a grenade thrown just before the player dies still scores for the player when it lands.
{
  const foes = [unit(rebel, 20, 1), unit(rebel, 22, 1)];
  for (const f of foes) f.health = 1;
  const nade = { from: me, w: { proj: me.weapon.proj, blastR: 50, blastD: 1, blastTiers: 0, blastMax: 50 }, damage: 0, x: 21, y: 0, z: 0 };
  world.onShot(nade);
  assert(nade.own, 'the shot is tagged as the player’s when fired');
  // The thrower dies; the body is let go (died() clears this.body).
  me.dead = true;
  sh.body = null;
  const kills0 = sh.kills;
  world.shotEnds(nade, null);
  assert(foes.every(f => f.dead), 'the blast killed both');
  assert.equal(sh.kills, kills0 + 2, 'both kills are the player’s');
  assert(sh.killUntil > performance.now(), 'with the kill marker');
  const mineRow = sh.ledger.get('me');
  assert(mineRow && mineRow.kills === 2, 'the scoreboard credits "You", not a row named after the corpse');
  assert(![...sh.ledger.keys()].includes(me), 'no ledger row for the corpse');
  assert(sh.feed.slice(-2).every(f => f.a === 'You' && f.mine), 'the kill feed names the player');
  // A bot's grenade from the same corpse-free world is not the player's.
  const bot = unit(trooper, -40, 0),
    other = unit(rebel, 30, 1);
  other.health = 1;
  const botNade = { ...nade, from: bot, own: undefined, x: 30 };
  world.onShot(botNade);
  assert(!botNade.own, 'a bot shot is not tagged');
  world.shotEnds(botNade, null);
  assert(other.dead && sh.kills === kills0 + 2, 'and its kill is not credited to the player');
  // The new body after respawn: an assist left from the old life still counts when the old life's rocket lands.
  me.dead = false;
  sh.body = me;
}

// A peer's rocket fired from a vehicle he has since left still credits him.
{
  const credits = [];
  sh.game.shooterNet = { credit: (p, m) => credits.push([p, m.c]) };
  const car = unit(trooper, -60, 0, 400);
  car.remote = { peer: 5 };
  const target = unit(rebel, 60, 1);
  target.health = 1;
  const rocket = { from: car, w: { proj: me.weapon.proj }, damage: 2, x: 60, y: 0, z: 2 };
  world.onShot(rocket);
  car.remote = null;
  world.shotEnds(rocket, target);
  assert(target.dead, 'the rocket killed');
  assert.deepEqual(credits, [[5, 'kill']], 'the peer who fired it gets the kill');
  sh.game.shooterNet = null;
}

console.log('PASS: shooter hud - owner-tagged grenades and rockets');
process.exit(0);
