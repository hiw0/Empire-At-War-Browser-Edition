// Battlefront multiplayer: a host and a client ShooterNet over an in-memory link, each with its own small world and
// Shooter, the client's units bound to the host's by the real roster sync. Checks the fixes for backlog bugs 10, 23-27
// and the host's checks on client input.
import assert from 'node:assert/strict';
globalThis.window ??= globalThis;
// rawmouse.js listens for the setting on window when it loads
globalThis.addEventListener ??= () => {};
globalThis.parent ??= globalThis;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const THREE = await import('three');
const { Shooter } = await import('../public/js/game/shooter.js');
const { ShooterNet } = await import('../public/js/game/shooternet.js');
const { ShuttleWaves } = await import('../public/js/game/shuttle.js');
const { GUARD, guardClock } = await import('../public/js/game/netguard.js');
// The host's checks run on wall time too; the test moves it by hand.
const realNow = performance.now.bind(performance);
let wallAdd = 0;
performance.now = () => realNow() + wallAdd;
globalThis.document ??= { pointerLockElement: null };

// The link: every send is queued as JSON and delivered by pump(), like the reliable channel, in order.
const box = [],
  sessions = new Map();
const session = id => {
  const S = {
    id,
    h: {},
    on(ev, fn) {
      this.h[ev] = fn;
    },
    send(to, m) {
      box.push([id, to, JSON.parse(JSON.stringify(m))]);
    },
    sendFast(to, m) {
      this.send(to, m);
    }
  };
  sessions.set(id, S);
  return S;
};
const pump = () => {
  while (box.length) {
    const [from, to, m] = box.shift();
    sessions.get(to)?.h.message?.(from, m);
  }
};
const sent = (to, k) => box.filter(x => x[1] === to && x[2].k === k).map(x => x[2]);

const type = name => ({ name, categories: () => new Set(), bool: () => false, has: () => false, str: () => '', num: (_, d) => d });
const troopT = type('Trooper'),
  rebelT = type('Rebel_Trooper'),
  tankT = type('Tank');

const world = () => ({
  time: 0,
  wild: 3,
  squads: [],
  units: [],
  points: [],
  shots: [],
  effects: [],
  terrain: { size: 4, heights: new Float32Array(16) },
  scene: { remove: () => {} },
  ally: (a, b) => a === b,
  enemy: (a, b) => a.side !== b.side,
  nearestOpen: (x, y) => ({ x, y }),
  fireDelay: () => 1,
  fire(u, t, W) {
    const s = { from: u, target: t, w: W, damage: W.damage };
    this.shots.push(s);
    this.onShot?.(s);
  },
  die: () => {},
  setAnim: () => {},
  show: () => {}
});
const hw = world(),
  cw = world();
// The host's base damage step under the Battlefront wrapper; the client's is a no-op (hookClient).
hw.hurt = function (u, amount) {
  if (u.dead) return;
  u.health -= amount;
  if (u.health <= 0) {
    u.health = 0;
    u.dead = true;
    this.onDeath?.(u);
  }
};
// A bolt in flight lands on its target (the wrapper Shooter.tick puts around it sets shotNow).
hw.flyShot = function (s) {
  if (s.target && !s.target.spot) this.hurt(s.target, s.damage, s.from, '', null);
  return false;
};

const make = (w, t, x, y, side, extra = {}) => {
  const q = { side, members: [], type: t, abilities: [] },
    u = Object.assign(
      {
        type: t,
        x,
        y,
        z: 0,
        heading: 0,
        side,
        squad: q,
        health: 100,
        maxHealth: 100,
        hitRadius: 2,
        speed: 20,
        need: 1,
        path: [],
        aimZ: 4,
        holder: new THREE.Object3D()
      },
      extra
    );
  q.members.push(u);
  w.squads.push(q);
  w.units.push(u);
  return u;
};
const gun = () => ({ damage: 200, pulses: 1, recharge: 0.5, cooldown: 0 });
// The same unit in both worlds; the roster sync binds them by type and place.
const pair = (t, x, y, side, extra = {}) => {
  const car = t === tankT,
    more = car ? { kind: 'VEHICLE', hitRadius: 10, speed: 40 } : { kind: 'INFANTRY', foot: true };
  const h = make(hw, t, x, y, side, { ...more, ...extra, weapon: gun(), guns: car ? [gun(), gun()] : undefined }),
    c = make(cw, t, x, y, side, { ...more, ...extra, weapon: gun(), guns: car ? [gun(), gun()] : undefined });
  return [h, c];
};

