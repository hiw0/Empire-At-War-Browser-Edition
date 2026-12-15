import assert from 'node:assert/strict';
globalThis.window ??= globalThis;
// rawmouse.js listens for the setting on window when it loads
globalThis.addEventListener ??= () => {};
globalThis.parent ??= globalThis;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const THREE = await import('three');
const { Shooter } = await import('../public/js/game/shooter.js');
const { ShuttleWaves } = await import('../public/js/game/shuttle.js');
const { SpawnFront, FRONT } = await import('../public/js/game/spawnfront.js');
const { LandWorld } = await import('../public/js/game/land.js');

const type = name => ({
  name,
  categories: () => new Set(),
  bool: () => false,
  has: () => false,
  str: k => (k === 'MovementClass' ? 'Infantry' : ''),
  num: (_, d) => d,
  list: () => []
});
const soldierT = type('Trooper'),
  tankT = type('Tank');
const calls = [];
const world = Object.assign(Object.create(LandWorld.prototype), {
  time: 0,
  wild: 3,
  n: 100,
  squads: [],
  units: [],
  points: [],
  transports: [],
  mods: [],
  shields: [],
  sideMods: null,
  terrain: { size: 4, heights: new Float32Array(16) },
  scene: { remove: () => {} },
  credits: [1000, 1000],
  beaten: new Set(),
  team: [0, 1, 2, 3],
  ally: (a, b) => a === b,
  nearestOpen: (x, y) => ({ x, y }),
  // open ground everywhere for the landing spots (ShuttleWaves.spot), as in test-shooter-shuttle
  isOpen: () => true,
  inPlay: () => true,
  placeZone: () => 0,
  clear: () => true,
  placeWay: () => 0,
  unstamp: () => {},
  order: () => {},
  reaches: () => true,
  reinforce: (side, name, x, y, face, landed, opts) => {
    const c = { side, name, x, y, opts, t: null };
    calls.push(c);
    return Promise.resolve(c.t);
  },
  loseInTransport(u) {
    u.dead = u.gone = true;
    u.inside = null;
    if (u.squad) u.squad.members = u.squad.members.filter(m => m !== u);
  }
});
let nextId = 1;
const unit = (t, x, y, side, extra = {}) => {
  const q = { id: nextId++, side, members: [], native: false },
    u = Object.assign(
      {
        type: t,
        x,
        y,
        z: 0,
        side,
        squad: q,
        dead: false,
        health: 100,
        maxHealth: 100,
        shield: 0,
        hitRadius: 5,
        speed: 30,
        need: 1,
        heading: 0,
        path: [],
        holder: new THREE.Object3D()
      },
      extra
    );
  q.members.push(u);
  world.squads.push(q);
  world.units.push(u);
  return u;
};
const trooper = (x, y, side = 0) => unit(soldierT, x, y, side, { kind: 'INFANTRY', foot: true });
const clear = () => {
  world.units.length = 0;
  world.squads.length = 0;
};

const flashes = [],
  failed = [],
  possessed = [],
  spawned = [];
const sh = Object.assign(Object.create(Shooter.prototype), {
  world,
  cfg: {},
  benchN: 0,
  game: { keys: null, view: { x: 0, y: 0 }, factions: ['EMPIRE', 'REBEL'], shooterNet: null, players: [] },
  crewed: new Set(),
  heroRides: new WeakSet(),
  bots: new Map(),
  kept: new Set(),
  remotes: new Map(),
  lastOf: new Map(),
  teams: [],
  squadSpots: new Map(),
  options: [],
  optionsAt: [],
  noFootClass: [],
  spawningN: [],
  carsComing: [],
  respawns: [],
  light: () => false,
  body: null,
  P: {},
  twist: {},
  spawning: 0,
  deploying: null,
  me: 0,
  state: 'dead',
  readyAt: 0,
  tickets: [50, 50],
  panel: { style: {} },
  lock: () => {},
  flash: t => flashes.push(t),
  refreshDeploy: () => {},
  heroUnlocked: () => true,
  roleOf: () => 'trooper',
  probe: () => {},
  home: () => null,
  hq: () => null,
  reachOfClass: () => 999,
  boardFailed: shot => failed.push(shot),
  possess(q, u) {
    possessed.push(u);
    this.body = u;
    this.state = 'alive';
  },
  spawnClassRaw: async (c, o, face, side) => {
    spawned.push(o);
    return trooper(o.x, o.y, side).squad;
  }
});
sh.waves = new ShuttleWaves(sh);
sh.front = new SpawnFront(sh);
const padA = { x: 100, y: 100, reinforce: true, side: 0 },
  padB = { x: 900, y: 100, reinforce: true, side: 0 };
