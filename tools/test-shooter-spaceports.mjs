// Our extras on upstream's space Battlefront (spaceports.js), a block each. Runs without the game data, with a small
// DOM stub.
import assert from 'node:assert/strict';

const classes = () => ({ add() {}, remove() {}, toggle() {}, contains: () => false });
globalThis.window ??= globalThis;
globalThis.addEventListener ??= () => {};
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.location ??= { search: '' };
globalThis.document ??= { body: { classList: classes() }, pointerLockElement: null, exitPointerLock() {} };

const THREE = await import('three');
const { db } = await import('../public/js/gamedata.js');
const { World } = await import('../public/js/game/sim.js');
const { SpaceShooter } = await import('../public/js/game/spaceshooter.js');
const { SpaceDirector } = await import('../public/js/game/spacefleet.js');
const { SpaceNet } = await import('../public/js/game/spacenet.js');
const { routedPart, partLoss, fixedFleets } = await import('../public/js/game/spaceports.js');

// damage tables are not loaded here: every damage type does full damage
db.armorMod ??= new Map();
db.constants ??= { num: (k, d) => d, str: () => '', bool: () => false };

const team = { id: 0, players: [] },
  foes = { id: 1, players: [] },
  player = { id: 0, team, human: true },
  enemy = { id: 1, team: foes };
const craft = (o = {}) => ({
  id: Math.random(),
  x: 0,
  y: 0,
  z: 0,
  heading: 0,
  pitch: 0,
  roll: 0,
  speed: 50,
  maxSpeed: 100,
  health: 100,
  maxHealth: 100,
  shield: 0,
  maxShield: 0,
  isFighter: true,
  player,
  mods: { damageTaken: 1 },
  statuses: [],
  hardpoints: [],
  weapons: [],
  abilities: [],
  proxies: [],
  type: { name: 'X-wing', num: (k, d) => d, str: () => '', bool: () => false, tuples: () => [] },
  name: 'X-wing',
  setOrder() {},
  syncObj() {},
  ...o
});

// A world that runs the simulation's own damage (sim.js damage and applyDamage) with its side effects stubbed.
const world = Object.assign(Object.create(World.prototype), {
  time: 10,
  units: [],
  squads: [],
  players: [player, enemy],
  fx: { hit() {}, shieldHit() {}, explosion() {} },
  audio: { play() {}, playFor() {} },
  viewerSees: () => false,
  defenseOf: () => 1,
  damageRate: () => 0,
  nextAttackerDecay: () => 1,
  healthVoice() {},
  damageProxies() {},
  dogRemove() {},
  onEvent() {}
});

const shooter = (o = {}) => {
  const s = Object.assign(Object.create(SpaceShooter.prototype), {
    game: { world, human: player, ui: { select() {} }, setup: {} },
    world,
    r: { camera: new THREE.PerspectiveCamera(60, 1, 1, 1e6), dom: null },
    state: 'fly',
    keys: new Set(),
    lastBy: new WeakMap(),
    hits: new WeakMap(),
    stats: { dealt: 0, hits: 0, streak: 0, bestStreak: 0, flown: [] },
    score: { kills: 0, assists: 0, deaths: 0, points: 0 },
    marks: [],
    popups: [],
    feed: [],
    killMarks: [],
    arcsHurt: [],
    dust: [],
    inside: new Set(),
    fleet: new Map(),
    volleyOwed: [],
    guns: [],
    gun2: [],
    flash: { text: '', until: 0 },
    cam: {
      dist: 1,
      yaw: 0,
      pitch: 0,
      lookYaw: 0,
      lookPitch: 0,
      ready: true,
      shake: 0,
      q: new THREE.Quaternion(),
      pos: new THREE.Vector3()
    },
    q: new THREE.Quaternion(),
    qPrev: new THREE.Quaternion(),
    qShow: new THREE.Quaternion(),
    vel: new THREE.Vector3(),
    av: { p: 0, y: 0, r: 0 },
    stick: { x: 0, y: 0 },
    pow: [2, 2],
    sys: 2,
    deploy: { classList: classes() },
    director: { claim() {}, wingmen() {} },
    tones: [],
    tone(k) {
      this.tones.push(k);
    },
    sound() {},
    rumble() {},
    lockPointer() {},
    dropRtsCams() {},
    toggleHelp() {},
    renderHelp() {},
    stopEngine() {},
    announceDeath() {},
    credit() {},
    ...o
  });
  return s;
};

