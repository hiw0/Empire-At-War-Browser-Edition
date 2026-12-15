import assert from 'node:assert/strict';
globalThis.window ??= globalThis;
// rawmouse.js listens for the setting on window when it loads
globalThis.addEventListener ??= () => {};
globalThis.parent ??= globalThis;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const THREE = await import('three');
const { Shooter } = await import('../public/js/game/shooter.js');
const { Overlord } = await import('../public/js/game/overlord.js');
const { shooterNoSave } = await import('../public/js/game/savegame.js');
const { saveable } = await import('../public/js/game/resume.js');

const type = name => ({ name, categories: () => new Set(), bool: () => false, has: () => false, str: () => '' });
const soldierT = type('Trooper'),
  tankT = type('Tank');
const blocked = new Set();
const orders = [];
const world = {
  time: 0,
  wild: 3,
  squads: [],
  units: [],
  // no posts and no foes: a freshly crewed vehicle has nowhere to drive off to (Shooter.board)
  points: [],
  enemy: () => false,
  ally: (a, b) => a === b,
  terrain: { size: 4, heights: new Float32Array(16) },
  scene: { remove: () => {} },
  credits: [1000, 1000],
  nearestOpen: (x, y) => ({ x, y }),
  unstamp: () => {},
  order: (q, x, y) => orders.push({ q, x, y }),
  // A soldier marked blocked stands where no path leads to the vehicle.
  reaches: (ax, ay) => !blocked.has(`${ax},${ay}`)
};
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
        hitRadius: 5,
        speed: 30,
        need: 1,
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
const tank = (x, y, side = 0) => {
  const v = unit(tankT, x, y, side, { kind: 'VEHICLE', hitRadius: 10 });
  v.squad.crew = { in: null, claim: null, gunner: null, gunClaim: null, guns: false };
  v.squad.noAI = true;
  sh.crewed.add(v.squad);
  return v;
};

const sh = Object.assign(Object.create(Shooter.prototype), {
  world,
  game: { keys: null, view: { x: 0, y: 0 } },
  crewed: new Set(),
  bots: new Map(),
  kept: new Set(),
  remotes: new Map(),
  lastOf: new Map(),
  light: () => false,
  respawns: [],
  noFootClass: [],
  spawningN: [],
  body: null,
  P: {},
  twist: {},
  spawning: 0,
  deploying: null,
  me: 0,
  state: 'dead',
  readyAt: 0
});
const step = (secs, q) => {
  for (let t = 0; t < secs; t += 0.5) {
    world.time += 0.5;
    sh.claimStep(q, false);
  }
};

// Reachability: the nearest soldier is across water, so the claim goes to the next one.
{
  const v = tank(0, 0),
    q = v.squad,
    wet = trooper(50, 0),
    dry = trooper(200, 0);
  blocked.add('50,0');
  sh.claimCrews();
  assert.equal(q.crew.claim, dry, 'a soldier with no way to the vehicle is passed over for one who has');
  assert.equal(dry.squad.noAI, true, 'the claimed soldier walks under the claim, not his AI');
  assert.notEqual(wet.squad.noAI, true, 'the soldier across the water keeps his AI');

  // He stands still (blocked, pinned): the claim gives up and gives him his AI back.
  step(10.5, q);
  assert.equal(q.crew.claim, null, 'a claimed soldier who makes no progress loses the claim');
  assert.equal(dry.squad.noAI, false, 'and gets his AI back instead of standing frozen');
  assert.equal(dry.crewClaim, null);
  sh.claimCrews();
  assert.equal(q.crew.claim, null, 'he is not asked to crew that vehicle again right away');
  world.time += 31;
  sh.claimCrews();
  assert.equal(q.crew.claim, dry, 'after a while he may be asked again');

  // Walking towards it he keeps the claim, and gets in once there.
  while (q.crew.claim) {
    dry.x -= 5;
    world.time += 0.5;
    sh.claimStep(q, false);
  }
  assert.equal(q.crew.in, dry, 'a soldier who keeps getting closer boards');
  assert.equal(dry.inside, v);
  assert(
    orders.some(o => o.q === dry.squad),
    'the claim orders him to the vehicle'
  );
  sh.crewed.delete(q);
}