sh.points = () => [padA, padB];
const tick = () => new Promise(r => setTimeout(r, 0));

// Bug 18: a player shuttle deploy from a conquest pool holds a life from the moment it is queued.
{
  const pool = { gid: 7, side: 0, type: soldierT, units: [soldierT], lives: 1, size: 4, alive: 0, pending: 0 };
  sh.conquest = { ready: true, pools: new Map([[7, pool]]), byUnit: new Map() };
  const card = sh.conquestClasses(0)[0];
  assert.equal(card.spare, 1, 'one life left in the company');
  Object.assign(sh, { pick: card, from: padB, state: 'dead' });
  await sh.deploy();
  assert(sh.waves.waiting(0, 'me'), 'the player boards a shuttle');
  assert.equal(pool.pending, 1, 'and the life is held while the shuttle is on its way');
  assert.equal(sh.conquestClasses(0).length, 0, 'so the company has none to spare');
  assert.equal(sh.respawnOne(0), false, 'and no bot can field a soldier on the same life');
  // The shuttle lands (no craft model: the soldiers are made where it would land).
  assert.equal(sh.waves.flights.size, 1);
  await calls.at(-1).opts.cargo(null);
  assert.equal(possessed.length, 1, 'the player gets his soldier');
  assert.equal(pool.pending, 0, 'the hold ends once he is made');
  assert.equal(pool.alive, 1, 'and he counts as alive instead');
  assert.equal(sh.conquestClasses(0).length, 0, 'still no second soldier on the one life');

  // Shot down before landing: the life comes back.
  Object.assign(pool, { lives: 3, alive: 1, pending: 0 });
  Object.assign(sh, { state: 'dead', body: null, pick: sh.conquestClasses(0)[0] });
  await sh.deploy();
  assert.equal(pool.pending, 1);
  calls.at(-1).opts.onLost();
  assert.equal(pool.pending, 0, 'a shuttle lost on the way gives the life back');
  assert.equal(failed.length, 1, 'and the player hears his deploy failed');
  sh.waves.endRoom();

  // None to spare (a bot's spawn holds the last one): the deploy is refused.
  Object.assign(pool, { lives: 2, alive: 1, pending: 1 });
  sh.waves.flights.clear();
  const n = calls.length;
  await sh.deploy();
  assert.equal(calls.length, n, 'no shuttle for a company with no life to spare');
  assert(!sh.waves.waiting(0, 'me'));
  assert.match(flashes.at(-1), /No reinforcements/);
  pool.pending = 0;
  sh.conquest = null;
}

// Bug 20: "spawn with squad N" lands next to the squad leader even with shuttles on.
{
  clear();
  sh.waves.flights.clear();
  sh.waves.endRoom();
  const lead = trooper(2000, 2000),
    S = { squad: { lead }, n: 1, x: 2000, y: 2000 },
    c = { unit: soldierT, company: soldierT, cost: 0, foot: true };
  Object.assign(sh, { pick: c, from: S, state: 'dead', body: null });
  spawned.length = 0;
  const n = calls.length;
  await sh.deploy();
  assert.equal(calls.length, n, 'no shuttle is sent');
  assert(!sh.waves.waiting(0, 'me'));
  assert.equal(spawned.length, 1);
  assert(Math.hypot(spawned[0].x - 2000, spawned[0].y - 2000) <= 45, 'the soldier is made beside the leader, not at a post');
  assert.equal(sh.body.squad.members[0], sh.body);
}

