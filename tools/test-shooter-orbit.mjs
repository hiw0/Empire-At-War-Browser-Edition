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
const THREE = await import('three');
const { db, loadGameData } = await import('../public/js/gamedata.js');
await loadGameData();
const { gfx } = await import('../public/js/gfx.js');
const { orbitOf, orbitFromCampaign, roleOf, ORBIT, bigShip, tierOf } = await import('../public/js/game/orbitstate.js');
const { OrbitFront } = await import('../public/js/game/orbitfront.js');
const { SkyFleet, SKY } = await import('../public/js/game/skyfleet.js');
const { ShuttleWaves } = await import('../public/js/game/shuttle.js');

// A galactic land battle's campaign block, the way landBattleSetup builds it: snapshot fleet tuples
// [type, carries, marker, flags], the battle's planet, sides [attacker, defender].
const tuple = (type, carries = null) => [type, carries, -1, {}];
const campaign = ({ fleets, planet = {}, time = 1000, raid = false, bombingRun = null }) => ({
  planet: 3,
  sides: ['Empire', 'Rebel'],
  bombingRun,
  attacker: { side: 0, raid, units: [] },
  defender: { side: 1, units: [] },
  galaxy: {
    time,
    planets: Object.assign([], { 3: { owner: 'Rebel', station: null, stationOwner: null, ...planet } }),
    fleets
  }
});

// Fixtures: only fleets resting above the battle's planet count; transports and squadrons are not warships.
{
  const cb = campaign({
    fleets: [
      {
        owner: 'Empire',
        planet: 3,
        leg: null,
        units: [
          tuple('Victory_Destroyer'),
          tuple('Star_Destroyer'),
          tuple('Victory_Destroyer'),
          tuple('TIE_Bomber_Squadron'),
          tuple('Imperial_Landing_Craft', 'Imperial_Stormtrooper_Company')
        ]
      },
      { owner: 'Empire', planet: 3, leg: { a: 3, b: 4 }, units: [tuple('Executor_Super_Star_Destroyer')] },
      { owner: 'Empire', planet: 4, leg: null, units: [tuple('Admonitor_Star_Destroyer')] },
      { owner: 'Rebel', planet: 5, leg: null, units: [tuple('Calamari_Cruiser')] }
    ],
    bombingRun: { owner: 'Empire', type: 'TIE_Bomber_Bombing_Run', count: 1 }
  });
  const R = orbitFromCampaign(cb);
  assert.equal(R.src, 'galactic');
  assert.deepEqual(
    R.teams[0].ships,
    ['Star_Destroyer', 'Victory_Destroyer', 'Victory_Destroyer'],
    'the warships above the planet, one per hull, capital ships first: not the one on a leg nor the one at another planet'
  );
  assert.deepEqual(R.teams[1].ships, [], 'the defender lost its fleet in orbit');
  assert.equal(R.teams[0].bombard, 'Victory_Destroyer', 'the first hull the faction data lists for bombardment');
  assert.deepEqual(R.teams[0].bombers, { type: 'TIE_Bomber_Bombing_Run', count: 1 }, 'the attacker keeps its bombing run');
  assert.equal(R.teams[1].bombers, null, 'the defender has none');
  assert.equal(roleOf(R, 0, false), 'hold', 'the invader holds orbit');
  assert.equal(roleOf(R, 1, true), 'home', 'the defender fights under an enemy orbit at home');
  assert.equal(roleOf(R, 1, false), 'lost', 'which for an invader would be a lost orbit');
  assert.equal(roleOf(R, 5, false), null, 'a team the record does not know has no role');
  assert.equal(R.fresh, false, 'no space battle there yet');
  assert.deepEqual(JSON.parse(JSON.stringify(R)), R, 'the record survives a JSON round trip (save, network)');
  assert(!bigShip(db.type('Imperial_Landing_Craft')) && !bigShip(db.type('TIE_Bomber_Squadron')), 'no transport or squadron is a warship');
}

// A fleet of transports only: nobody has warships, the orbit is open.
{
  const R = orbitFromCampaign(
    campaign({
      fleets: [{ owner: 'Empire', planet: 3, leg: null, units: [tuple('Imperial_Landing_Craft', 'Imperial_Stormtrooper_Company')] }]
    })
  );
  assert.deepEqual(R.teams[0].ships, []);
  assert.equal(roleOf(R, 0, false), 'open', 'transports alone do not hold orbit');
  assert.equal(roleOf(R, 1, true), 'open');
  assert.equal(R.teams[0].bombard, null, 'and give no bombardment');
}