const shooter = (w, game) =>
  Object.assign(Object.create(Shooter.prototype), {
    world: w,
    game,
    me: 0,
    state: 'alive',
    body: null,
    remotes: new Map(),
    crewed: new Set(),
    names: new Map(),
    dealt: new Map(),
    peerDealt: new WeakMap(),
    counted: new Set(),
    hurtMarks: [],
    losses: {},
    tickets: null,
    stats: { heads: 0, vehicles: 0 },
    kills: 0,
    assists: 0,
    deaths: 0,
    matchScore: 0,
    caps: 0,
    pain: 0,
    castBy: null,
    headOn: null,
    rideQ: null,
    gunQ: null,
    post: null,
    padsDone: true,
    hooked: false,
    raw: false,
    spawning: 0,
    // a company spawner's squads to drop once their soldiers are out (tick)
    spent: new Set(),
    pendingDummies: [],
    heroRides: new WeakSet(),
    dummyOf: new Map(),
    cfg: { fov: 70, dmgNumbers: false },
    tgtEl: { style: { display: 'none' } },
    scopeEl: { style: {} },
    vstate: new Map(),
    teamOf: new Map(),
    bots: new Map(),
    offsets: new Map(),
    lastOf: new Map(),
    ammoOf: new Map(),
    reloadOf: new Map(),
    armorKill: new Map(),
    hud: { style: {} },
    P: {},
    twist: {}
  });

// The client (peer 5) plays side 0 beside the host: the host takes input only from a peer with a seat (seatSide).
const seats = [{ human: true, peer: 0, peers: [5] }, { human: false }],
  hostGame = { world: hw, setup: {}, players: seats, me: 0, myTeam: 0, over: false },
  clientGame = { world: cw, setup: {}, players: seats, me: 0, myTeam: 0, over: false };
const hsh = (hostGame.shooter = shooter(hw, hostGame)),
  csh = (clientGame.shooter = shooter(cw, clientGame));
hsh.react = hsh.wrecked = hsh.logKill = () => {};
const hostKills = [];
hsh.creditKill = u => hostKills.push(u);
hsh.creditAssist = () => {};
hsh.hitFeel = () => {};
const pops = [];
csh.popup = t => pops.push(t);
csh.hitFeel = () => {};
csh.logKill = () => {};

// tick() installs the world hooks first (the hurt wrapper, shotFired, the flyShot wrapper); stop it there.
{
  const STOP = new Error('hooked');
  Object.defineProperty(hsh, 'state', {
    configurable: true,
    get() {
      throw STOP;
    }
  });
  assert.throws(
    () => hsh.tick(1 / 30),
    e => e === STOP
  );
  delete hsh.state;
  hsh.state = 'alive';
}

// The battlefield: the host's soldier, the client's soldier, two tanks of side 0 (one with a bot driver), foes.
const [H] = pair(troopT, 0, 300, 0),
  [P, Pc] = pair(troopT, 125, 0, 0),
  [T, Tc] = pair(tankT, 100, 0, 0),
  [T2, T2c] = pair(tankT, 150, 0, 0),
  [bot, botc] = pair(troopT, 100, 0, 0, { inside: null }),
  [E, Ec] = pair(rebelT, 200, 0, 1),
  [E2] = pair(rebelT, 220, 40, 1),
  [E3] = pair(rebelT, 220, 80, 1),
  [E4] = pair(rebelT, 220, 120, 1);
hsh.body = H;
csh.body = Pc;
for (const v of [T, T2]) {
  v.squad.crew = { in: null, claim: null, gunner: null, gunClaim: null, guns: true };
  v.squad.noAI = true;
  hsh.crewed.add(v.squad);
}
T.squad.crew.in = bot;
bot.inside = T;