// A hard deadline even when he keeps creeping closer.
{
  const v = tank(0, 1000),
    q = v.squad,
    s = trooper(400, 1000);
  sh.claimCrews();
  assert.equal(q.crew.claim, s);
  const until = s.crewClaim.until;
  assert(until > world.time + 20, 'the deadline leaves time to walk there');
  // 2.4 units a second: enough to count as getting closer, far too slow to get there.
  const t0 = world.time;
  while (q.crew.claim && world.time < t0 + 300) {
    s.x -= 1.2;
    world.time += 0.5;
    sh.claimStep(q, false);
  }
  assert.equal(q.crew.claim, null, 'a claim that drags on past its deadline is dropped');
  assert(world.time >= until && world.time < until + 1, 'at the deadline');
  assert.equal(s.squad.noAI, false);
  sh.crewed.delete(q);
}

// A detour: walking round a cliff gets him no closer for a while, but he is walking.
{
  const v = tank(0, 3000),
    q = v.squad,
    s = trooper(120, 3000);
  sh.claimCrews();
  assert.equal(q.crew.claim, s);
  // 15 s walking straight away from the vehicle, then 5 s standing still.
  for (let t = 0; t < 15; t += 0.5) {
    s.x += 10;
    world.time += 0.5;
    sh.claimStep(q, false);
  }
  assert.equal(q.crew.claim, s, 'a soldier walking a long way round keeps his claim');
  for (let t = 0; t < 10.5 && q.crew.claim; t += 0.5) {
    world.time += 0.5;
    sh.claimStep(q, false);
  }
  assert.equal(q.crew.claim, null, 'once he stops walking it gives up');
  assert.equal(s.squad.noAI, false);
  sh.crewed.delete(q);
}

// Soldiers in a fight, remote bodies, and the player's own body are not claimed.
{
  const v = tank(5000, 0),
    q = v.squad,
    fighter = trooper(5050, 0),
    peer = trooper(5060, 0),
    me = trooper(5070, 0);
  sh.bots.set(fighter, { mode: 'fight', until: world.time + 5 });
  peer.remote = { peer: 2, s: [] };
  me.pilot = sh.P;
  sh.claimCrews();
  assert.equal(q.crew.claim, null, 'no soldier in a firefight, played by a peer or by the player is claimed');
  sh.bots.delete(fighter);
  sh.claimCrews();
  assert.equal(q.crew.claim, fighter, 'out of the fight he can be');
  sh.release(q);
  assert.equal(fighter.squad.noAI, false, 'release() hands the AI back');
  assert.equal(sh.isBot(peer.squad), false, "a peer's soldier never counts as a bot");
  sh.crewed.delete(q);
}

// A spawned crewman boarding over a claim frees the soldier who was walking there.
{
  const v = tank(9000, 0),
    q = v.squad,
    walker = trooper(9300, 0);
  sh.claimCrews();
  assert.equal(q.crew.claim, walker);
  sh.conquest = { crewed: new Set() };
  sh.crewType = () => soldierT;
  let made;
  world.spawn = (name, x, y, face, side) => {
    made = trooper(x, y, side);
    world.spawning = [made.squad];
    assert.equal(sh.trim(made.squad), false, 'our own crew spawn is not trimmed while in flight');
    return Promise.resolve(made.squad);
  };
  sh.trimNow = () => assert.fail('the crewman is kept');
  await sh.crewVehicles();
  delete sh.trimNow;
  assert(sh.kept.has(made.squad), 'the crewman is kept, so a lifted guard cannot trim him either');
  assert.equal(q.crew.in, made, 'the spawned crewman boards');
  assert.equal(q.crew.claim, null);
  assert.equal(walker.squad.noAI, false, 'the soldier who held the claim is not left frozen');
  assert.equal(walker.crewClaim, null);
  sh.conquest = null;
  sh.crewed.delete(q);
}

