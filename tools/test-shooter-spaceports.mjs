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
const { routedPart, partLoss } = await import('../public/js/game/spaceports.js');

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

console.log('test-shooter-spaceports: ok');