// A raid under an enemy station: the raiders slipped through with transports, the defender holds orbit.
let raidRec;
{
  const cb = campaign({
    raid: true,
    planet: { owner: 'Empire', station: 'Empire_Star_Base_3', stationOwner: 'Empire', lastSpaceConflict: 990 },
    fleets: [{ owner: 'Rebel', planet: 3, leg: null, units: [tuple('Gallofree_Transport', 'Rebel_Infantry_Squad')] }]
  });
  cb.sides = ['Rebel', 'Empire'];
  raidRec = orbitFromCampaign(cb);
  assert.equal(raidRec.raid, true);
  assert.equal(raidRec.teams[1].station, 'Empire_Star_Base_3', "the defender's station");
  assert.equal(raidRec.teams[0].station, null, 'not the raider');
  assert.equal(roleOf(raidRec, 0, false), 'lost', 'the raider lands under a lost orbit');
  assert.equal(roleOf(raidRec, 1, true), 'hold', 'the defender holds it');
  assert.equal(raidRec.fresh, true, 'a space conflict 10 galactic seconds ago is fresh');
}

// Freshness from the planet's last space conflict and the galaxy time, both already in the snapshot.
{
  const at = last => orbitFromCampaign(campaign({ fleets: [], time: 1000, planet: { lastSpaceConflict: last } })).fresh;
  assert.equal(at(1000 - ORBIT.freshWindow + 1), true, 'inside the window');
  assert.equal(at(1000 - ORBIT.freshWindow - 1), false, 'past it');
  assert.equal(at(undefined), false, 'never fought there');
}

// Contested: both sides with warships in orbit.
{
  const R = orbitFromCampaign(
    campaign({
      fleets: [
        { owner: 'Empire', planet: 3, leg: null, units: [tuple('Tartan_Patrol_Cruiser')] },
        { owner: 'Rebel', planet: 3, leg: null, units: [tuple('Nebulon_B_Frigate')] }
      ]
    })
  );
  assert.equal(roleOf(R, 0, false), 'contest');
  assert.equal(roleOf(R, 1, true), 'contest');
  assert.equal(R.teams[0].bombard, null, 'a corvette cannot bombard');
  assert.equal(R.teams[1].bombard, 'Nebulon_B_Frigate', 'a Nebulon-B can');
}

// Where a record comes from.
assert.equal(orbitOf({ mode: 'land' }), null, 'a plain skirmish has no record');
assert.equal(orbitOf(null), null);
assert.equal(orbitOf({ mode: 'land', campaign: { ...campaign({ fleets: [] }), linked: true } }), null, 'a linked campaign battle has none');
assert.equal(orbitOf({ mode: 'land', orbit: raidRec }), raidRec, 'a record given with the setup wins');
assert.equal(orbitOf({ mode: 'land', campaign: campaign({ fleets: [] }) }).src, 'galactic', 'a galactic battle reads its galaxy');
assert.equal(orbitOf({ mode: 'land', campaign: { planet: 3 } }), null, 'no galaxy snapshot, no record');

// The tuning: open and contest keep the shuttle's wave timing.
{
  // shuttle.js WAVE: every 15 s, the first wave at 3 s
  for (const r of ['open', 'contest']) assert(ORBIT[r].every === 15 && ORBIT[r].first === 3, r + ' keeps the wave timing');
  assert(ORBIT.hold.sky === 3 && ORBIT.lost.sky === 0 && ORBIT.home.sky === 0);
}