// The spawn guard is a count: overlapping spawns keep it up until the last one ends.
{
  let r1, r2;
  const p1 = sh.guarded(() => new Promise(r => (r1 = r))),
    p2 = sh.guarded(() => new Promise(r => (r2 = r)));
  const p3 = sh.guarded(() => Promise.reject(new Error('no model'))).catch(() => 'failed');
  assert.equal(await p3, 'failed');
  assert.equal(sh.spawning, 2, 'a failed spawn still lowers the guard');
  r1(null);
  await p1;
  assert.equal(sh.spawning, 1, 'the first spawn to finish leaves the guard up for the other');
  const extra = trooper(0, 0);
  sh.fieldCap = () => 0;
  assert.equal(sh.trim(extra.squad), false, 'nothing is trimmed while a spawn of ours is in flight');
  r2(null);
  await p2;
  assert.equal(sh.spawning, 0);
  assert.equal(sh.trim(extra.squad), true, 'over the cap, once nothing is in flight, the trim applies');

  // A hero vehicle ride (rideHero) joins the count instead of setting it: while a crew spawn is still in flight its
  // end must not drop the guard, nor its own end take the count below zero.
  let rc, rb;
  const crewSpawn = sh.guarded(() => new Promise(r => (rc = r))),
    hv = tank(300, 300),
    hq = hv.squad;
  hq.crew = undefined;
  sh.crewed.delete(hq);
  Object.assign(sh, { classes: () => [], heroRides: new WeakSet(), rideBody: () => new Promise(r => (rb = r)) });
  const ride = sh.rideHero(hq);
  assert.equal(sh.spawning, 2, 'the hero ride raises the guard on top of the crew spawn');
  rb(null);
  assert.equal(await ride, false);
  assert.equal(sh.spawning, 1, 'and its end leaves the crew spawn guarded');
  const extra2 = trooper(0, 0);
  assert.equal(sh.trim(extra2.squad), false, 'still nothing trimmed while the crew spawn is in flight');
  rc(null);
  await crewSpawn;
  assert.equal(sh.spawning, 0, 'the count ends at zero, never below');
  delete sh.rideBody;
  delete sh.classes;
  delete sh.fieldCap;
}

// A hero vehicle waiting on the player's crewman (rideHero) is not offered to a bot: its ride may fail and drop the
// crew record without release(), which would leave a claimed soldier frozen there for good.
{
  let rb;
  const hv = tank(60000, 0),
    hq = hv.squad,
    near = trooper(60100, 0);
  hq.crew = undefined;
  sh.crewed.delete(hq);
  Object.assign(sh, { classes: () => [], heroRides: new WeakSet(), rideBody: () => new Promise(r => (rb = r)) });
  const ride = sh.rideHero(hq);
  assert(sh.crewed.has(hq) && sh.heroRides.has(hq));
  sh.claimCrews();
  assert.equal(hq.crew.claim, null, 'a hero ride in flight is not claimed by a nearby soldier');
  assert.notEqual(near.squad.noAI, true, 'who keeps his AI');
  // The hero vehicle is destroyed before the crewman appears: the ride ends, and nobody is left frozen.
  hv.dead = true;
  rb(null);
  assert.equal(await ride, false);
  assert(!sh.crewed.has(hq) && !near.crewClaim && near.squad.noAI !== true, 'no stale claim outlives the failed ride');
  delete sh.rideBody;
  delete sh.classes;
}