// 1. A hit on a hardpoint: the part loses health, the hull and shield do not, and the hit still counts.
{
  const me = craft(),
    ship = craft({ isFighter: false, player: { id: 1, team: foes }, health: 5000, maxHealth: 5000, name: 'Victory', hpDriven: true }),
    part = {
      destroyable: true,
      alive: true,
      health: 300,
      maxHealth: 300,
      unit: ship,
      kind: 'HARD_POINT_WEAPON_LASER',
      def: { str: () => '' },
      worldPos() {}
    },
    gun = { unit: ship, route: part };
  ship.hardpoints = [part];
  ship.type = { ...ship.type, tuples: () => [] };
  assert.equal(routedPart(ship, { hp: gun }), part);
  assert.equal(routedPart(ship, { hp: { unit: me, route: part } }), null, 'a hardpoint of another unit is not routed');
  assert.equal(routedPart(ship, {}), null);
  assert.equal(partLoss(part, 300), 0);
  assert.equal(partLoss(null, 300), 0);

  const s = shooter({ me, kind: 'fighter', target: ship });
  s.hook();
  world.damage(ship, 40, { from: me, attacker: player, hp: gun, damageType: 'Damage_Default' });
  assert.equal(ship.health, 5000, 'the hull does not move: the shot went to the part');
  assert.equal(part.health, 260);
  assert.equal(s.stats.dealt, 40, 'the hit on the part is credited');
  assert.equal(s.stats.hits, 1);
  assert.equal(s.marks.length, 1, 'a hit marker shows');
  assert.deepEqual(s.tones, ['hit']);
  assert.equal(s.hits.get(ship), world.time, 'the hit opens the assist window');

  // the part is destroyed by the next shot: what it had left counts, not the overkill
  world.damage(ship, 1000, { from: me, attacker: player, hp: gun, damageType: 'Damage_Default' });
  assert.equal(part.alive, false);
  assert.equal(s.stats.dealt, 300);

  // a destroyed part takes nothing (sim.js returns early), and nothing is credited
  world.damage(ship, 50, { from: me, attacker: player, hp: gun, damageType: 'Damage_Default' });
  assert.equal(s.stats.dealt, 300);
  assert.equal(s.stats.hits, 2);

  // a plain hull hit still counts as before
  world.damage(ship, 25, { from: me, attacker: player, damageType: 'Damage_Default' });
  assert.equal(ship.health, 4975);
  assert.equal(s.stats.dealt, 325);

  // someone else's shot at the part credits nobody
  const other = craft();
  part.alive = true;
  part.health = 300;
  world.damage(ship, 40, { from: other, attacker: player, hp: gun, damageType: 'Damage_Default' });
  assert.equal(part.health, 260);
  assert.equal(s.stats.dealt, 325);
  s.unhook();
  assert.equal(Object.prototype.hasOwnProperty.call(world, 'damage'), false, 'unhook puts the simulation back');
}

// 1b. The host of a multiplayer game sends another player their hits on a hardpoint, as its own pilot's count.
{
  const w = Object.assign(Object.create(World.prototype), world, { units: [], squads: [], spawn() {}, splitSquad() {} }),
    sent = [],
    net = Object.assign(Object.create(SpaceNet.prototype), {
      world: w,
      game: { gameOver() {} },
      events: [],
      spawns: [],
      remote: new Map(),
      session: { send: (peer, m) => sent.push([peer, m]) }
    });
  net.hookHost();
  net.unhookProto();
  const pilot = { isRemote: true, peer: 'p2' },
    their = craft({ pilot }),
    ship = craft({ isFighter: false, player: enemy, health: 5000, maxHealth: 5000, name: 'Victory', hpDriven: true }),
    part = {
      destroyable: true,
      alive: true,
      health: 300,
      maxHealth: 300,
      unit: ship,
      kind: 'HARD_POINT_WEAPON_LASER',
      def: { str: () => '' },
      worldPos() {}
    },
    gun = { unit: ship, route: part };
  pilot.me = their;
  ship.hardpoints = [part];
  w.damage(ship, 40, { from: their, attacker: player, hp: gun, damageType: 'Damage_Default' });
  assert.equal(ship.health, 5000);
  assert.equal(part.health, 260);
  assert.deepEqual(sent, [['p2', { k: 'ss-hit', t: ship.id, l: 40, s: 0 }]], 'the hit on the part goes back to its pilot');
  w.damage(ship, 25, { from: their, attacker: player, damageType: 'Damage_Default' });
  assert.deepEqual(sent.at(-1), ['p2', { k: 'ss-hit', t: ship.id, l: 25, s: 0 }], 'a hull hit as before');
}