// The sky over a galactic battle: a stub world as in test-shooter-skyfleet.mjs, the shooter's orbit front on it.
const winCb = campaign({
  fleets: [
    {
      owner: 'Empire',
      planet: 3,
      leg: null,
      units: [
        tuple('Victory_Destroyer'),
        tuple('Star_Destroyer'),
        tuple('Victory_Destroyer'),
        tuple('Tartan_Patrol_Cruiser'),
        tuple('Acclamator_Assault_Ship'),
        tuple('Imperial_Landing_Craft', 'Imperial_Stormtrooper_Company')
      ]
    }
  ]
});
const stub = ({ setup, teams = [0, 1], factions = ['EMPIRE', 'REBEL'], cfg = {}, client = false }) => {
  const scene = new THREE.Scene();
  const sh = {
    world: {
      time: 1,
      n: 150,
      points: [],
      terrain: null,
      scene,
      ally: (a, b) => a === b || teams[a] === teams[b],
      teamColorFor: () => null
    },
    cfg,
    benchN: 0,
    netClient: client,
    game: { factions, teams, setup, map: { playMin: [0, 0], playMax: [3000, 3000] }, paused: false, speed: 1 },
    waves: { on: () => true, zones: () => [], flights: new Map(), visuals: new Map(), room: null },
    home: s => ({ x: teams[s] ? 2700 : 300, y: 1500 }),
    hq: () => null
  };
  sh.orbit = new OrbitFront(sh);
  sh.sky = new SkyFleet(sh);
  return sh;
};
// The sky before orbit rules, pinned: the layout the pre-orbit plan() gave this stub world (side, ship, x, y, z, heading).
const plainRecs = [
  [0, 'Star_Destroyer', -1300, 1500, 2400, 4.71],
  [1, 'Calamari_Cruiser', 4300, 1500, 2400, 1.57]
];
{
  // no record: exactly today's sky
  const sh = stub({ setup: { mode: 'land' } });
  assert.equal(sh.orbit.rec, null);
  assert.equal(sh.orbit.ships(0), undefined);
  assert.equal(sh.orbit.skyCount(0), undefined);
  assert.equal(sh.orbit.line(0), '');
  sh.sky.plan();
  assert.deepEqual(sh.sky.rec(), plainRecs, 'a plain Battlefront skirmish shows the same sky as before');
  sh.sky.dispose();
  // two allies on one home: the second ship 0.9 capital lengths along the edge, as before
  const a = stub({ setup: { mode: 'land' }, teams: [0, 1, 0], factions: ['EMPIRE', 'REBEL', 'EMPIRE'] });
  a.sky.plan();
  assert.deepEqual(a.sky.rec(), [...plainRecs, [2, 'Star_Destroyer', -1300, -300, 2400, 4.71]], "the allies' old spacing");
  a.sky.dispose();
}
{
  // the setting off: no record either
  const sh = stub({ setup: { mode: 'land', campaign: winCb }, cfg: { orbit: false } });
  assert.equal(sh.orbit.rec, null, "'Orbit rules' off");
  sh.sky.plan();
  assert.deepEqual(
    sh.sky.rec().map(r => [r[0], r[1]]),
    [
      [0, 'Star_Destroyer'],
      [1, 'Calamari_Cruiser']
    ],
    'the old sky: one ship a side'
  );
  sh.sky.dispose();
}
let hostRec;
{
  // invading after winning orbit: up to three of the real hull types, the defender's sky empty
  const sh = stub({ setup: { mode: 'land', campaign: winCb } });
  assert.equal(sh.orbit.role(0), 'hold');
  assert.equal(sh.orbit.role(1), 'home');
  assert.deepEqual(
    sh.orbit.ships(0).map(t => t.name),
    ['Star_Destroyer', 'Victory_Destroyer', 'Acclamator_Assault_Ship', 'Tartan_Patrol_Cruiser'],
    'the survivor types, best first: capital ships, then the more numerous frigate'
  );
  assert.deepEqual(sh.orbit.ships(1), [], 'the defender has no hull overhead');
  assert.equal(sh.orbit.skyCount(0), 3);
  sh.sky.plan();
  hostRec = sh.sky.rec();
  assert(
    hostRec.every(r => r[0] === 0),
    'the denied side has no ship in the sky'
  );
  assert.deepEqual(
    hostRec.map(r => r[1]),
    ['Star_Destroyer', 'Victory_Destroyer', 'Acclamator_Assault_Ship'],
    'the holder shows three distinct, named hulls'
  );
  const spots = hostRec.map(r => `${r[2]},${r[3]}`);
  assert.equal(new Set(spots).size, 3, 'each at its own spot along the edge');
  assert(
    hostRec.every(r => r[2] < 300 - 1000),
    'all past the holder home'
  );
  assert.equal(
    sh.orbit.line(0),
    'ORBIT HELD: Imperial Star Destroyer, 2x Victory Cruiser, Acclamator-class Cruiser, ' +
      db.t(db.type('Tartan_Patrol_Cruiser').str('Text_ID')) +
      ' overhead',
    'the deploy line names the fleet overhead'
  );
  assert(
    sh.orbit.line(1).startsWith('ENEMY IN ORBIT: Imperial Star Destroyer'),
    'the defender sees whose fleet looms: ' + sh.orbit.line(1)
  );
  sh.sky.dispose();

  // the lowest detail level: this machine shows one hull, but the host still hands its clients the whole fleet
  const was = gfx.level;
  gfx.level = 0;
  const lo = stub({ setup: { mode: 'land', campaign: winCb } });
  assert.equal(lo.orbit.skyCount(0), 3, 'the layout does not depend on the detail level');
  lo.sky.plan();
  assert.deepEqual(
    lo.sky.ships.map(S => S.list[0].name),
    ['Star_Destroyer'],
    'one hull shown on the lowest detail level'
  );
  assert.deepEqual(lo.sky.rec(), hostRec, 'the whole layout for clients');
  const loc = stub({ setup: { mode: 'land', campaign: winCb }, client: true });
  loc.sky.netFleet(hostRec, loc.orbit.rec);
  assert.equal(loc.sky.ships.length, 1, 'a client on the lowest detail level shows one hull of the host fleet');
  gfx.level = was;
  lo.sky.dispose();
  loc.sky.dispose();

  // the human defends (teams follow the players, not the side index)
  const d = stub({ setup: { mode: 'land', campaign: winCb }, teams: [1, 0], factions: ['REBEL', 'EMPIRE'] });
  assert.equal(d.orbit.role(0), 'home');
  assert.equal(d.orbit.role(1), 'hold');
  d.sky.plan();
  assert(d.sky.rec().length === 3 && d.sky.rec().every(r => r[0] === 1), "the attacker's hulls, over its own edge");
  d.sky.dispose();

  // allies on the holding team: the first side shows the hulls, the other uses them
  const a = stub({ setup: { mode: 'land', campaign: winCb }, teams: [0, 1, 0], factions: ['EMPIRE', 'REBEL', 'EMPIRE'] });
  a.sky.plan();
  assert.deepEqual(
    a.sky.ships.map(S => S.side),
    [0, 0, 0],
    'no second fleet for the ally'
  );
  assert.equal(a.sky.shipOf(2)?.side, 0, "the ally's dropships leave the first side's ship");
  a.sky.dispose();
}
{
  // only a frigate survived: a frigate it is, not the faction's usual capital ship
  const sh = stub({
    setup: {
      mode: 'land',
      campaign: campaign({ fleets: [{ owner: 'Empire', planet: 3, leg: null, units: [tuple('Victory_Destroyer')] }] })
    }
  });
  sh.sky.plan();
  assert.deepEqual(
    sh.sky.rec().map(r => [r[0], r[1]]),
    [[0, 'Victory_Destroyer']],
    'one frigate over the holder, nothing over the defender'
  );
  sh.sky.dispose();
}
{
  // hulls side by side along the edge never overlap: two Rebel capital ships and a frigate, each shown at its class's
  // length with its long axis along the edge
  const sh = stub({
    setup: {
      mode: 'land',
      campaign: campaign({
        fleets: [
          { owner: 'Rebel', planet: 3, leg: null, units: [tuple('Home_One'), tuple('Calamari_Cruiser'), tuple('Calamari_Cruiser'), tuple('Nebulon_B_Frigate')] }
        ]
      })
    },
    factions: ['REBEL', 'EMPIRE']
  });
  sh.sky.plan();
  const recs = sh.sky.rec(),
    len = r => SKY.len[Math.max(0, tierOf(db.type(r[1])))];
  assert.deepEqual(
    recs.map(r => r[1]),
    ['Calamari_Cruiser', 'Home_One', 'Nebulon_B_Frigate'],
    'two capital ships, then the frigate'
  );
  const along = recs.map(r => r[3]).sort((a, b) => a - b),
    byPos = [...recs].sort((a, b) => a[3] - b[3]);
  assert(
    recs.every(r => r[2] === recs[0][2]),
    'all on one line along the edge'
  );
  for (let i = 1; i < byPos.length; i++)
    assert(
      along[i] - along[i - 1] >= (len(byPos[i]) + len(byPos[i - 1])) / 2,
      `neighbours ${byPos[i - 1][1]} and ${byPos[i][1]} are at least half their shown lengths apart: ${along}`
    );
  sh.sky.dispose();
}
{
  // a raid: the defender's station hangs over its edge, the raiders have none
  const sh = stub({ setup: { mode: 'land', orbit: raidRec }, factions: ['REBEL', 'EMPIRE'] });
  sh.sky.plan();
  assert.deepEqual(
    sh.sky.rec().map(r => [r[0], r[1]]),
    [[1, 'Empire_Star_Base_3']],
    "the raid shows the defender's station"
  );
  assert.equal(sh.orbit.line(0), 'ORBIT LOST: enemy Space Station Level 3 overhead');
  sh.sky.dispose();
}
{
  // an open orbit keeps today's sky
  const sh = stub({
    setup: {
      mode: 'land',
      campaign: campaign({ fleets: [{ owner: 'Empire', planet: 3, leg: null, units: [tuple('Imperial_Landing_Craft', 'x')] }] })
    }
  });
  assert.equal(sh.orbit.role(0), 'open');
  sh.sky.plan();
  assert.deepEqual(sh.sky.rec(), plainRecs, 'nobody has warships: the old sky');
  assert.equal(sh.orbit.line(0), 'ORBIT CLEAR: no warships overhead');
  sh.sky.dispose();
}
{
  // a client: the host's 'sky' event gives it the same hulls at the same spots
  const csh = stub({ setup: { mode: 'land', campaign: winCb }, cfg: { shuttle: false }, client: true });
  assert.equal(csh.orbit.line(0), '', "a client shows no orbit line before the host's word");
  const hostOrb = stub({ setup: { mode: 'land', campaign: winCb } }).orbit.rec;
  csh.sky.netFleet(hostRec, JSON.parse(JSON.stringify(hostOrb)));
  assert.deepEqual(
    csh.sky.ships.map(S => [S.side, S.list[0].name, S.x, S.y, S.z, S.heading]),
    hostRec,
    "the client shows the host's hulls"
  );
  assert.deepEqual(csh.sky.rec(), hostRec, 'and would hand the same layout on');
  assert(csh.orbit.line(0).startsWith('ORBIT HELD'), "and the host's orbit line");
  csh.sky.dispose();

  // the host decides: a client with its own 'Orbit rules' off still follows a host that has them on, and the reverse
  const off = stub({ setup: { mode: 'land', campaign: winCb }, cfg: { orbit: false }, client: true });
  off.sky.netFleet(null, hostOrb);
  assert.equal(off.orbit.role(1), 'home', "the host's record, whatever the client's setting");
  const on = stub({ setup: { mode: 'land', campaign: winCb }, client: true });
  on.sky.netFleet(null, null);
  assert.equal(on.orbit.role(1), null, 'the host has no record: neither has the client');
  assert.equal(on.orbit.line(1), '');
  on.sky.netFleet(null, undefined);
  assert.equal(on.orbit.role(1), null, 'a layout without the record keeps what the client has');
  off.sky.dispose();
  on.sky.dispose();
}