// Deploy: one at a time, the player's deploy is not blocked by a crew spawn, and a body
// that arrives after the player already has one is discarded.
{
  const point = { x: 100, y: 100 },
    c = { unit: soldierT, company: soldierT, cost: 100, foot: true };
  Object.assign(sh, {
    pick: c,
    from: point,
    tickets: null,
    netClient: false,
    waves: { on: () => false, inRoom: () => false, endRoom: () => {} },
    heroUnlocked: () => true,
    classes: () => [c],
    roleOf: () => 'trooper',
    heroUsed: () => {}
  });
  const pending = [];
  sh.spawnClass = () => new Promise(res => pending.push(res));
  const possessed = [];
  const realPossess = Shooter.prototype.possess;
  sh.possess = function (q, u, hero) {
    possessed.push(u);
    this.body = u;
    u.pilot = this.P;
    this.state = 'alive';
  };
  let crew;
  const crewSpawn = sh.guarded(() => new Promise(r => (crew = r)));
  const d1 = sh.deploy();
  assert.equal(pending.length, 1, 'a crew spawn in flight does not hold up the player deploy');
  const d2 = sh.deploy();
  assert.equal(pending.length, 1, 'a second deploy while the first waits is ignored');
  assert.equal(world.credits[0], 900);
  const a = trooper(100, 100);
  pending[0](a.squad);
  await d1;
  await d2;
  assert.deepEqual(possessed, [a], 'only one body is possessed');
  assert.equal(sh.deploying, null);
  crew(null);
  await crewSpawn;

  // The player died again; while the next deploy waits, a landed hero takes over.
  sh.state = 'dead';
  sh.body = null;
  const d3 = sh.deploy();
  sh.state = 'alive';
  const b = trooper(100, 100);
  pending[1](b.squad);
  await d3;
  assert.equal(possessed.length, 1, 'a body that arrives after the player already has one is not possessed');
  assert.equal(b.dead, true, 'it is discarded, not left standing as a ghost');
  assert.equal(world.credits[0], 900, 'and its cost comes back');

  // A spawner class: the deploy waits first on the spawner, then on the soldier its
  // script makes. A second deploy at any point of that wait is ignored.
  delete sh.spawnClass;
  sh.state = 'dead';
  sh.body = null;
  c.dummy = c.unit;
  Object.assign(sh, { realOf: () => null, single: q => q, isDummy: () => true, pendingDummies: [], discard: () => {} });
  let spawner,
    spawners = 0;
  sh.spawnKept = () => new Promise(r => ((spawner = r), spawners++));
  const d4 = sh.deploy();
  const d5 = sh.deploy();
  await Promise.resolve();
  assert.equal(spawners, 1, 'a second deploy while the spawner is on its way is ignored');
  const dummy = trooper(100, 100);
  spawner(dummy.squad);
  await new Promise(r => setTimeout(r, 0));
  const d6 = sh.deploy();
  assert.equal(spawners, 1, 'and so is one while its soldier is on the way');
  assert.equal(sh.pendingDummies.length, 1);
  const s1 = trooper(100, 100);
  sh.pendingDummies[0].take(s1.squad);
  await Promise.all([d4, d5, d6]);
  assert.deepEqual(possessed, [a, s1], 'the spawner deploy possesses exactly one body');

  // The spawner's soldier never comes, and its wait runs out in the very step another
  // spawner's soldier is born: that birth must answer the expired wait, not drop it.
  sh.state = 'dead';
  sh.body = null;
  Object.assign(sh, { bornOf: new Map(), dummyOf: new Map(), conquest: null, pendingDummies: [] });
  const credits = world.credits[0],
    d7 = sh.deploy();
  await Promise.resolve();
  const dummy2 = trooper(100, 100);
  spawner(dummy2.squad);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(sh.pendingDummies.length, 1);
  assert(sh.deployBusy());
  world.time += 16;
  const botSpawner = trooper(500, 500),
    botSoldier = trooper(500, 500);
  sh.bornOf.set(botSoldier.squad, { t: soldierT, by: botSpawner.squad });
  sh.learnDummy(botSoldier.squad);
  await d7;
  assert.equal(possessed.length, 2, 'nothing to possess');
  assert.equal(sh.deploying, null, 'the expired wait is answered, so the deploy ends');
  assert.equal(sh.spawning, 0, 'and its spawn guard comes down');
  assert.equal(sh.pendingDummies.length, 0);
  assert.equal(world.credits[0], credits, 'the cost of the failed deploy comes back');

  // A deploy that never settles at all blocks the next one only for a while.
  sh.deploying = { at: world.time };
  assert.equal(sh.deployBusy(), true);
  world.time += 31;
  assert.equal(sh.deployBusy(), false, 'a stale deploy no longer locks the player out');
  sh.deploying = null;

  // A spawner deploy lifts the spawn guard; spawns of ours ending meanwhile leave the
  // count as it was, never below zero.
  let crew2;
  const crewSpawn2 = sh.guarded(() => new Promise(r => (crew2 = r)));
  const d8 = sh.deploy();
  await Promise.resolve();
  assert.equal(sh.guardLifts, 1);
  assert.equal(sh.spawning, 2, 'the deploy guard and the crew spawn');
  const cap = trooper(0, 0);
  // Over the cap: real soldiers, not spawners, count against it.
  Object.assign(sh, { fieldCap: () => 0, isDummy: () => false });
  assert.equal(sh.trim(cap.squad), true, 'while the guard is lifted the cap applies');
  crew2(null);
  await crewSpawn2;
  assert.equal(sh.spawning, 1, 'a spawn ending inside the lift does not drive the count below zero');
  spawner(null);
  await d8;
  assert.equal(sh.guardLifts, 0);
  assert.equal(sh.spawning, 0);
  const cap2 = trooper(0, 0);
  let r9;
  const p9 = sh.guarded(() => new Promise(r => (r9 = r)));
  assert.equal(sh.trim(cap2.squad), false, 'after the lift the guard holds again');
  r9(null);
  await p9;
  delete sh.fieldCap;
  delete sh.isDummy;
  delete sh.discard;

  // possess() itself hands a still-held previous body back to the AI.
  Object.assign(sh, {
    possess: realPossess,
    setupGun: () => {},
    nadeWeapon: () => null,
    reticle: () => {},
    lock: () => {},
    hints: () => {},
    leave: () => assert.fail('not seated'),
    seated: () => false,
    panel: { style: {} },
    hud: { style: {} },
    hurtMarks: [],
    ov: null
  });
  const first = trooper(0, 0),
    second = trooper(10, 0);
  sh.body = null;
  sh.possess(first.squad, first, false);
  assert.equal(first.pilot, sh.P);
  sh.possess(second.squad, second, false);
  assert.equal(sh.body, second);
  assert.equal(second.pilot, sh.P);
  assert.equal(first.pilot, undefined, 'the previous body no longer follows the input');
  assert.equal(first.squad.noAI, false, 'it goes back to the AI');
}