// 2. The lead of the player's squadron dies: the next fighter takes over with the player's choices kept.
{
  const a = craft({ name: 'Red 1' }),
    b = craft({ name: 'Red 2', x: 30 }),
    c = craft({ name: 'Red 3', x: 60 }),
    q = { isSquad: true, name: 'Red Squadron', fighters: [a, b, c], player, type: a.type, abilities: [], setOrder() {}, noAI: false };
  for (const f of q.fighters) f.squad = q;
  const killer = craft({ name: 'TIE Interceptor', player: enemy }),
    ship = craft({ isFighter: false, player: enemy, name: 'Tartan' }),
    s = shooter({ applied: 0 });
  s.applyPower = function () {
    this.applied++;
  };
  s.take(q);
  assert.equal(s.me, a);
  assert.equal(s.state, 'fly');
  s.throttle = 0.9;
  s.wingMode = 'attack';
  s.fireAtWill = false;
  s.pow = [1, 3];
  s.target = ship;
  s.hurtBy = killer;
  s.flash.text = '';
  // what sim.js kill does to the squadron before the shooter hears of it
  a.dead = true;
  q.fighters = q.fighters.filter(f => f !== a);
  s.died(a);
  assert.equal(s.state, 'fly', 'no death screen');
  assert.equal(s.me, b, 'the next fighter is flown');
  assert.equal(s.ent, q);
  assert.equal(s.sq, q);
  assert.equal(b.pilot, s);
  assert.equal(q.pilot, s);
  assert.equal(a.pilot, null, 'the lost lead is let go');
  assert.equal(q.noAI, true);
  assert.equal(s.throttle, 0.9);
  assert.equal(s.wingMode, 'attack');
  assert.equal(s.fireAtWill, false);
  assert.deepEqual(s.pow, [1, 3]);
  assert.equal(s.target, ship);
  assert.equal(s.score.deaths, 0, 'the squadron flies on: no death');
  assert.equal(s.flash.text, 'Your wingman takes the lead');
  assert.match(s.feed.at(-1).text, /Your lead fighter was shot down by TIE Interceptor/);

  // the last one down is a death as before
  b.dead = true;
  q.fighters = q.fighters.filter(f => f !== b);
  s.died(b);
  assert.equal(s.me, c);
  c.dead = true;
  q.fighters = [];
  q.dead = true;
  s.r.cameraOverride = null;
  s.died(c);
  assert.equal(s.state, 'dead');
  assert.equal(s.me, null);
  assert.equal(s.score.deaths, 1);
  assert.equal(typeof s.r.cameraOverride, 'function');

  // a lone craft, a multiplayer page and leaving the battle area go to the death screen
  for (const how of ['alone', 'net', 'oob']) {
    const x = craft(),
      y = craft(),
      r = { isSquad: true, name: 'Blue', fighters: how === 'alone' ? [x] : [x, y], player, type: x.type, abilities: [], setOrder() {} },
      t = shooter();
    t.applyPower = () => {};
    for (const f of r.fighters) f.squad = r;
    t.take(r);
    if (how === 'net') t.net = { role: 'host' };
    if (how === 'oob') t.oobKill = true;
    x.dead = true;
    r.fighters = r.fighters.filter(f => f !== x);
    if (!r.fighters.length) r.dead = true;
    t.died(x);
    assert.equal(t.state, 'dead', how);
    assert.equal(t.score.deaths, 1, how);
  }
}