// Air superiority: wave pace by orbit role, drops or on foot. A stub shooter as in test-shooter-shuttle.mjs, with the
// orbit front on it; every shuttle launch is a world.reinforce call, every soldier walking in a spawn at a spawn point.
const waveStub = ({ setup, teams = [0, 1], factions = ['EMPIRE', 'REBEL'], client = false }) => {
  const calls = [],
    made = [],
    T = name => ({ name, str: k => (k === 'Company_Transport_Unit' ? 'Craft' : ''), num: (_, d) => d });
  const world = {
    time: 0,
    n: 100,
    points: [],
    transports: [],
    ally: (a, b) => a === b || teams[a] === teams[b],
    nearestOpen: (x, y) => ({ x, y }),
    reinforce: (side, name, x, y, face, landed, opts) => {
      calls.push({ side, name, x, y, at: world.time + opts.hold });
      return Promise.resolve(null);
    },
    landingCraft: async () => null
  };
  const pads = [
    [{ x: 100, y: 100, reinforce: true, side: 0 }],
    [{ x: 900, y: 900, reinforce: true, side: 1 }]
  ];
  const sh = {
    world,
    cfg: {},
    benchN: 0,
    netClient: client,
    state: 'dead',
    game: { shooterNet: null, factions, teams, setup },
    points: s => pads[s] || [],
    home: () => null,
    hq: () => null,
    panel: { style: {} },
    lock: () => {},
    classes: () => [],
    isDummy: () => false,
    realTypes: () => null,
    single: q => q,
    // a soldier made at o, the way direct() asks for one
    spawnKept: async (name, x, y, h, side) => {
      const q = { members: [{ x, y, side, name }] };
      made.push({ side, name, x, y, h, at: world.time });
      return q;
    },
    spawnClass: async (c, o, h, side) => {
      made.push({ side, name: 'player', x: o.x, y: o.y, h, at: world.time });
      return { members: [{ x: o.x, y: o.y, side }] };
    },
    boarded: (e, u) => (sh.body = u),
    boardFailed: () => assert.fail('nobody fails to deploy here'),
    flash: () => {}
  };
  sh.orbit = new OrbitFront(sh);
  sh.waves = new ShuttleWaves(sh);
  return { sh, W: sh.waves, world, calls, made, unit: T('Stormtrooper_Squad') };
};
const tick = async (S, t) => {
  S.world.time = t;
  S.W.step();
  await new Promise(r => setTimeout(r, 0));
};
const bot = (S, side, done = () => {}) => S.W.add({ side, who: 'bot', unit: S.unit, company: S.unit, done });
{
  // the invader holds orbit: drops every 12 s; the defender at home walks in from its posts every 15 s
  const S = waveStub({ setup: { mode: 'land', campaign: winCb } });
  assert.equal(S.sh.orbit.waveEvery(0), 12);
  assert.equal(S.sh.orbit.waveEvery(1), 15);
  assert.equal(S.sh.orbit.drops(0), true);
  assert.equal(S.sh.orbit.drops(1), false);
  const gotQ = [];
  // half-second ticks to 34 s, a bot for each side asking at 0, 10 and 20 s
  for (let t = 0; t <= 34; t += 0.5) {
    if (t === 0 || t === 10 || t === 20) {
      bot(S, 0);
      bot(S, 1, q => gotQ.push(q));
    }
    await tick(S, t);
  }
  assert.deepEqual(
    S.calls.map(c => c.at),
    [3, 15, 27],
    'the holder launches at 3, 15, 27'
  );
  assert(S.calls.every(c => c.side === 0), 'the side at home under an enemy orbit sends no dropship (no world.reinforce)');
  assert.equal(S.W.launchIn(0), 5, 'its next drop at 39');
  const walked = S.made.filter(m => m.side === 1);
  assert.deepEqual(
    walked.map(m => m.at),
    [3, 18, 33],
    'the defender walks in at 3, 18, 33'
  );
  assert.equal(gotQ.length, 3, 'each walking bot is handed its squad (a conquest life held for it is given back)');
  assert(gotQ.every(q => q && q.members.length), 'a real squad');
  assert(
    walked.every(m => Math.hypot(m.x - 900, m.y - 900) <= 80),
    'at its own post, a little off it'
  );
  assert.equal(S.W.sent[1], 3, 'waves counted for the walking side as well');
  // facing the middle of the map (n 100 cells of 20: 1000, 1000), as a dropship sets its riders down, not east along +x
  const mid = m => Math.atan2(1000 - m.y, 1000 - m.x);
  assert(walked.every(m => Math.abs(Math.atan2(Math.sin(m.h - mid(m)), Math.cos(m.h - mid(m)))) < 1e-9), 'facing the middle of the map');
}
{
  // a player walks in at the post his side holds when the wave goes, not at a point he asked for: a peer's point is
  // only what his client sent, and the post a player chose may be lost while he waits
  const S = waveStub({ setup: { mode: 'land', campaign: winCb } }),
    peer = [],
    me = [];
  await tick(S, 0);
  await tick(S, 3);
  S.W.add({ side: 1, who: 'p7', cls: {}, unit: S.unit, company: S.unit, point: { x: 100, y: 100 }, resolve: u => peer.push(u), free: () => {} });
  S.W.add({ side: 1, who: 'me', cls: {}, unit: S.unit, company: S.unit, point: { x: 400, y: 600 }, free: () => {} });
  assert.equal(S.W.waiting(1, 'p7'), true, 'the peer waits for the wave too');
  await tick(S, 18);
  await new Promise(r => setTimeout(r, 0));
  const put = S.made.filter(m => m.name === 'player');
  assert.equal(put.length, 2);
  assert.equal(peer.length, 1, "the peer's deploy is answered with his soldier");
  assert(
    put.every(m => Math.hypot(m.x - 900, m.y - 900) <= 41),
    'both at their own post (900, 900), not by the enemy post or out in the field: ' + JSON.stringify(put)
  );
  assert.equal(S.calls.length, 0);
}
{
  // a player of the walking side: queued (still "waiting"), counted down, then set down on foot at the point he chose
  const S = waveStub({ setup: { mode: 'land', campaign: winCb } }),
    post = { x: 900, y: 900, reinforce: true, side: 1 };
  await tick(S, 0);
  await tick(S, 3);
  S.world.time = 5;
  S.W.add({ side: 1, who: 'me', cls: {}, unit: S.unit, company: S.unit, point: post, free: () => {} });
  assert.equal(S.calls.length, 0, 'no shuttle for him');
  assert(!S.W.inRoom(), 'no troop bay either');
  assert.equal(S.W.waiting(1, 'me'), true, 'waiting while queued');
  assert.equal(S.W.launchIn(1), 13, 'counted down to the next wave');
  assert.equal(S.sh.orbit.waitText(1, 13), 'Reinforcements arrive on foot in 13 s');
  await tick(S, 17.9);
  assert.equal(S.W.waiting(1, 'me'), true, 'still waiting');
  S.world.time = 18;
  S.W.step();
  assert.equal(S.W.waiting(1, 'me'), true, 'still waiting while his soldier is being made');
  assert.equal(S.sh.orbit.waitText(1, 15), 'Reinforcements arriving on foot', 'not the next wave: this one');
  await new Promise(r => setTimeout(r, 0));
  assert.equal(S.W.waiting(1, 'me'), false);
  const m = S.made.find(x => x.name === 'player');
  assert(m && m.at === 18 && Math.hypot(m.x - 900, m.y - 900) <= 41, 'on foot at his post when the wave is due');
  assert(S.sh.body, 'and in control of that soldier');
  assert.equal(S.calls.length, 0);
  // the holder's player still boards a dropship at once
  S.W.add({ side: 0, who: 'me', cls: {}, unit: S.unit, company: S.unit, point: { x: 100, y: 100 }, free: () => {} });
  assert.equal(S.calls.length, 1, 'the holder boards a dropship');
  assert.equal(S.sh.orbit.waitText(0, 3), '', 'and keeps the boarding text');
  S.W.endRoom();
}
{
  // a raid: the raiders' first wave still drops, after that they walk in, every 22 s
  const S = waveStub({ setup: { mode: 'land', orbit: raidRec }, factions: ['REBEL', 'EMPIRE'] });
  assert.equal(S.sh.orbit.role(0), 'lost');
  assert.equal(S.sh.orbit.waveEvery(0), 22);
  assert.equal(S.sh.orbit.drops(0, 0), true, 'the first wave drops');
  assert.equal(S.sh.orbit.drops(0, 1), false, 'later ones do not');
  assert.equal(S.sh.orbit.pace(0), 'first wave drops, then on foot every 22 s');
  await tick(S, 0);
  await tick(S, 3);
  assert.equal(S.W.sent[0] || 0, 0, 'an empty wave is not the first wave');
  bot(S, 0);
  bot(S, 0);
  await tick(S, 25);
  assert.equal(S.calls.filter(c => c.side === 0).length, 1, 'the first wave comes down by dropship');
  assert.equal(S.made.filter(m => m.side === 0).length, 0);
  assert.equal(S.sh.orbit.pace(0), 'reinforcements on foot every 22 s');
  bot(S, 0);
  await tick(S, 46.9);
  await tick(S, 47);
  assert.equal(S.calls.filter(c => c.side === 0).length, 1, 'no second dropship');
  assert.deepEqual(
    S.made.filter(m => m.side === 0).map(m => m.at),
    [47],
    'the second wave walks in 22 s later'
  );
  assert.equal(S.sh.orbit.pace(1), 'drops every 12 s', 'the defender holds its orbit');
  // a client: no wave count of its own, the dropships it is shown tell it the first one is gone
  const C = waveStub({ setup: { mode: 'land', orbit: raidRec }, factions: ['REBEL', 'EMPIRE'], client: true });
  C.sh.orbit.netRec(raidRec);
  assert.equal(C.sh.orbit.onFoot(0), false, 'before any dropship, the first wave will drop');
  await C.W.visual(['shut', 7, 0, 'Rebel_Infantry_Squad', 10, 10, 0, 1, 12, 0]);
  assert.equal(C.sh.orbit.onFoot(0), true, 'after it, on foot');
  assert.equal(C.sh.orbit.waitText(0, 9), 'Reinforcements arrive on foot in 9 s');
  // a client joining after the first raid drop was shown no dropship: the host's record tells it (sh-all, sky event)
  const out = S.sh.orbit.netOut();
  assert.deepEqual(out.wv, { on: true, sent: [1] }, "the host's word: shuttles on, the raiders have sent a wave");
  assert.equal(out.teams, raidRec.teams, 'the record itself as before');
  assert.equal(S.sh.orbit.rec.wv, undefined, "the host's own record is left as it is");
  const L = waveStub({ setup: { mode: 'land', orbit: raidRec }, factions: ['REBEL', 'EMPIRE'], client: true });
  L.sh.orbit.netRec(JSON.parse(JSON.stringify(out)));
  assert.equal(L.sh.orbit.onFoot(0), true, 'the late client knows its raid walks in now');
  assert.equal(L.sh.orbit.pace(0), 'reinforcements on foot every 22 s');
  assert.equal(L.sh.orbit.onFoot(1), false);
  // the host has shuttles off: every deploy is immediate, and its clients say nothing of a pace either
  S.sh.cfg.shuttle = false;
  const O = waveStub({ setup: { mode: 'land', orbit: raidRec }, factions: ['REBEL', 'EMPIRE'], client: true });
  O.sh.orbit.netRec(JSON.parse(JSON.stringify(S.sh.orbit.netOut())));
  assert.equal(O.sh.orbit.pace(0), '', 'no pace on a client of a host without shuttles');
  assert.equal(O.sh.orbit.pace(1), '');
  assert.equal(O.sh.orbit.onFoot(0), false, 'nor an on-foot wait');
  assert(O.sh.orbit.line(0).startsWith('ORBIT LOST'), 'the orbit line stays');
  // an older host's record without the wave word: the client goes by the record, as before
  const P = waveStub({ setup: { mode: 'land', orbit: raidRec }, factions: ['REBEL', 'EMPIRE'], client: true });
  P.sh.orbit.netRec(raidRec);
  assert.equal(P.sh.orbit.pace(1), 'drops every 12 s');
  assert.equal(S.sh.orbit.netOut().wv.on, false);
  assert.equal(waveStub({ setup: { mode: 'land' } }).sh.orbit.netOut(), null, 'no record, nothing to send');
}
{
  // no record (a plain skirmish, or orbit rules off): exactly the old 15 s pace, every side drops
  const S = waveStub({ setup: { mode: 'land' } });
  assert.equal(S.sh.orbit.waveEvery(0), undefined);
  assert.equal(S.sh.orbit.drops(1), undefined);
  assert.equal(S.sh.orbit.pace(0), '');
  for (const t of [3, 18, 33]) {
    bot(S, 0);
    bot(S, 1);
    await tick(S, t);
  }
  assert.deepEqual(
    S.calls.map(c => [c.side, c.at]),
    [
      [0, 3],
      [1, 3],
      [0, 18],
      [1, 18],
      [0, 33],
      [1, 33]
    ],
    'both sides drop at 3, 18, 33'
  );
  assert.equal(S.made.length, 0, 'nobody walks in');
  assert.equal(S.sh.orbit.waitText(0, 5), '');
  // and without an orbit front at all (test-shooter-shuttle.mjs runs the whole shuttle so)
  const N = waveStub({ setup: { mode: 'land', campaign: winCb } });
  N.sh.orbit = undefined;
  bot(N, 1);
  await tick(N, 3);
  assert.equal(N.calls.length, 1);
  assert.equal(N.W.launchIn(1), 15);
}
{
  // the deploy line carries the pace; nothing about it while the host has shuttles off
  const sh = stub({ setup: { mode: 'land', campaign: winCb } });
  assert.equal(sh.orbit.pace(0), 'drops every 12 s');
  assert.equal(sh.orbit.pace(1), 'reinforcements on foot every 15 s');
  sh.waves.on = () => false;
  assert.equal(sh.orbit.pace(0), '', 'shuttles off: deploys are immediate');
  sh.sky.dispose();
}