const PEER = 5;
const HN = (hostGame.shooterNet = new ShooterNet(hostGame, { role: 'host', session: session(0) }));
await HN.start();
const CN = (clientGame.shooterNet = new ShooterNet(clientGame, { role: 'client', session: session(PEER) }));
await CN.start();
clearInterval(CN.readyTimer);
P.remote = { peer: PEER, s: [], kind: '', hero: false };
hsh.remotes.set(PEER, P);
pump();
await new Promise(r => setTimeout(r, 0));
assert(CN.ready && HN.peers.has(PEER), 'the client joined');
for (const [h, c] of [
  [P, Pc],
  [T, Tc],
  [E, Ec],
  [bot, botc]
])
  assert.equal(CN.byId.get(HN.ids.get(h)), c, 'the roster bound the client copy of ' + h.type.name);
const step = () => {
  hw.time += 0.1;
  HN.hostStep();
  pump();
};

// Bug 23: the host's Enter, its hint and a client's all pick the same seat.
{
  // H stands between the manned tank (free guns) and the empty one: the hint used to follow the Set order and name
  // the guns of T, while Enter took the driver's seat of T2.
  H.x = 125;
  H.y = 0;
  const P0 = hsh.pickSeat(H, 0);
  assert.equal(P0.seat, 'drive', 'a free driver seat comes first');
  assert.equal(P0.v, T2);
  hsh.keyText = () => 'F';
  assert.equal(hsh.seatHint(P0), 'F: get in Tank', 'and the hint names it');
  const took = [];
  hsh.drive = q => took.push(['drive', q]);
  hsh.takeGun = q => took.push(['gun', q]);
  hsh.enter();
  assert.deepEqual(took, [['drive', T2.squad]], 'Enter takes the seat the hint named');
  H.x = 0;
  H.y = 300;

  // The client had no crews at all: no prompt, nothing to ask for. The host now sends who sits where.
  step();
  assert.deepEqual(
    CN.crewRows().map(r => [r.v, r.in, r.gunner]),
    [
      [Tc, true, false],
      [T2c, false, false]
    ]
  );
  Pc.x = 60;
  const C0 = csh.pickSeat(Pc, 0);
  assert.equal(C0.seat, 'gun', 'the client sees the free guns of the manned tank');
  assert.equal(C0.v, Tc);

  // The host's copy of him lags at x=125, where its own pick would be the driver's seat of T2: it gives the seat
  // his hint named while it is still free.
  const gotGun = [];
  csh.takeGun = q => gotGun.push(q);
  csh.drive = q => gotGun.push(['drive', q]);
  const asked = csh.enter();
  pump();
  await asked;
  assert.deepEqual(gotGun, [Tc.squad], 'the client mans the guns it was shown');
  assert.equal(T.squad.crew.gunner, P, 'and so does his soldier on the host');
  assert.equal(P.remote.gun, T.squad);
  step();
  assert.equal(CN.crewRows()[0].gunner, true, 'the gunner shows up in the crews the client gets');
  // A vehicle still in its shuttle bay is no seat: the host leaves it out, and a client's hidden copy is none either.
  T2.inside = { x: T2.x, y: T2.y };
  step();
  assert(!CN.crewRows().some(r => r.v === T2c), 'a vehicle in a shuttle bay is not offered to clients');
  T2.inside = undefined;
  step();
  const px = Pc.x,
    py = Pc.y;
  Pc.x = 150;
  Pc.y = 0;
  assert.equal(csh.pickSeat(Pc, 0)?.v, T2c, 'beside the empty tank the client is offered it');
  T2c.netHidden = true;
  const Ph = csh.pickSeat(Pc, 0);
  assert(!Ph || Ph.v !== T2c, 'nor is a vehicle the host hides');
  T2c.netHidden = false;
  Pc.x = px;
  Pc.y = py;
}