// 2b. The same through the simulation: the killing shot (or collision) runs through the shooter's damage and kill
// hooks, and the hit that killed the lead is not felt by the wingman who takes over.
{
  const own = Object.prototype.hasOwnProperty.call(world, 'kill');
  // what sim.js kill does to the squadron, without the rest of the simulation
  world.kill = u => {
    u.dead = true;
    const q = u.squad;
    if (q) {
      q.fighters = q.fighters.filter(f => f !== u);
      if (!q.fighters.length) q.dead = true;
    }
  };
  const still = (s, how) => {
    assert.equal(s.pain, 0, `${how}: no pain on the new lead`);
    assert.equal(s.cam.shake, 0, `${how}: no shake`);
    assert.deepEqual(s.av, { p: 0, y: 0, r: 0 }, `${how}: no spin`);
    assert.equal(s.arcsHurt.length, 0, `${how}: no damage arc`);
    assert.equal(s.hurtBy, null, `${how}: nobody has hit the new lead`);
  };
  const squad = () => {
    const a = craft({ name: 'Red 1' }),
      b = craft({ name: 'Red 2', x: 30 }),
      q = { isSquad: true, name: 'Red Squadron', fighters: [a, b], player, type: a.type, abilities: [], setOrder() {} };
    for (const f of q.fighters) f.squad = q;
    const s = shooter();
    s.applyPower = () => {};
    s.take(q);
    s.hook();
    return { a, b, s };
  };
  const tie = craft({ name: 'TIE Fighter', player: enemy, x: 400 });

  // shot down
  {
    const { a, b, s } = squad();
    world.damage(a, 5000, { from: tie, attacker: enemy, x: tie.x, y: 0, z: 0, damageType: 'Damage_Default' });
    assert.equal(a.dead, true);
    assert.equal(s.me, b, 'the wingman takes over');
    assert.equal(s.state, 'fly');
    still(s, 'shot');
    assert.match(s.feed.at(-1).text, /shot down by TIE Fighter/);
    // the new lead still feels a hit of its own
    world.damage(b, 10, { from: tie, attacker: enemy, x: tie.x, y: 0, z: 0, damageType: 'Damage_Default' });
    assert(s.pain > 0);
    assert.equal(s.hurtBy, tie);
    s.unhook();
  }

  // a collision, as the fighter's flight step runs it
  {
    const { a, b, s } = squad(),
      hull = craft({ isFighter: false, name: 'Star Destroyer', player: enemy });
    s.crashed = hull;
    world.damage(a, 5000, { damageType: 'Damage_Default', attacker: null, x: a.x, y: a.y, z: a.z });
    s.crashed = null;
    assert.equal(s.me, b);
    still(s, 'collision');
    assert.match(s.feed.at(-1).text, /lost in a collision/);
    s.unhook();
  }
  if (!own) delete world.kill;
}

// 3. The kill cam: a beat on the blast, then the camera circles the live killer; with the killer gone (or a
// collision) upstream's orbit of the wreck.
{
  const killer = craft({ x: 2000, y: 0, z: 100, visualRadius: 10, player: enemy }),
    s = shooter({ state: 'dead', hurtBy: killer, killer: `by ${killer.name}`, deathPos: new THREE.Vector3(0, 0, 0) }),
    cam = s.r.camera,
    toward = () => {
      const d = new THREE.Vector3();
      cam.getWorldDirection(d);
      return d;
    };
  s.deathAt = performance.now() - 200;
  s.deadCamera(1 / 60);
  assert(toward().x < 0.5, 'first the camera looks at the blast');
  s.deathAt = performance.now() - 2000;
  for (let i = 0; i < 400; i++) s.deadCamera(1 / 30);
  const look = new THREE.Vector3(killer.x, killer.y, killer.z).sub(cam.position).normalize();
  assert(toward().dot(look) > 0.999, 'then it looks at the killer');
  assert(cam.position.distanceTo(new THREE.Vector3(killer.x, killer.y, killer.z)) < 200, 'from close by');
  killer.dead = true;
  for (let i = 0; i < 400; i++) s.deadCamera(1 / 30);
  assert(cam.position.distanceTo(s.deathPos) < 600, 'the killer gone, back to the wreck');
  const d = toward(),
    at = s.deathPos.clone().sub(cam.position).normalize();
  assert(d.dot(at) > 0.999);
}