// Bug 21: a shuttle shot down while the riders are still in its bay.
{
  clear();
  sh.waves = new ShuttleWaves(sh);
  failed.length = 0;
  possessed.length = 0;
  Object.assign(sh, { state: 'dead', body: null });
  const W = sh.waves,
    craft = { dead: false },
    t = { craft, inst: null, x: 900, y: 100, holder: new THREE.Object3D() };
  let peerGot;
  W.add({ side: 0, who: 'me', cls: {}, unit: soldierT, company: soldierT, point: padB });
  W.add({ side: 0, who: 5, cls: {}, unit: soldierT, company: soldierT, point: padB, resolve: u => (peerGot = u) });
  const F = W.flights.get(1);
  assert.equal(F.load.length, 2, 'the player and a peer share the shuttle');
  F.t = t;
  await calls.at(-1).opts.cargo(t);
  assert.equal(F.inside.size, 2, 'both wait in the bay');
  const riders = [...F.inside.values()];
  craft.dead = true;
  W.step();
  assert(
    riders.every(u => u.dead),
    'the riders go down with the craft'
  );
  assert.equal(F.inside.size, 0);
  assert.equal(peerGot, null, "the peer's deploy is answered: no body");
  assert.deepEqual(failed, [true], 'the player is told he was shot down, and his deploy comes back');
  assert(!W.inRoom(), 'and is out of the bay');
  assert(!W.flights.has(F.key), 'the flight is over');
  world.time += 30;
  W.step();
  assert.equal(possessed.length, 0, 'no force-out later pulls him into a body at the wreck');

  // The frame saw the wreck first and already sent the player back: he is not told twice.
  W.add({ side: 0, who: 'me', cls: {}, unit: soldierT, company: soldierT, point: padB });
  const F2 = [...W.flights.values()].find(f => f !== F && f.load.some(e => e.who === 'me')),
    craft2 = { dead: false };
  F2.t = { craft: craft2, inst: null, x: 900, y: 100, holder: new THREE.Object3D() };
  await calls.at(-1).opts.cargo(F2.t);
  craft2.dead = true;
  W.endRoom();
  sh.boardFailed(true);
  W.step();
  assert.equal(failed.length, 2, 'one message for one lost shuttle');
  assert(F2.inside.size === 0 && !W.flights.has(F2.key));

  // A rider walked out after the player had already got a body some other way fights on as a bot.
  const me = trooper(0, 0),
    late = trooper(0, 0);
  late.squad.noAI = true;
  Object.assign(sh, { state: 'alive', body: me });
  W.out({ who: 'me' }, late, null);
  assert.equal(late.squad.noAI, false, 'not left standing with his AI off');
  assert.equal(sh.body, me);
}

// Bug 22: a vehicle still inside its shuttle cannot be entered or crewed.
{
  clear();
  const craft = { dead: false },
    v = unit(tankT, 10, 0, 0, { kind: 'VEHICLE', hitRadius: 10, inside: craft });
  v.squad.crew = { in: null, claim: null, gunner: null, gunClaim: null, guns: false };
  sh.crewed.clear();
  sh.crewed.add(v.squad);
  const me = trooper(0, 0),
    bot = trooper(40, 0);
  let drove = 0;
  Object.assign(sh, { body: me, state: 'alive', netClient: false, rideQ: null, drive: () => drove++, footless: () => false });
  sh.enter();
  assert.equal(drove, 0, 'the player cannot get into a vehicle still in the bay');
  sh.claimCrews();
  assert.equal(v.squad.crew.claim, null, 'no bot is sent to crew it');
  assert.equal(bot.squad.noAI, undefined);
  assert.equal(sh.rides().length, 0, 'it is not offered as a ride on the deploy screen');
  const peer = trooper(5, 0);
  peer.remote = { peer: 3, s: [] };
  sh.remotes.set(3, peer);
  assert.equal(sh.remoteEnter(3, v), false, 'a peer cannot board it either');
  v.inside = null;
  sh.enter();
  assert.equal(drove, 1, 'once it has rolled out it is a ride');
  delete sh.drive;
  sh.crewed.clear();
  sh.remotes.clear();
}

