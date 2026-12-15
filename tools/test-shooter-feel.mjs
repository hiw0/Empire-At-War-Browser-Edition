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
const { landAbilities, tickAbilities } = await import('../public/js/game/landabilities.js');

const trooper = db.type('Stormtrooper') || db.type('Imperial_Stormtrooper'),
  rebel = db.type('Rebel_Trooper') || trooper,
  tank = db.type('T2B_Tank');
assert(trooper && rebel && tank);

const world = Object.assign(Object.create(LandWorld.prototype), {
  time: 0,
  wild: 3,
  shots: [],
  units: [],
  team: [0, 1, 2, 3],
  factions: [],
  points: [],
  terrain: { size: 2, heights: new Float32Array(4), padTop: null }
});
// The base damage step the Battlefront wrapper sits on: FOOT_TAKEN, shields, invulnerability and death like LandWorld.hurt.
world.hurt = function (u, amount, from, how) {
  if (u.dead || u.invulnUntil > this.time) return;
  // a Battlefront soldier-on-soldier hit arrives already fixed (fixedHit), as LandWorld.hurt takes it
  if (how !== 'fixed') amount *= this.shooter.footTaken(u);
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
    need: 1,
    holder: { position: { set() {} }, rotation: {} }
  };
  u.squad = { members: [u], native: false };
  u.weapon = { proj: db.type(type.list('Projectile_Types')[0]), damage: 2, cooldown: 0, reach: 20 };
  world.units.push(u);
  return u;
};
const me = unit(trooper, 0, 0);

const played = [],
  synth = [],
  pops = [];