// Bug 24: kills by a remote gunner are his, whoever drives.
{
  const kill = (foe, setup) => {
    setup();
    box.length = 0;
    hostKills.length = 0;
    foe.health = 1;
    hw.shots.length = 0;
    hw.time += 1;
    hsh.remoteFire(PEER, { w: 1, u: HN.idOf(T), t: HN.idOf(foe), x: foe.x, y: foe.y, z: 0, h: 0 });
    assert.equal(hw.shots.length, 1, 'the gunner fired');
    assert.equal(hw.shots[0].peer, PEER, 'his bolt carries his tag');
    hw.flyShot(hw.shots[0], 0.1);
    assert(foe.dead);
    return sent(PEER, 'sh-cr').filter(m => m.c === 'kill').length;
  };
  const feedBy = foe => HN.events.find(e => e[0] === 'kf' && e[2] === HN.idOf(foe))?.[1];
  assert.equal(
    kill(E2, () => {}),
    1,
    'with a bot driving, the gunner gets the kill (it went to nobody)'
  );
  assert.equal(feedBy(E2), HN.idOf(P), 'the kill feed names the gunner, not the tank');
  hsh.rideQ = T.squad;
  assert.equal(
    kill(E3, () => {}),
    1,
    'with the host driving, the gunner gets it'
  );
  assert.equal(hostKills.length, 0, 'and the host does not');
  assert.equal(feedBy(E3), HN.idOf(P), "nor is it the host's in his own kill feed");
  hsh.rideQ = null;
  HN.peers.add(6);
  session(6);
  T.remote = { peer: 6, s: [], kind: '', car: true };
  assert.equal(
    kill(E4, () => {}),
    1,
    'with another peer driving, the gunner gets it'
  );
  assert.equal(sent(6, 'sh-cr').length, 0, 'and the driver gets nothing');
  T.remote = null;
  pump();
  assert(csh.kills === 1 && pops.some(p => p.startsWith('KILL')), 'the client counts the kill it is told of');

  // The host on the guns of a peer's tank: his own bolts are his, the driver's are not.
  const F = make(hw, rebelT, 240, 0, 1, { kind: 'INFANTRY', foot: true });
  F.health = 1;
  T.remote = { peer: 6, s: [], kind: '', car: true };
  hsh.gunQ = T.squad;
  box.length = 0;
  hw.shots.length = 0;
  hw.fire(T, F, T.guns[0]);
  hw.flyShot(hw.shots[0], 0.1);
  assert(F.dead && hostKills.includes(F), "the host's own gun kill is his");
  assert.equal(sent(6, 'sh-cr').length, 0, 'not the driving peer');
  hsh.gunQ = null;

  // A bot on the guns of a peer's tank fires as the host's AI, untagged: its kills are the driver's, as the host's
  // would be in the same seat.
  const F2 = make(hw, rebelT, 240, 20, 1, { kind: 'INFANTRY', foot: true });
  F2.health = 1;
  box.length = 0;
  hostKills.length = 0;
  hw.shots.length = 0;
  hw.fire(T, F2, T.guns[0]);
  assert.equal(hw.shots[0].peer, 6, "the bot gunner's bolt is the driver's");
  hw.flyShot(hw.shots[0], 0.1);
  assert(F2.dead);
  assert.equal(sent(6, 'sh-cr').filter(m => m.c === 'kill').length, 1, 'the driving peer gets the kill');
  assert.equal(hostKills.length, 0);
  assert.equal(feedBy(F2), HN.idOf(T), 'and the feed names his tank');
  T.remote = null;
}

// Bug 25: a client gunner neither doubles nor echoes his own shots.
{
  // A report that names the guns he mans moves nothing (the host drives them) and throws nothing.
  const tx = T.x;
  hsh.remoteState(PEER, { id: HN.idOf(T), x: 900, y: 0, z: 0, h: 0 });
  assert.equal(T.x, tx);
  csh.gunQ = Tc.squad;
  CN.later = [];
  const at = CN.clock;
  CN.event(['sh', HN.idOf(T), 1, HN.idOf(E), 0, 0, 0], at);
  assert.equal(CN.later.length, 0, 'the host echo of a gun he fires himself is not played again');
  CN.event(['sh', HN.idOf(T), 0, HN.idOf(E), 0, 0, 0], at);
  assert.equal(CN.later.length, 1, "the driver's main gun still is");
  cw.update = () => {};
  csh.clientTick = () => {};
  csh.state = 'dead';
  box.length = 0;
  cw.shots.length = 0;
  CN.clientStep(0.05);
  assert.equal(cw.shots.length, 1, 'the replayed shot was fired');
  assert.equal(sent(0, 'sh-f').length, 0, 'and not sent back to the host as his own');
  csh.aimHit = null;
  cw.fire(Tc, Ec, Tc.guns[0]);
  assert.equal(sent(0, 'sh-f').length, 1, 'his own gun shot still goes to the host');
  csh.state = 'alive';
}