// Improvement 11: spawn near the fight, not on top of the enemy.
{
  clear();
  world.time = 100;
  sh.front = new SpawnFront(sh);
  const home = { x: 0, y: 0, reinforce: true, side: 0, home: true },
    mid = { x: 1000, y: 0, reinforce: true, side: 0 },
    hot = { x: 1600, y: 0, reinforce: true, side: 0 },
    enemyPost = { x: 2400, y: 0, reinforce: true, side: 1 };
  world.points = [mid, hot, enemyPost];
  // No fight yet: the posts the side does not hold are where it is going.
  let spots = [home, mid, hot];
  assert.equal(sh.front.choose(0, spots), hot, 'with no fight, the post nearest the objective');
  // A fight: our soldiers at 1300 against foes, one foe camping right next to the forward post.
  world.time += 2;
  trooper(1300, 50, 0);
  trooper(1350, -40, 0);
  trooper(1650, 300, 1);
  trooper(1620, 20, 1);
  assert.equal(sh.front.contested(0, hot), true, 'a foe beside a post contests it');
  assert.equal(sh.front.contested(0, mid), false);
  assert.equal(sh.front.contested(0, home), false);
  // The maps only ring a post for foes the player may know about; the bots' choice still weighs every foe.
  assert.equal(
    sh.front.contested(0, hot, () => false),
    false,
    'a foe the radar keeps dark lights no ring'
  );
  assert.equal(
    sh.front.contested(0, hot, e => !e.cloaked),
    true
  );
  assert.equal(sh.front.choose(0, spots), mid, 'the default is the nearest post to the fight that is not under the enemy');
  const rnd = Math.random;
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    Math.random = () => i / 40;
    seen.add(sh.front.pick(0, spots));
  }
  Math.random = rnd;
  assert(!seen.has(hot), 'bots never land on the post the enemy stands on');
  assert(!seen.has(home), 'nor trickle in at home, far behind the line');
  // The highlight stays put unless another point is clearly better.
  const near = { x: 1050, y: 0, reinforce: true, side: 0 };
  assert.equal(sh.front.choose(0, [mid, near], mid), mid, 'a slightly better point does not steal the default');
  assert.equal(sh.front.choose(0, [home, mid], home), mid, 'a much better one does');
  // Every post contested: the least bad is still chosen.
  world.time += 2;
  trooper(20, 20, 1);
  trooper(1000, 30, 1);
  assert(sh.front.choose(0, spots), 'some point is always chosen');

  // Bots respawn at the front: directly, and by shuttle.
  clear();
  world.time += 2;
  trooper(1300, 50, 0);
  trooper(1650, 300, 1);
  trooper(1620, 20, 1);
  sh.points = () => spots;
  const made = [];
  Object.assign(sh, {
    conquest: null,
    classes: () => [{ unit: soldierT, company: soldierT, units: [soldierT], foot: true, cost: 0 }],
    spawnKept: (name, x, y, face, side) => {
      made.push({ x, y });
      return Promise.resolve(trooper(x, y, side).squad);
    },
    single: q => q,
    optionsAt: [],
    noFootClass: [],
    spawningN: []
  });
  sh.cfg.shuttle = false;
  for (let i = 0; i < 6; i++) assert.equal(sh.respawnOne(0), true);
  await tick();
  assert(
    made.every(o => Math.hypot(o.x - mid.x, o.y - mid.y) < 100),
    'without shuttles, bots come in at the post by the fight: ' + JSON.stringify(made)
  );
  const fresh = world.units.filter(u => made.some(o => o.x === u.x && o.y === u.y));
  assert(fresh.length && fresh.every(u => sh.front.safe(u)), 'and are protected on arrival');
  sh.cfg.shuttle = true;
  sh.waves = new ShuttleWaves(sh);
  calls.length = 0;
  for (let i = 0; i < 4; i++) sh.respawnOne(0);
  world.time = sh.waves.next[0];
  sh.waves.step();
  assert(calls.length >= 1);
  assert(
    calls.every(c => Math.hypot(c.x - mid.x, c.y - mid.y) <= 400),
    'and a wave of bot shuttles flies to it too: ' + calls.map(c => [c.x, c.y])
  );
  sh.points = () => [padA, padB];
}