// 3b. The kill cam as a death really comes: through the shooter's damage and kill hooks, with the crash and
// battle-edge flags set only for the killing call. An earlier hit that did not kill gets no kill cam.
{
  const own = Object.prototype.hasOwnProperty.call(world, 'kill');
  world.kill = u => {
    u.dead = true;
  };
  const tie = craft({ name: 'TIE Fighter', player: enemy, x: 2000, z: 100, visualRadius: 10 }),
    hull = craft({ isFighter: false, name: 'Star Destroyer', player: enemy, x: -500 });
  const fly = () => {
    const me = craft({ name: 'X-wing' }),
      q = { isSquad: true, name: 'Red Squadron', fighters: [me], player, type: me.type, abilities: [], setOrder() {} },
      s = shooter();
    me.squad = q;
    s.applyPower = () => {};
    s.take(q);
    s.hook();
    // the TIE grazes the player, who flies on
    world.damage(me, 10, { from: tie, attacker: enemy, x: tie.x, y: 0, z: 0, damageType: 'Damage_Default' });
    assert.equal(s.hurtBy, tie);
    assert.equal(me.dead, undefined);
    return { me, s };
  };
  const watch = s => {
    const cam = s.r.camera,
      d = new THREE.Vector3();
    s.deathAt = performance.now() - 2000;
    for (let i = 0; i < 400; i++) s.r.cameraOverride(1 / 30);
    cam.getWorldDirection(d);
    return { cam, d };
  };
  const onWreck = (s, how) => {
    const { cam, d } = watch(s);
    assert(cam.position.distanceTo(s.deathPos) < 600, `${how}: the camera stays on the wreck`);
    assert(d.dot(s.deathPos.clone().sub(cam.position).normalize()) > 0.999, `${how}: looking at it`);
  };

  {
    const { me, s } = fly();
    s.crashed = hull;
    world.damage(me, 5000, { damageType: 'Damage_Default', attacker: null, x: me.x, y: me.y, z: me.z });
    s.crashed = null;
    assert.equal(s.state, 'dead');
    assert.equal(s.killer, 'Collision with Star Destroyer');
    onWreck(s, 'collision');
    s.unhook();
  }
  {
    const { me, s } = fly();
    s.oobKill = true;
    world.kill(me);
    s.oobKill = false;
    assert.equal(s.state, 'dead');
    assert.equal(s.killer, 'Left the battle area');
    onWreck(s, 'battle edge');
    s.unhook();
  }
  {
    const { me, s } = fly();
    world.damage(me, 5000, { from: tie, attacker: enemy, x: tie.x, y: 0, z: 0, damageType: 'Damage_Default' });
    assert.equal(s.killer, 'by TIE Fighter');
    const { cam, d } = watch(s),
      at = new THREE.Vector3(tie.x, tie.y, tie.z);
    assert(cam.position.distanceTo(at) < 200, 'shot down: the camera circles the killer');
    assert(d.dot(at.sub(cam.position).normalize()) > 0.999);
    s.unhook();
  }
  if (!own) delete world.kill;
}

// 4. Instant and Combined battles keep the fleets that came, as galactic conquest does: no refill, waves, warships
// from nothing or ticket victory. Skirmish still refills.
{
  assert.equal(fixedFleets({}), false);
  assert.equal(fixedFleets(null), false);
  assert.equal(fixedFleets({ campaign: {} }), true);
  assert.equal(fixedFleets({ instant: { armies: [] } }), true);
  assert.equal(fixedFleets({ instant: {}, combined: { land: 'x.ted' } }), true);
  const run = setup => {
    const w = { time: 100, units: [], squads: [], players: [] },
      D = new SpaceDirector({ game: { setup, speed: 1 }, world: w, cfg: {} }),
      calls = [];
    for (const k of [
      'fill',
      'navy',
      'waves',
      'levelUp',
      'refreshCrafts',
      'outOfTickets',
      'countCraft',
      'pace',
      'split',
      'organize',
      'taskForces'
    ])
      D[k] = () => calls.push(k);
    D.sides = new Map();
    D.step(1 / 30);
    return { D, w, calls };
  };
  for (const setup of [{ instant: { armies: [] } }, { instant: {}, combined: { land: 'x.ted' } }, { campaign: {} }]) {
    const { D, w, calls } = run(setup);
    assert.equal(D.conquest, true);
    for (const k of ['fill', 'navy', 'waves', 'levelUp', 'outOfTickets']) assert(!calls.includes(k), `${JSON.stringify(setup)}: no ${k}`);
    assert(calls.includes('countCraft'), 'the score bar counts the craft left');
    assert.equal(w.carrierGate, undefined, 'carriers launch as the battle says');
    assert.equal(w.buildGate, undefined);
  }
  const { D, calls } = run({});
  assert.equal(D.conquest, false);
  for (const k of ['fill', 'navy', 'waves', 'outOfTickets']) assert(calls.includes(k), `skirmish: ${k}`);

  // auto resolve still settles an Instant Battle, from the craft in the field only (no ticket reserves)
  const w = {
      time: 100,
      units: [],
      squads: [],
      players: [],
      checkVictory(t) {
        this.lost.push(t);
      },
      lost: []
    },
    D2 = new SpaceDirector({ game: { setup: { instant: {} } }, world: w, cfg: {} });
  D2.sides = new Map([
    [team, { team, tickets: 40, types: [], players: [player] }],
    [foes, { team: foes, tickets: 40, types: [], players: [enemy] }]
  ]);
  assert.equal(D2.resolveSkirmish(player), true);
  const D3 = new SpaceDirector({ game: { setup: { campaign: {} } }, world: w, cfg: {} });
  D3.sides = D2.sides;
  assert.equal(D3.resolveSkirmish(player), false, 'a galactic battle resolves by the campaign');
}

console.log('test-shooter-spaceports: ok');
// spacenet.js brings in aidebug.js, whose sync timer runs while a document exists
process.exit(0);