// Bug 26 and fire-rate checks: each gun on its own rate, with room for a burst.
{
  hw.shots.length = 0;
  E.health = 1e9;
  hw.time += 5;
  const fire = (w, u = HN.idOf(T)) => hsh.remoteFire(PEER, { w, u, t: HN.idOf(E), x: 0, y: 0, z: 0, h: 0 });
  fire(0);
  assert.equal(hw.shots.length, 0, "a gunner cannot fire the tank's main weapon");
  // Twin guns in the same frame both fire (the 40 ms gate kept only the first).
  fire(1);
  fire(2);
  assert.equal(hw.shots.length, 2, 'two guns firing in the same frame both count');
  // A client spamming one gun gets its rate: 2 a second (recharge 0.5) with 30% room, plus one burst in hand.
  hw.shots.length = 0;
  hw.time += 10;
  for (let i = 0; i < 20; i++) fire(1);
  const cap = 1 + GUARD.bunch;
  assert.equal(hw.shots.length, cap, 'a full gun fires one burst and its spare shots at once');
  hw.shots.length = 0;
  for (let t = 0; t < 10; t += 0.05) {
    hw.time += 0.05;
    fire(1);
  }
  const most = Math.ceil(10 * 2 * GUARD.rate) + 1;
  assert(hw.shots.length <= most && hw.shots.length >= 20, `ten seconds of spam fire at the gun's rate: ${hw.shots.length}`);
  hw.time += 1;
}

// Movement checks (upstream's REMOTE_MOVE in remoteState): a client walks and sprints freely, but a jump across the
// map is cut to what his unit could cover since his last report, with room for a dodge and a late packet.
{
  const [Q] = pair(troopT, 500, 500, 0);
  Q.remote = { peer: 7, s: [], kind: '', hero: false };
  hsh.remotes.set(7, Q);
  hw.time += 1;
  let x = 500;
  for (let i = 0; i < 20; i++) {
    hw.time += 0.05;
    x += Q.speed * 1.7 * 0.05;
    hsh.remoteState(7, { x, y: 500, z: 0, h: 0 });
  }
  assert(Math.abs(Q.remote.s.at(-1).x - x) < 1e-9, 'sprinting is taken as sent');
  hw.time += 0.05;
  hsh.remoteState(7, { x: 3000, y: 500, z: 0, h: 0 });
  const got = Q.remote.s.at(-1).x,
    step = got - x;
  assert(step > 0 && step < 200, 'a teleport is cut to what the unit can cover: ' + step);

  // A speed buff on the host's copy widens it (a dodge under Rally is no cheat); a slow does not narrow it.
  hw.time += 0.05;
  Q.mod = { speed: 3 };
  hsh.remoteState(7, { x: 3000, y: 500, z: 0, h: 0 });
  const fast = Q.remote.s.at(-1).x - got;
  assert(fast > step * 2, 'a sped-up unit covers more: ' + fast + ' against ' + step);
  hw.time += 0.05;
  Q.mod = { speed: 0.2 };
  const at = Q.remote.s.at(-1).x;
  hsh.remoteState(7, { x: 3000, y: 500, z: 0, h: 0 });
  assert(Math.abs(Q.remote.s.at(-1).x - at - step) < 1e-6, 'a slow the client has not heard of yet does not cut him short');
  Q.mod = undefined;

  // A cut-short move takes the same share of the climb, not the reported height.
  hw.time += 0.05;
  const z0 = Q.remote.s.at(-1).z;
  hsh.remoteState(7, { x: Q.remote.s.at(-1).x + 1e4, y: 500, z: 1000, h: 0 });
  assert(Q.remote.s.at(-1).z - z0 < 20, 'the height of a teleport is cut with it: ' + Q.remote.s.at(-1).z);
  hsh.remotes.delete(7);
}