// Spawn protection: no damage for a moment, firing ends it, and it never cuts a longer invulnerability short.
{
  clear();
  world.time = 500;
  const u = trooper(0, 0);
  sh.front.protect(u);
  assert(sh.front.safe(u));
  world.hurt(u, 40, null);
  assert.equal(u.health, 100, 'a protected soldier takes no damage');
  sh.shotFired({ from: u, w: {}, damage: 10 });
  assert(!sh.front.safe(u), 'firing ends the protection at once');
  world.hurt(u, 40, null);
  assert.equal(u.health, 60, 'and he can be hurt again');
  const v = trooper(0, 0);
  sh.front.protect(v);
  world.time += FRONT.safe + 0.1;
  assert(!sh.front.safe(v), 'it runs out by itself after a few seconds');
  world.hurt(v, 40, null);
  assert.equal(v.health, 60);
  const k = trooper(0, 0);
  k.invulnUntil = world.time + 60;
  sh.front.protect(k);
  sh.front.protect(k);
  sh.front.fired(k);
  assert.equal(k.invulnUntil, world.time + 60, 'an ability shield outlasting the spawn protection is kept');
  const j = trooper(0, 0);
  sh.front.protect(j);
  sh.front.protect(j);
  sh.front.fired(j);
  world.hurt(j, 40, null);
  assert.equal(j.health, 60, 'protecting twice (landing, then possess) still ends on the first shot');

  // A peer's fresh soldier is protected on the host, a hero taken over where he stands is not.
  const c = { unit: soldierT, company: { name: 'Troopers' }, cost: 0, foot: true },
    hq = trooper(300, 0).squad,
    hc = { unit: soldierT, company: { name: 'Hero' }, cost: 0, hero: hq };
  Object.assign(sh, { classes: () => [c, hc], peerSide: () => 0, rapid: () => {}, tickets: null });
  sh.cfg.shuttle = false;
  const p = await sh.remoteDeploy(8, 'Troopers', 100, 100);
  assert(p && sh.front.safe(p), "a peer's new soldier gets the same protection");
  const h = await sh.remoteDeploy(9, 'Hero', 300, 0);
  assert(h && !sh.front.safe(h), 'a hero taken over mid-fight does not');
}

// Bug 21, late riders: the craft is shot down while the riders are still being made. The flight is over by
// then, so each one made afterwards goes down with it instead of waiting in the bay of a flight nobody steps.
{
  clear();
  sh.waves = new ShuttleWaves(sh);
  failed.length = 0;
  possessed.length = 0;
  Object.assign(sh, { state: 'dead', body: null, classes: () => [{ unit: soldierT, company: soldierT, foot: true, cost: 0 }] });
  const W = sh.waves,
    craft = { dead: false },
    t = { craft, inst: null, x: 900, y: 100, holder: new THREE.Object3D() },
    raw = sh.spawnClassRaw,
    made = [];
  let open = null,
    peerGot = 'none',
    botGot = 'none';
  sh.spawnClassRaw = (c, o, face, side) =>
    new Promise(r => {
      const go = () => {
        const q = trooper(o.x, o.y, side).squad;
        made.push(q.members[0]);
        r(q);
      };
      if (open === null) open = go;
      else go();
    });
  W.add({ side: 0, who: 'me', cls: {}, unit: soldierT, company: soldierT, point: padB });
  W.add({ side: 0, who: 5, cls: {}, unit: soldierT, company: soldierT, point: padB, resolve: u => (peerGot = u) });
  const F = [...W.flights.values()][0];
  W.seat(F, { side: 0, who: 'bot', unit: soldierT, company: soldierT, done: q => (botGot = q) });
  assert.equal(F.load.length, 3, 'the player, a peer and a bot share the shuttle');
  F.t = t;
  const going = calls.at(-1).opts.cargo(t);
  await tick();
  assert(open, "the player's soldier is still being made");
  craft.dead = true;
  W.step();
  assert(!W.flights.has(F.key), 'the empty flight of a downed craft is over');
  open();
  const list = await going;
  assert.deepEqual(list, [], 'no bot is handed back to sit in the wreck');
  const bot = world.units.find(u => u !== made[0] && u !== made[1]);
  assert(made.length === 2 && made.every(u => u.dead && !u.inside), 'the player and the peer made after the crash go down with it');
  assert(bot && bot.dead, 'and so does the bot');
  assert.equal(F.inside.size, 0, 'nobody is left in the bay of a flight nobody steps');
  assert.equal(peerGot, null, "the peer's deploy is answered: no body");
  assert(botGot !== 'none', "the bot's spawn is settled");
  assert.deepEqual(failed, [true], 'the player is told he was shot down');
  assert(!W.inRoom());
  assert.equal(possessed.length, 0);
  sh.spawnClassRaw = raw;
}