// A peer leaving a vehicle keeps his soldier: no AI, not a bot, not claimable as crew.
{
  const v = tank(20000, 0),
    q = v.squad,
    u = trooper(20000, 0);
  u.remote = { peer: 7, s: [], kind: '', hero: false };
  u.squad.noAI = true;
  sh.remotes.set(7, u);
  sh.board(u, q);
  q.noAI = true;
  for (const m of q.members) m.remote = { peer: 7, s: [], kind: '', car: true };
  u.remote.ride = q;
  sh.remoteExit(7);
  assert.equal(u.inside, undefined, 'the peer is out of the vehicle');
  assert.equal(u.squad.noAI, true, "the peer's soldier does not go back to the AI");
  assert.equal(sh.isBot(u.squad), false);
  sh.claimCrews();
  assert.equal(q.crew.claim, null, 'and is not claimed back as bot crew');
  assert.equal(sh.remoteUnit(7, 0), u, "the peer's input still reaches him");

  // His vehicle destroyed under him: ejected, still his.
  sh.remoteEnter(7, v);
  assert.equal(q.crew.in, u);
  sh.eject(u, q, true);
  assert.equal(u.squad.noAI, true, 'an ejected peer stays under the peer');
  sh.crewed.delete(q);
}

// Gunner claims: walked in and seated, or freed when a peer or the player takes the gun first.
{
  const v = tank(30000, 0),
    q = v.squad,
    driver = trooper(30000, 0),
    gunner = trooper(30200, 0);
  q.crew.guns = true;
  v.guns = [{}];
  sh.board(driver, q);
  sh.claimCrews();
  assert.equal(q.crew.gunClaim, gunner, 'a crewed vehicle with a free gun claims a gunner');
  assert.equal(gunner.squad.noAI, true);
  const peer = trooper(30000, 0);
  peer.remote = { peer: 9, s: [] };
  sh.seat(peer, q);
  assert.equal(q.crew.gunner, peer);
  assert.equal(q.crew.gunClaim, null, 'a peer in the gun seat ends the claim on it');
  assert.equal(gunner.squad.noAI, false, 'and the soldier walking there gets his AI back');
  assert.equal(gunner.crewClaim, null);

  // The peer leaves; the soldier is claimed again and walks in.
  peer.inside = undefined;
  q.crew.gunner = null;
  sh.claimCrews();
  assert.equal(q.crew.gunClaim, gunner);
  gunner.x = 30000;
  sh.crewTick();
  assert.equal(q.crew.gunner, gunner, 'at the vehicle the claimed gunner is seated');
  assert.equal(gunner.inside, v);
  assert.equal(gunner.crewClaim, null);

  // The player takes the gun while another soldier walks to it.
  gunner.inside = undefined;
  q.crew.gunner = null;
  const other = trooper(30100, 0);
  gunner.dead = true;
  sh.claimCrews();
  assert.equal(q.crew.gunClaim, other);
  const me = trooper(30000, 0);
  Object.assign(sh, { body: me, note: () => {}, keyText: () => '', nameOf: () => 'Tank' });
  sh.takeGun(q);
  assert.equal(q.crew.gunner, me);
  assert.equal(q.crew.gunClaim, null, 'the player taking the gun ends the claim on it');
  assert.equal(other.squad.noAI, false);
  Object.assign(sh, { body: null, gunQ: null, gunD: null });
  me.inside = undefined;
  q.crew.gunner = null;

  // Someone else got in while a driver claim was still walking: the frame step ends it.
  const v2 = tank(31000, 0),
    q2 = v2.squad,
    walker = trooper(31300, 0);
  sh.claimCrews();
  assert.equal(q2.crew.claim, walker);
  const thief = trooper(31000, 0);
  q2.crew.in = thief;
  thief.inside = v2;
  sh.crewTick();
  assert.equal(q2.crew.claim, null, 'a driver claim left over once the seat is taken ends');
  assert.equal(walker.squad.noAI, false);

  // The vehicle is destroyed while a driver and a gunner walk to it: both get their AI back.
  const v3 = tank(32000, 0),
    q3 = v3.squad,
    a = trooper(32200, 0),
    g = trooper(32300, 0);
  q3.crew.guns = true;
  sh.claim(q3, a, false);
  sh.claim(q3, g, true);
  assert.equal(a.squad.noAI, true);
  assert.equal(g.squad.noAI, true);
  q3.dead = true;
  q3.members.length = 0;
  sh.crewTick();
  assert.equal(a.squad.noAI, false, 'a destroyed vehicle hands its driver claimant back to the AI');
  assert.equal(g.squad.noAI, false, 'and its gunner claimant');
  assert.equal(a.crewClaim, null);
  assert.equal(g.crewClaim, null);
  assert(!sh.crewed.has(q3));
  for (const x of [q, q2]) sh.crewed.delete(x);
}