// The checks count the client's real seconds: a host that is paused (or whose sim runs behind real time) does
// not hold back a client that keeps running and firing.
{
  const R = {};
  assert.equal(guardClock(R, 10, 100), 10);
  assert.equal(guardClock(R, 10, 101), 11, 'paused sim: wall time moves it');
  assert.equal(guardClock(R, 13, 101.5), 14, 'sped-up sim: sim time moves it');
  const [Q] = pair(troopT, 900, 900, 0);
  Q.remote = { peer: 8, s: [], kind: '', hero: false };
  hsh.remotes.set(8, Q);
  hw.time += 1;
  let x = 900;
  hsh.remoteState(8, { x, y: 900, z: 0, h: 0 });
  for (let i = 0; i < 400; i++) {
    wallAdd += 50;
    x += Q.speed * 1.7 * 0.05;
    hsh.remoteState(8, { x, y: 900, z: 0, h: 0 });
  }
  assert(Math.abs(Q.remote.s.at(-1).x - x) < 1e-9, 'twenty seconds of sprinting while the host is paused are taken as sent');
  hw.shots.length = 0;
  E.health = 1e9;
  for (let i = 0; i < 200; i++) {
    wallAdd += 50;
    hsh.remoteFire(8, { w: 0, u: 0, t: HN.idOf(E), x: 0, y: 0, z: 0, h: 0 });
  }
  assert(hw.shots.length >= 20, 'and his rifle fires at its rate meanwhile: ' + hw.shots.length);
  hsh.remotes.delete(8);
}

// Bug 10: the client feels the hits it takes and learns who killed it.
{
  // On the guns, his tank's hits are his too; the host's on the guns of his own are his.
  assert.equal(T.squad.crew.gunner, P);
  HN.pain?.clear();
  hw.hurt(T, 40, E);
  assert(Math.abs((HN.pain.get(PEER)?.l || 0) - 0.4) < 1e-6, 'a peer on the guns feels his tank hit');
  HN.pain.clear();
  T.health = 100;
  T2.squad.crew.gunner = H;
  hsh.gunQ = T2.squad;
  hsh.pain = 0;
  hw.hurt(T2, 20, E);
  assert(hsh.pain > 0, 'and so does the host');
  hsh.pain = 0;
  hsh.gunQ = null;
  T2.squad.crew.gunner = null;
  T2.health = 100;
  cw.time = 50;
  csh.gunQ = null;
  P.inside = undefined;
  T.squad.crew.gunner = null;
  P.remote.gun = null;
  hsh.rideQ = null;
  box.length = 0;
  hw.time += 1;
  hw.hurt(P, 30, E);
  hw.time += 0.1;
  HN.hostStep();
  const hu = sent(PEER, 'sh-hu');
  assert.equal(hu.length, 1, 'the host tells the peer he was hurt');
  assert.deepEqual(hu[0].a, [HN.idOf(E)], 'and by whom');
  assert(Math.abs(hu[0].l - 0.3) < 1e-6);
  pump();
  assert(csh.pain > 0, 'the client gets the pain vignette');
  assert.equal(csh.hurtMarks.at(-1)?.from, Ec, 'and the arc pointing at the shooter');
  assert.equal(csh.lastHitBy, Ec);

  // The killing blow: the hit arrives ahead of the death, so the banner names the killer.
  csh.lastHitBy = null;
  hw.time += 1;
  hw.hurt(P, 500, E);
  hw.time += 0.1;
  HN.hostStep();
  const order = box.filter(x => x[1] === PEER).map(x => x[2].k);
  assert(order.indexOf('sh-hu') >= 0 && order.indexOf('sh-hu') < order.indexOf('sh-e'), 'the hit goes ahead of the death: ' + order);
  pump();
  assert(Pc.dead, 'the client saw itself die');
  const banners = [];
  csh.banner = t => banners.push(t);
  csh.leave = csh.untwist = () => {};
  csh.died();
  assert.deepEqual(banners, ['Killed by Rebel Trooper'], 'the death banner names the killer');
}