// Bug 22, peers: Enter beside a shuttle with a vehicle in its bay takes the free vehicle next to it, as on the host.
{
  clear();
  sh.crewed.clear();
  sh.remotes.clear();
  const crew = () => ({ in: null, claim: null, gunner: null, gunClaim: null, guns: false }),
    bay = unit(tankT, 10, 0, 0, { kind: 'VEHICLE', hitRadius: 10, inside: { dead: false } }),
    free = unit(tankT, 40, 0, 0, { kind: 'VEHICLE', hitRadius: 10 });
  bay.squad.crew = crew();
  free.squad.crew = crew();
  sh.crewed.add(bay.squad);
  sh.crewed.add(free.squad);
  const peer = trooper(5, 0);
  peer.remote = { peer: 3, s: [] };
  sh.remotes.set(3, peer);
  const got = sh.remoteSeat(3);
  assert.equal(got && got.id, free, 'the peer gets into the free vehicle, not the one in the bay');
  assert.equal(bay.squad.crew.in, null);
  // and the bay vehicle is not offered to clients as a ride
  sh.game.shooterNet = { idOf: v => v.squad.id };
  free.squad.crew.in = null;
  const ids = sh.freeRideIds();
  assert.deepEqual(ids[0], [free.squad.id], 'only the vehicle on the ground is a ride: ' + JSON.stringify(ids));
  sh.game.shooterNet = null;
  sh.crewed.clear();
  sh.remotes.clear();
}

// Spawn protection ends on getting into a vehicle (a light vehicle's crew dies with it) and on an ability that
// goes off, not only on a shot; a failed cast keeps it.
{
  clear();
  world.time = 900;
  const u = trooper(0, 0);
  sh.front.protect(u);
  sh.castAs(u, () => 'Recharging (3s)');
  assert(sh.front.safe(u), 'an ability that did not go off keeps the protection');
  sh.castAs(u, () => true);
  assert(!sh.front.safe(u), 'one that did ends it');
  const d = trooper(0, 0),
    g = trooper(0, 0),
    v = unit(tankT, 0, 0, 0, { kind: 'VEHICLE', hitRadius: 10 });
  v.squad.crew = { in: null, claim: null, gunner: null, gunClaim: null, guns: true };
  sh.front.protect(d);
  sh.front.protect(g);
  sh.board(d, v.squad);
  sh.seat(g, v.squad);
  assert(!sh.front.safe(d) && !sh.front.safe(g), 'getting in ends it, for the driver and the gunner');
  d.inside = undefined;
  world.hurt(d, 40, null);
  assert.equal(d.health, 60, 'so the hit that kills the crew of a wrecked light vehicle lands');
  // The player manning a gun seat himself (takeGun, not seat) gives it up too.
  const me = trooper(0, 0),
    v2 = unit(tankT, 0, 0, 0, { kind: 'VEHICLE', hitRadius: 10 });
  v2.squad.crew = { in: null, claim: null, gunner: null, gunClaim: null, guns: true };
  const keep = { body: sh.body, gunQ: sh.gunQ, note: sh.note };
  sh.body = me;
  sh.note = () => {};
  sh.front.protect(me);
  sh.takeGun(v2.squad);
  assert(!sh.front.safe(me), "the player's own gun seat ends it");
  sh.body = keep.body;
  sh.gunQ = keep.gunQ;
  sh.note = keep.note;
}