// The deploy panel line: painted under the faction line, in the holder's colour, only when there is a record.
{
  const made = [];
  globalThis.document ??= {
    createElement: tag => {
      const el = { tag, className: '', textContent: '', style: {} };
      made.push(el);
      return el;
    }
  };
  // the line goes after the header row, not into it (a flex row: it would squeeze in beside the title)
  const after = [],
    head = { after: el => after.push(el) },
    sub = { after: () => assert.fail('not inside the header row'), closest: q => (q === '.sh-head' ? head : null) };
  const sh = stub({ setup: { mode: 'land', campaign: winCb } });
  sh.orbit.paint(sub, 0);
  assert.equal(after.length, 1);
  assert(after[0].textContent.startsWith('ORBIT HELD'), after[0].textContent);
  assert(after[0].textContent.endsWith(' overhead · drops every 12 s'), 'with the wave pace: ' + after[0].textContent);
  assert.equal(after[0].style.color, 'var(--sh-ally-soft)');
  sh.orbit.paint(sub, 0);
  assert.equal(after.length, 1, 'made once');
  const plain = stub({ setup: { mode: 'land' } });
  plain.orbit.paint(sub, 0);
  assert.equal(after.length, 1, 'no record, no line');
  sh.sky.dispose();
  plain.sky.dispose();
}

console.log(
  'PASS: orbit - record from the galaxy snapshot (fleets at the planet, warships only, station, bombard, bombers, fresh), roles, JSON round trip, sky of real survivors (up to 3, defender empty, frigate, raid station, allies, low detail per machine), unchanged sky without a record (pinned), hulls spaced by shown length, host decides for clients, client net path, deploy line on its own row; wave pace by role (12 s holder, 15 s at home, 22 s raiders), no-drop sides walk in through direct() without a dropship, queued players wait and count down, first raid wave drops, client wait text, walk-ins face the middle at a held post (peer points snapped), late-join clients and shuttles-off hosts told by the record, unchanged 15 s without a record, pace on the deploy line'
);
process.exit(0);