// Bug 27: a peer who leaves while his soldier is on its way leaves no ghost.
{
  const PEER2 = 9;
  HN.peers.add(PEER2);
  session(PEER2);
  const cls = { company: { name: 'Trooper_Co' }, unit: troopT, cost: 0 };
  hsh.classes = () => [cls];
  let seat = null;
  const dropped = [];
  hsh.waves = { on: () => true, waiting: () => false, launchIn: () => 4, add: e => (seat = e), drop: who => dropped.push(who) };
  const coming = hsh.remoteDeploy(PEER2, 'Trooper_Co', 10, 10, 0, () => {});
  assert(seat, 'he waits for a dropship');
  sessions.get(0).h.leave(PEER2);
  assert.deepEqual(dropped, [PEER2], 'leaving gives up his dropship seats');
  const lands = make(hw, troopT, 10, 10, 0, { kind: 'INFANTRY', foot: true });
  lands.squad.noAI = true;
  lands.squad.selectable = false;
  seat.resolve(lands);
  assert.equal(await coming, null, 'the soldier that lands is not his');
  assert(!lands.remote && !hsh.remotes.has(PEER2), 'and is bound to nobody');
  assert.equal(lands.squad.noAI, false, 'the AI has him');

  // The real waves: an unlaunched seat is given up and the deploy ends.
  const ws = new ShuttleWaves({ world: hw, cfg: {}, game: { shooterNet: null }, isDummy: () => false });
  const ended = [];
  const F = { key: 1, side: 0, load: [], inside: new Map(), landed: false, launched: false };
  ws.flights.set(1, F);
  F.load.push({ who: PEER2, sid: 'p9', resolve: u => ended.push(u) }, { who: 'bot', sid: 'b1' });
  ws.queues = [[{ who: PEER2, car: true, resolve: u => ended.push(u) }], undefined];
  ws.drop(PEER2);
  assert.deepEqual(
    F.load.map(e => e.sid),
    ['b1'],
    'his seat is gone from the flight'
  );
  assert.equal(ws.queues[0].length, 0, 'and from the queue');
  assert.deepEqual(ended, [null, null], 'both of his deploys end');

  // The slow spawn: the client is told to keep waiting; a body that turned up after it gave up is his again.
  HN.peers.add(PEER2);
  hsh.waves = { on: () => false };
  const notes = [];
  let made = null;
  hsh.spawnClass = async () => {
    made = make(hw, troopT, 30, 30, 0, { kind: 'INFANTRY', foot: true });
    return made.squad;
  };
  const u = await hsh.remoteDeploy(PEER2, 'Trooper_Co', 30, 30, 0, n => notes.push(n));
  assert.equal(u, made);
  assert.deepEqual(notes, [{}], 'the client hears to keep waiting');
  assert.equal(hsh.remotes.get(PEER2), made);
  const again = await hsh.remoteDeploy(PEER2, 'Trooper_Co', 30, 30, 0, n => notes.push(n));
  assert.equal(again, made, 'a deploy while his old body lives hands him that body, not a refusal');

  // Two deploys on their way at once (his client gave up on the first and asked again): the first body to arrive
  // is his, the other stays with the AI, whichever order they land in.
  const PEER3 = 10;
  HN.peers.add(PEER3);
  session(PEER3);
  for (const firstLands of [true, false]) {
    const waits = [];
    hsh.spawnClass = () =>
      new Promise(res => {
        const m = make(hw, troopT, 40, 40, 0, { kind: 'INFANTRY', foot: true });
        waits.push(() => res(m.squad));
      });
    const old = hsh.remotes.get(PEER3);
    if (old) old.dead = true;
    const d1 = hsh.remoteDeploy(PEER3, 'Trooper_Co', 40, 40, 0, () => {}),
      d2 = hsh.remoteDeploy(PEER3, 'Trooper_Co', 40, 40, 0, () => {});
    await Promise.resolve();
    assert.equal(waits.length, 2, 'both spawns are on their way');
    const order = firstLands ? [0, 1] : [1, 0];
    waits[order[0]]();
    const a = await (firstLands ? d1 : d2);
    waits[order[1]]();
    const b = await (firstLands ? d2 : d1);
    assert.equal(b, a, 'the later deploy hands him the body he already has');
    assert.equal(hsh.remotes.get(PEER3), a);
    const others = hw.units.filter(u => u.x === 40 && u !== a && !u.dead);
    assert.equal(others.length, 1);
    assert(!others[0].remote && !others[0].squad.noAI, 'the later body is no ghost: the AI has it');
    others[0].dead = true;
  }

  // A plain deploy while a hero of his still lives: he asked for a trooper, so he gets one and the hero goes to the AI.
  const hero = hsh.remotes.get(PEER3);
  hero.remote.hero = true;
  hsh.spawnClass = async () => make(hw, troopT, 50, 50, 0, { kind: 'INFANTRY', foot: true }).squad;
  const trooper = await hsh.remoteDeploy(PEER3, 'Trooper_Co', 50, 50, 0, () => {});
  assert(trooper && trooper !== hero, 'he gets the trooper he asked for');
  assert(!hero.remote && hero.squad.noAI === false, 'and the hero is the AI\'s');
}

console.log('shooter net ok');
process.exit(0);