// A conquest life is held for a deploy from the deploy screen of a peer, and spent by a ride's soldier.
{
  clear();
  sh.waves = new ShuttleWaves(sh);
  const pool = { gid: 9, side: 0, type: soldierT, units: [soldierT], lives: 2, size: 4, alive: 1, pending: 1 },
    card = { unit: soldierT, company: type('Pool'), units: [soldierT], foot: true, cost: 0, gid: 9 };
  sh.conquest = { ready: true, pools: new Map([[9, pool]]), byUnit: new Map() };
  Object.assign(sh, { classes: () => [card], tickets: null });
  sh.cfg.shuttle = false;
  assert.equal(await sh.remoteDeploy(11, 'Pool', 100, 100), null, 'no life to spare: no direct deploy for a peer');
  sh.cfg.shuttle = true;
  assert.equal(await sh.remoteDeploy(11, 'Pool', 100, 100), null, 'nor a shuttle seat');
  pool.pending = 0;
  let done = false;
  sh.remoteDeploy(12, 'Pool', 100, 100).then(() => (done = true));
  await tick();
  assert.equal(pool.pending, 1, "a peer's shuttle seat holds the last life");
  const F = [...sh.waves.flights.values()].find(f => f.load.some(e => e.who === 12));
  sh.waves.lose(F.load.find(e => e.who === 12));
  await tick();
  assert(done && pool.pending === 0, 'and gives it back when he never lands');

  // A ride's soldier from a conquest company counts against it; with no life to spare a crewman drives instead.
  const v = unit(tankT, 0, 0, 0, { kind: 'VEHICLE', hitRadius: 10 });
  v.squad.crew = { in: null, claim: null, gunner: null, gunClaim: null, guns: false };
  pool.alive = 0;
  const r = await sh.rideBody(v.squad, 0, card);
  assert(r && sh.conquest.byUnit.get(r) === 9, "the ride's soldier is one of the company's");
  assert.equal(pool.alive, 1);
  assert.equal(pool.pending, 0);
  pool.alive = 2;
  const c2 = await sh.rideBody(v.squad, 0, card);
  assert(c2 && !sh.conquest.byUnit.has(c2), 'a company with no life left sends a plain crewman');
  assert.equal(pool.alive, 2, 'who costs it nothing');
  assert.equal(pool.pending, 0);
  sh.conquest = null;
}

// The front: enemy gun emplacements contest a post, and bot vehicles land by the fight like the soldiers.
{
  clear();
  world.time += 5;
  const mid = { x: 1000, y: 0, reinforce: true, side: 0 },
    hot = { x: 1600, y: 0, reinforce: true, side: 0 },
    far = { x: 0, y: 0, reinforce: true, side: 0 },
    spots = [far, mid, hot];
  world.points = [mid, hot, { x: 2400, y: 0, reinforce: true, side: 1 }];
  trooper(1300, 50, 0);
  trooper(1650, 300, 1);
  trooper(1620, 20, 1);
  unit(type('Turret'), 1050, 80, 1, { structure: true, speed: 0, weapon: {} });
  assert(sh.front.contested(0, mid), 'an enemy turret beside a post contests it');
  assert.equal(sh.front.choose(0, spots), far, 'and a post under its guns is not the default');
  world.units.pop();
  world.time += 2;
  assert(!sh.front.contested(0, mid));
  sh.points = () => spots;
  sh.waves = new ShuttleWaves(sh);
  calls.length = 0;
  for (let i = 0; i < 3; i++) sh.waves.add({ side: 0, who: 'bot', unit: tankT, company: tankT, car: true, done: () => {} });
  world.time = sh.waves.next[0];
  sh.waves.step();
  assert(calls.length >= 1);
  assert(
    calls.every(c => Math.hypot(c.x - mid.x, c.y - mid.y) <= 400),
    'bot vehicle drops fly to the post by the fight too: ' + calls.map(c => [c.x, c.y])
  );
  sh.points = () => [padA, padB];
}

console.log(
  'PASS: shooter spawn - conquest life held by a shuttle deploy, a peer deploy and a ride, squad spawn beside the leader, riders lost with a downed shuttle (in the bay or still being made), no boarding a vehicle in the bay (host or peer), front-aware spawn points for soldiers and vehicles, contested posts (turrets too), spawn protection ending on a shot, an ability, boarding or a gun seat, contested rings only for foes the player may know about'
);
process.exit(0);
