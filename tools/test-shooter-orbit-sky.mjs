import assert from 'node:assert/strict';
// Battlefront orbit rules over upstream's sky (orbitfront.js, skywar.js, skybattle.js, shootersave.js), without the
// game's files: a few made-up ship types stand in for the real ones.
globalThis.window ??= globalThis;
globalThis.addEventListener ??= () => {};
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.fetch = async () => new Response(null, { status: 404 });
const { db } = await import('../public/js/gamedata.js');
const { registerDynamicMaps } = await import('../public/js/ted.js');
const { OrbitFront, orbitSkyPlan } = await import('../public/js/game/orbitfront.js');
const { noSkyShipsInConquest, skyShipsPerType } = await import('../public/js/game/skywar.js');
const { SkyBattle } = await import('../public/js/game/skybattle.js');
const { shooterSnapshot, restoreShooter } = await import('../public/js/game/shootersave.js');

// the types whose model the sky battle asked for (modelsForType): what it is about to fly
const asked = new Set();
const type = (name, tier) => {
  const t = {
    name,
    str: k => (k === 'Space_Model_Name' ? (asked.add(name), 'M_' + name) : ''),
    has: () => false,
    list: () => [],
    tuples: () => [],
    num: (_, d) => d,
    categories: () => new Set(tier ? [tier] : [])
  };
  db.types.set(name.toUpperCase(), t);
  return t;
};
db.constants = { num: (_, d) => d, str: () => '' };
type('Star_Destroyer', 'CAPITAL');
type('Victory_Destroyer', 'FRIGATE');
type('Tartan_Patrol_Cruiser', 'CORVETTE');
type('Landing_Craft', 'TRANSPORT');
for (const [name, bombard] of [
  ['EMPIRE', ['Star_Destroyer Victory_Destroyer']],
  ['REBEL', []]
])
  db.factions.set(name, { name, str: () => '', list: k => (k === 'Bombardment_Required_Orbital_Ships' ? bombard : []) });

// a galactic battle over planet 3 (the way landBattleSetup builds it), the Empire invading
const tuple = n => [n, null, -1, {}];
const campaign = empire => ({
  planet: 3,
  sides: ['Empire', 'Rebel'],
  attacker: { side: 0, units: [] },
  defender: { side: 1, units: [] },
  galaxy: {
    time: 1000,
    planets: Object.assign([], { 3: { owner: 'Rebel' } }),
    fleets: [{ owner: 'Empire', planet: 3, leg: null, units: empire.map(tuple) }]
  }
});
const stub = ({ setup, cfg = {}, client = false }) => {
  const sh = {
    world: { time: 1, units: [], points: [], orbitals: [{ present: true, readyAt: 0, countdownStart: 0 }] },
    cfg,
    netClient: client,
    game: { factions: ['EMPIRE', 'REBEL'], teams: [0, 1], setup },
    waves: { on: () => true, sent: [0, 0] }
  };
  sh.game.shooter = sh;
  sh.orbit = new OrbitFront(sh);
  return sh;
};

{
  // Nobody holds the orbit of a galactic battle (transports alone): nothing is up there, so the sky stays empty as
  // upstream has it, with no made-up dogfighters or strafing runs.
  const sh = stub({ setup: { mode: 'land', skyShips: 3, campaign: campaign(['Landing_Craft', 'Landing_Craft']) } });
  assert.equal(sh.orbit.role(0), 'open');
  assert.equal(sh.orbit.role(1), 'open');
  assert.equal(sh.orbit.skyOn(), false, 'an open orbit gives a galactic battle no sky');
  assert.equal(noSkyShipsInConquest(sh.game), true);
  assert.equal(skyShipsPerType(sh.game), 0);
  // a client agrees once the host's record is in
  const csh = stub({ setup: { mode: 'land', skyShips: 3, campaign: campaign(['Landing_Craft']) }, client: true });
  csh.orbit.netRec(JSON.parse(JSON.stringify(sh.orbit.netOut())));
  assert.equal(noSkyShipsInConquest(csh.game), true);
  // a warship over it: the sky shows it
  const held = stub({ setup: { mode: 'land', skyShips: 3, campaign: campaign(['Landing_Craft', 'Victory_Destroyer']) } });
  assert.equal(held.orbit.role(0), 'hold');
  assert.equal(noSkyShipsInConquest(held.game), false);
  assert.equal(skyShipsPerType(held.game), 3);
  // a Combined battle is no conquest: its open orbit leaves the sky its own, as before
  const combined = stub({ setup: { mode: 'land', orbit: { v: 1, src: 'combined', defender: 1, teams: [{ ships: [] }, { ships: [] }] } } });
  assert.equal(noSkyShipsInConquest(combined.game), false);
}