const sh = Object.assign(Object.create(Shooter.prototype), {
  world,
  game: { audio: { ctx: {}, master: null, play: n => (played.push(n), true) } },
  body: me,
  me: 0,
  role: 'soldier',
  hooked: false,
  padsDone: true,
  raw: false,
  // a company spawner's squads to drop once their soldiers are out (tick)
  spent: new Set(),
  pendingDummies: [],
  heroRides: new WeakSet(),
  dummyOf: new Map(),
  // no damage numbers over hits: they need the HUD's DOM
  cfg: { dmgNumbers: false },
  vstate: new Map(),
  teamOf: new Map(),
  bots: new Map(),
  offsets: new Map(),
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
  tickets: null,
  stats: { heads: 0, vehicles: 0 },
  kills: 0,
  assists: 0,
  matchScore: 0,
  pain: 0,
  hitUntil: 0,
  killUntil: 0,
  headUntil: 0,
  feelAt: 0,
  feelRank: 0,
  headOn: null,
  rideQ: null,
  gunQ: null,
  kickDebt: 0,
  pitch: 0,
  zoom: false,
  melee: false,
  twist: { kick: 0 },
  gun: { kind: 'ammo', kick: 0.05, ammo: 30 },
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
sh.sfx = k => synth.push(k);
sh.popup = t => pops.push(t);
sh.react = () => {};
sh.logKill = () => {};
sh.wrecked = () => {};
sh.nearMiss = sh.shotLanded = sh.flashAt = sh.hitFx = () => {};
// tick() installs the world hooks first; stop it there, the rest is the whole match loop.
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
assert(sh.hooked && world.hurt !== LandWorld.prototype.hurt, 'the hurt wrapper is installed');

const fresh = () => {
  played.length = synth.length = pops.length = 0;
  sh.hitUntil = sh.killUntil = sh.headUntil = sh.feelAt = sh.feelRank = 0;
  sh.hitAt = -Infinity;
};
const now = () => performance.now();
const hitEv = ['SHOOTER_HIT_SFX', 'GUI_HIGHLIGHT_MOUSE_OVER'].find(n => db.sfx.has(n)),
  killEv = ['SHOOTER_KILL_SFX', 'GUI_COMMON_DIALOG_BUTTON_HILIGHT'].find(n => db.sfx.has(n)),
  headEv = ['SHOOTER_HEADSHOT_SFX', 'GUI_TEXT_SFX'].find(n => db.sfx.has(n));
assert(hitEv && killEv && headEv, 'the stock GUI clicks are found in the game data');

// Melee: a lightsaber strike lands through shotEnds like a bolt, with no impact() marker on the host.
const foe = unit(rebel, 10, 1);
const swing = { from: me, w: { proj: me.weapon.proj }, damage: 2, x: 10, y: 0, z: 2 };
fresh();
world.shotEnds(swing, foe);
assert(!foe.dead && foe.health < 48, 'the strike hurt the foe');
assert(sh.hitUntil > now() && !(sh.killUntil > now()), 'a melee hit shows the hit marker');
assert.deepEqual(played, [hitEv], 'and plays the hit click once');

// A hit that takes nothing (invulnerable target) gives no marker and no sound.
fresh();
foe.invulnUntil = 99;
world.shotEnds({ ...swing }, foe);
foe.invulnUntil = 0;
assert(!(sh.hitUntil > now()) && !played.length && !synth.length, 'a rejected hit shows nothing');

// Splash: a grenade blast hurting three troopers is one hit sound, and their markers show.
const near = [unit(rebel, 20, 1), unit(rebel, 22, 1), unit(rebel, 24, 1, 400)];
fresh();
const nade = { from: me, w: { proj: me.weapon.proj, blastR: 50, blastD: 1, blastTiers: 0, blastMax: 50 }, damage: 0, x: 22, y: 0, z: 0 };
world.shotEnds(nade, null);
assert(
  near.every(u => u.health < u.maxHealth),
  'the blast hurt everyone near'
);
assert(sh.hitUntil > now(), 'splash damage shows the hit marker');
assert.equal(played.filter(n => n === hitEv).length, 1, 'one sound for the whole blast: ' + played);

// Kill marker and sound: the splash that kills is a kill, not a hit, with the kill click and thump.
fresh();
near[0].health = near[1].health = 1;
world.shotEnds({ ...nade }, null);
assert(near[0].dead && near[1].dead && !near[2].dead);
assert(sh.killUntil > now() && !(sh.headUntil > now()), 'a splash kill shows the kill marker');
assert(
  played.filter(n => n === killEv).length === 1 && played.at(-1) === killEv,
  'a double kill plays the kill click once, and the hits after it in the blast stay quiet: ' + played
);
assert(synth.includes('kill') && !synth.includes('ping'), 'and the kill thump');
assert.equal(pops.filter(p => p.startsWith('KILL')).length, 2, 'both kills are credited');

// Headshots: a head hit that does not kill is a plain hit and counts nothing (bug 13).
const tough = unit(rebel, 12, 1, 400);
const head = { from: me, w: { proj: me.weapon.proj }, damage: 2, x: 12, y: 0, z: 9 };
fresh();
world.shotEnds({ ...head }, tough);
assert(!tough.dead && sh.stats.heads === 0 && !(sh.headUntil > now()), 'a head hit without a kill is no headshot');
// A player's bolt into a soldier is fixed (fixedHit): a tenth of his health (FOOT_HIT), times HEAD and PLAYER_EDGE.
assert(Math.abs(tough.health - (400 - (400 / 10) * 1.5 * 1.15)) < 1e-9, 'it still does head damage: ' + tough.health);
// A body-shot kill right after a head hit is a plain kill.
fresh();
tough.health = 1;
world.shotEnds({ ...head, z: 2 }, tough);
assert(tough.dead && sh.stats.heads === 0 && pops.at(-1).startsWith('KILL'), 'a body-shot kill after a head hit is a KILL: ' + pops);
// A killing head hit is a headshot: counted, gold marker, headshot click.
const last = unit(rebel, 14, 1);
fresh();
last.health = 1;
world.shotEnds({ ...head, x: 14 }, last);
assert(last.dead && sh.stats.heads === 1 && pops.at(-1).startsWith('HEADSHOT'), 'a killing head hit is a HEADSHOT');
assert(sh.headUntil > now() && sh.killUntil > now(), 'with the headshot marker');
assert.deepEqual(played, [killEv, headEv], 'the headshot plays the kill click plus the headshot click');
// A plain kill right after it is red again: the gold marker belongs to the headshot alone.
const next = unit(rebel, 15, 1);
next.health = 1;
world.shotEnds({ ...head, x: 15, z: 2 }, next);
assert(next.dead && sh.killUntil > now() && !(sh.headUntil > now()), 'a body-shot kill after a headshot shows the kill marker, not gold');

// A remote peer's killing headshot is credited as one on the host.
const credits = [];
sh.game.shooterNet = { credit: (peer, m) => credits.push([peer, m]) };
const peerBody = unit(trooper, -10, 0);
peerBody.remote = { peer: 7 };
const victim = unit(rebel, 16, 1);
victim.health = 1;
world.shotEnds({ from: peerBody, w: { proj: me.weapon.proj }, damage: 2, x: 16, y: 0, z: 9 }, victim);
assert.deepEqual(
  credits.map(([p, m]) => [p, m.c, m.head]),
  [[7, 'kill', 1]],
  "the peer's headshot kill goes out as a headshot"
);
// A peer's world does no damage: the host confirms the hits it really dealt, one per beat.
const peerFoe = unit(rebel, 18, 1, 400);
credits.length = 0;
world.shotEnds({ from: peerBody, w: { proj: me.weapon.proj }, damage: 2, x: 18, y: 0, z: 2 }, peerFoe);
world.shotEnds({ from: peerBody, w: { proj: me.weapon.proj }, damage: 2, x: 18, y: 0, z: 2 }, peerFoe);
peerFoe.invulnUntil = 99;
sh.peerFeelAt.clear();
world.shotEnds({ from: peerBody, w: { proj: me.weapon.proj }, damage: 2, x: 18, y: 0, z: 2 }, peerFoe);
peerFoe.invulnUntil = 0;
assert.deepEqual(
  credits.map(([p, m]) => [p, m.c]),
  [[7, 'hit']],
  "a peer's landed bolts are confirmed once per beat, and a rejected one not at all"
);
sh.game.shooterNet = null;

// Damage that ticks every step (a flamethrower slice): one marker and one tick per beat, not one per frame.
const burnt = unit(rebel, 30, 1, 400);
fresh();
world.hurt(burnt, 0.5, me, '', null);
const firstMark = sh.hitUntil;
for (let i = 0; i < 20; i++) world.hurt(burnt, 0.5, me, '', null);
assert(firstMark > now() && sh.hitUntil === firstMark, 'the marker is not re-armed (and re-popped) every frame');
assert.deepEqual(played, [hitEv], 'and the hit click plays once: ' + played);
sh.hitAt -= 200;
sh.feelAt = 0;
world.hurt(burnt, 0.5, me, '', null);
assert(sh.hitUntil > firstMark && played.length === 2, 'the next beat marks again');
burnt.health = 0.2;
world.hurt(burnt, 0.5, me, '', null);
assert(burnt.dead && sh.killUntil > now() && played.at(-1) === killEv, 'and the burn that kills always shows the kill');

// Abilities: Vader's Force Push and Force Crush hurt with no source; the caster is known from castAs.
const vaderType = db.type('Darth_Vader');
assert(vaderType, 'Darth_Vader is in the game data');
const defs = landAbilities(vaderType);
assert(defs.some(d => d.kind === 'FORCE_WHIRLWIND') && defs.some(d => d.kind === 'FORCE_TELEKINESIS'));
Object.assign(world, {
  effects: [],
  beams: [],
  pings: [],
  squads: [],
  campaign: null,
  marketOf: () => null,
  combatFactor: () => 1,
  cast: () => {},
  stop: () => {}
});
const vader = unit(vaderType, 1000, 0, 2000),
  vq = vader.squad;
vader.abilityKinds = new Set(defs.map(d => d.kind));
Object.assign(vq, {
  side: 0,
  abilities: defs.map(def => ({ def, cooldown: 0, active: false, left: 0 })),
  abilityState(k) {
    return this.abilities.find(st => st.def.kind === k) || null;
  }
});
const why = [];
sh.flash = t => why.push(t);
sh.body = vader;
const pushed = [unit(rebel, 1020, 1), unit(rebel, 990, 1)];
fresh();
const kills0 = sh.kills;
sh.ability(defs.findIndex(d => d.kind === 'FORCE_WHIRLWIND'));
assert(!why.length && world.effects.length, 'Force Push is cast: ' + why);
assert(!sh.castBy, 'castBy holds only while the cast runs');
for (let i = 0; i < 4; i++) tickAbilities(world, 0.4);
assert(
  pushed.every(u => u.dead),
  'Force Push killed the troopers in reach'
);
assert(
  sh.kills === kills0 + 2 && sh.killUntil > now() && played.includes(killEv),
  'and they are credited to the player with the kill marker and click'
);
const crushed = unit(tank, 1100, 1, 400);
crushed.foot = false;
crushed.kind = 'VEHICLE';
sh.aimHit = crushed;
fresh();
sh.ability(defs.findIndex(d => d.kind === 'FORCE_TELEKINESIS'));
assert(!why.length, 'Force Crush is cast: ' + why);
tickAbilities(world, 0.25);
assert(crushed.health < 400 && !crushed.dead, 'Force Crush hurts the tank');
assert(sh.hitUntil > now() && played.includes(hitEv), 'with the hit marker and click');
for (let i = 0; i < 60 && !crushed.dead; i++) tickAbilities(world, 0.25);
assert(crushed.dead && sh.killUntil > now() && played.at(-1) === killEv, 'and the crush that kills it is a kill');
assert.equal(played.filter(n => n === hitEv).length, 1, 'its ticks within one beat click once: ' + played);
sh.body = me;
sh.aimHit = null;

// Clients do no damage and impact() marks nothing (a deflected bolt still lands there); the host confirms hits.
fresh();
const target = unit(rebel, 40, 1);
sh.netClient = true;
sh.impact({ from: me, struck: target });
assert(!(sh.hitUntil > now()) && !played.length, 'a client does not mark a bolt the host has not confirmed');
sh.netCredit({ c: 'hit' });
assert(sh.hitUntil > now() && played.includes(hitEv), "a client marks the host's hit confirmation");
fresh();
sh.netCredit({ c: 'kill', pts: 100, inf: 1, head: 1 });
assert(sh.headUntil > now() && played.includes(headEv), 'a client headshot credit shows the headshot marker and sound');
sh.netClient = false;

// No sound event in the data: a synthesized tick stands in.
fresh();
sh.feelEv = { hit: '' };
sh.hitFeel('hit');
assert.deepEqual(synth, ['tick'], 'a missing hit event falls back to the synthesized tick');
sh.feelEv = null;

// Pain flash (bug 11): scaled by what the hit really took from the unit that was hit.
const shooterFoe = unit(rebel, 50, 1);
sh.pain = 0;
world.hurt(me, 2, shooterFoe, '', null);
const footLost = (48 - me.health) / 48;
assert(Math.abs(footLost - 0.25) < 1e-9, 'FOOT_TAKEN counts in the loss: ' + footLost);
const footPain = sh.pain;
assert(footPain > 0.3 && footPain < 0.6, 'a blaster bolt on foot is a clear flash: ' + footPain);
sh.pain = 0;
me.invulnUntil = 99;
world.hurt(me, 2, shooterFoe, '', null);
me.invulnUntil = 0;
assert.equal(sh.pain, 0, 'a rejected hit does not flash');
const ride = unit(tank, 0, 0, 100);
ride.foot = false;
ride.kind = 'VEHICLE';
ride.maxShield = ride.shield = 150;
sh.rideQ = ride.squad;
sh.pain = 0;
world.hurt(ride, 2, shooterFoe, '', null);
assert(ride.shield === 148 && sh.pain > 0 && sh.pain < 0.15, 'a 2% hit on the tank is a faint tint, shield loss included: ' + sh.pain);
sh.pain = 0;
world.hurt(ride, 120, shooterFoe, '', null);
assert(sh.pain > footPain, 'a big hit on the tank flashes harder: ' + sh.pain);
sh.rideQ = null;

// Recoil (improvement 3): pulling down against the kick pays the debt, so the recovery never overshoots.
sh.pitch = 0;
sh.kickDebt = 0;
sh.recoil(me, null);
assert(Math.abs(sh.kickDebt - 0.05) < 1e-9 && Math.abs(sh.pitch - 0.05) < 1e-9, 'a shot kicks the view up');
sh.lookPitch(-0.03);
assert(Math.abs(sh.kickDebt - 0.02) < 1e-9, 'the player pulled down 0.03 of it: ' + sh.kickDebt);
sh.pitch -= sh.kickDebt;
sh.kickDebt = 0;
assert(Math.abs(sh.pitch) < 1e-9, 'the recovery returns only the rest, back to where the player aimed: ' + sh.pitch);
sh.recoil(me, null);
sh.lookPitch(-0.2);
assert.equal(sh.kickDebt, 0, 'pulling down past the kick clears the debt');
sh.kickDebt = 0;
sh.recoil(me, null);
sh.lookPitch(0.1);
assert(Math.abs(sh.kickDebt - 0.05) < 1e-9, 'looking up leaves the debt for the recovery');
sh.pitch = 1.34;
sh.kickDebt = 0;
sh.recoil(me, null);
assert(Math.abs(sh.kickDebt - 0.01) < 1e-9, 'a kick clamped at the top owes only what it moved: ' + sh.kickDebt);

// Sprint flag (bug 30): only a real sprint counts.
Object.assign(sh, { third: true, dodgeAt: -9, bloom: 0, spread: 0, lockK: 0, swing: null });
sh.walkable = () => true;
me.pilot = sh.P;
me.dead = false;
me.health = 48;
const P = sh.P,
  dt = 1 / 30;
const step = (o, n = 1) => {
  Object.assign(P, o);
  for (let i = 0; i < n; i++) sh.pilotStep(me, dt);
  return P.sprinting;
};
assert.equal(step({ run: true, f: 1, s: 0, zoom: false, fire: false }), true, 'sprint held running forward sprints');
// Speed ramps up over a few steps (improvement 14), then holds at sprint speed.
step({}, 10);
assert(Math.abs(me.v - 30 * 1.7) < 1e-6, 'at sprint speed: ' + me.v);
assert.equal(step({ run: true, f: -1, s: 0 }), false, 'backpedalling with sprint held is no sprint');
assert.equal(step({ run: true, f: 0, s: 1 }), false, 'strafing with sprint held is no sprint');
assert.equal(step({ run: true, f: 1, s: 0, zoom: true }), false, 'aiming down sights is no sprint');
assert.equal(step({ run: false, f: 1, s: 0, zoom: false }), false, 'walking is no sprint');
sh.walkable = () => false;
assert.equal(step({ run: true, f: 1 }), false, 'running into a wall is no sprint');
sh.walkable = () => true;
// Un-crouch: only a real sprint stands the player up, not backpedalling with sprint held.
sh.yaw = 0;
sh.crouched = true;
step({ run: true, f: -1, s: 0, crouch: true });
sh.footInput(-1, 0, true);
assert(sh.crouched && P.crouch, 'backpedalling with sprint held stays crouched');
// (a few steps: turning round from the backpedal passes through standing still)
step({ run: true, f: 1, s: 0, crouch: true }, 3);
sh.footInput(1, 0, true);
assert(!sh.crouched && !P.crouch, 'a real sprint stands up');
step({ crouch: false });
step({ run: true, f: 0, s: 1 }, 90);
const strafeSpread = sh.spread;
step({ run: true, f: 1, s: 0 }, 90);
assert(sh.spread > strafeSpread * 1.5, 'only the real sprint widens the spread: ' + strafeSpread + ' vs ' + sh.spread);

console.log(
  'PASS: shooter feel - hit/kill/headshot markers and sounds for melee, splash and abilities, host-confirmed client marks, pain flash scaling, recoil compensation, sprint flag'
);
process.exit(0);