// Commander mode: an order to a soldier walking to a seat, or a peer taking him over, ends the claim.
{
  const v = tank(40000, 0),
    q = v.squad,
    s = trooper(40200, 0);
  Object.assign(sh, { teamOf: new Map(), vstate: new Map() });
  sh.claimCrews();
  assert.equal(q.crew.claim, s);
  const ov = { sh, held: new Set() };
  Overlord.prototype.hold.call(ov, [s.squad], { c: 'move', x: 40500, y: 0 }, 0);
  assert.equal(q.crew.claim, null, 'a commander order ends the crew claim');
  assert.equal(s.crewClaim, null);
  assert.equal(s.squad.noAI, true, 'he stays held for the order');
  assert(s.squad.held, 'under the order');
  const n = orders.length;
  world.time += 2;
  sh.crewTick();
  assert.equal(orders.length, n, 'nothing orders him back to the vehicle');
  s.squad.held = null;
  s.squad.noAI = false;

  sh.claimCrews();
  assert.equal(q.crew.claim, s);
  const N = { byId: new Map([[77, s]]) };
  sh.game.shooterNet = N;
  sh.peerSide = () => 0;
  const take = Object.assign(Object.create(Overlord.prototype), { sh, on: true, held: new Set(), takeable: () => true });
  const got = take.remoteTake(5, 77);
  assert.equal(got.unit, s);
  assert.equal(q.crew.claim, null, 'a peer taking over the soldier ends his claim');
  assert.equal(s.crewClaim, null);
  assert.equal(s.squad.noAI, true, "and he is the peer's now, not the AI's");
  delete sh.game.shooterNet;
  sh.remotes.delete(5);
  sh.crewed.delete(q);
}

// Saving: a single player Battlefront battle saves (tools/test-shooter-save.mjs), a multiplayer one cannot, by hand or in the background.
{
  const plain = { setup: { mode: 'land' } };
  assert.equal(shooterNoSave(plain), '');
  assert.equal(saveable(plain), true, 'a plain land battle can be saved');
  const bf = { setup: { mode: 'land' }, shooter: {} },
    bfNet = { setup: { mode: 'land' }, shooter: {}, shooterNet: {} },
    bfJoining = { setup: { mode: 'land', shooterNet: { role: 'client' } }, shooter: {} };
  assert.equal(shooterNoSave(bf), '', 'a single player Battlefront battle can be saved');
  assert.equal(saveable(bf), true, 'and saved in the background');
  assert.match(shooterNoSave(bfNet), /Battlefront multiplayer/, 'Save explains why a Battlefront multiplayer battle cannot be saved');
  assert(shooterNoSave(bfJoining), 'nor one still joining');
  assert.equal(saveable(bfNet), false, 'no background save of a Battlefront multiplayer battle');
}

console.log(
  'PASS: shooter crews - reachable claims, stall and deadline release, detours count as progress, skip after giving up, no fighters / peers / player, board over claim, spawn guard count and lift, one deploy at a time, late body discarded, expired spawner wait answered, stale deploy, possess releases the old body, gunner claims, crew frame step, commander and peer take-over end claims, peers keep their soldier, Battlefront save gating'
);
process.exit(0);