// The sky battle's start (SkyBattle.start), on a made-up map: what each screen flies, up to the models it loads.
registerDynamicMaps({ is: () => true, load: async () => ({}) });
const battle = sh => {
  const B = Object.create(SkyBattle.prototype);
  B.sky = { sh, sides: [{ side: 0 }, { side: 1 }], mapSide: 3000, homes: new Map() };
  B.game = sh.game;
  // stop once the models are loaded: the World needs the game's files
  B.gone = true;
  return B;
};
const fleet = ['Star_Destroyer', 'Victory_Destroyer', 'Victory_Destroyer', 'Tartan_Patrol_Cruiser'];
{
  const sh = stub({ setup: { mode: 'land', skyShips: 3, campaign: campaign(fleet) } });
  let info = null;
  const fill = sh.orbit.fillSky.bind(sh.orbit);
  sh.orbit.fillSky = (i, perType) => {
    fill(i, perType);
    info = JSON.parse(JSON.stringify(i));
  };
  asked.clear();
  await battle(sh).start();
  assert.equal(info.orbit, 1);
  assert.equal(info.plan[0].ships.length, 3, 'the holder flies three hulls at once');
  assert.deepEqual(info.plan[1].ships, [], 'nothing over the defender');
  assert.deepEqual(info.plan[0].reserve, ['Tartan_Patrol_Cruiser'], 'the rest waits in orbit');
  assert(asked.has('Tartan_Patrol_Cruiser'), "the host loads the waiting hull's model too");

  // a client runs the host's info (whatever its own setting says) and flies the same: one fleet alone, its reserve
  const csh = stub({ setup: { mode: 'land', skyShips: 3, campaign: campaign(fleet) }, cfg: { orbit: false }, client: true });
  asked.clear();
  await battle(csh).start(JSON.parse(JSON.stringify(info)));
  assert(asked.has('Tartan_Patrol_Cruiser'), "the client's plan keeps the reserve");

  // two empty fleets still cannot fight; without the rules one empty fleet cannot either (upstream's rule)
  const empty = { ...info, plan: info.plan.map(P => ({ ...P, ships: [], reserve: [] })) };
  await assert.rejects(battle(csh).start(empty), /no warships/);
  const plain = { ...info, orbit: undefined };
  await assert.rejects(battle(csh).start(plain), /no warships/);
}

// Losses survive a save: a load builds the sky again from the record, less the hulls lost up there before, and a
// bombardment that went with its last ship stays gone.
// what the land save's Battlefront part reads and writes on a shooter with nobody deployed
const saveable = sh =>
  Object.assign(sh, {
    crewed: new Set(),
    conquest: null,
    ledger: new Map(),
    names: new Map(),
    nameCount: [],
    dummyOf: new Map(),
    history: [],
    historyAt: 0,
    bleedAt: 0,
    lowWarned: {},
    tickets: null,
    ticketStart: 100,
    fieldCap: () => 40,
    losses: [],
    stats: { heads: 0, vehicles: 0 },
    gun: {},
    state: 'deploy'
  });
{
  const setup = { mode: 'land', skyShips: 3, campaign: campaign(['Star_Destroyer', 'Victory_Destroyer', 'Tartan_Patrol_Cruiser']) };
  const sh = saveable(stub({ setup }));
  assert.deepEqual(orbitSkyPlan(sh, 0).hulls, ['Star_Destroyer', 'Victory_Destroyer', 'Tartan_Patrol_Cruiser']);
  assert.equal(shooterSnapshot(sh, () => null).orbit, null, 'nothing lost: nothing saved');
  // the sky battle loses the Star Destroyer while the Victory flies, then the Victory: bombardment ends with it
  const T = n => db.type(n),
    p = { live: [{ type: T('Victory_Destroyer') }], reserve: [T('Tartan_Patrol_Cruiser')] },
    B = { lost: [] };
  sh.orbit.skyLost(0, T('Star_Destroyer'), p, B);
  assert.equal(sh.world.orbitals[0].present, true, 'the Victory still flies');
  p.live = [];
  sh.orbit.skyLost(0, T('Victory_Destroyer'), p, B);
  assert.equal(sh.world.orbitals[0].present, false, 'the last bombard ship down: no bombardment');

  // save and load (the land save brings the orbitals back as they were)
  const saved = JSON.parse(JSON.stringify(shooterSnapshot(sh, () => null)));
  const back = saveable(stub({ setup }));
  back.world.orbitals[0].present = false;
  restoreShooter(back, saved, () => null, []);
  const plan = orbitSkyPlan(back, 0);
  assert.deepEqual(plan.hulls, ['Tartan_Patrol_Cruiser'], 'the lost hulls do not fly again');
  assert.equal(plan.capital.name, 'Tartan_Patrol_Cruiser', "nor show as the sky's own capital ship");
  const info = {
    edges: [0, 1, 2, 3],
    plan: [
      { side: 0, ships: [], squads: [] },
      { side: 1, ships: [], squads: [] }
    ]
  };
  back.orbit.fillSky(info, 3);
  assert.deepEqual([info.plan[0].ships, info.plan[0].reserve], [['Tartan_Patrol_Cruiser'], []]);
  assert(back.orbit.bombardLost.has(0), 'the bombardment stays ended');
  // the losses go on adding up after the load
  back.orbit.skyLost(0, T('Tartan_Patrol_Cruiser'), { live: [], reserve: [] }, { lost: [] });
  assert.deepEqual(orbitSkyPlan(back, 0).hulls, []);
  assert.equal(back.world.orbitals[0].present, false);
}

console.log('test-shooter-orbit-sky: ok');
