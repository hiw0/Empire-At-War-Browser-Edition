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
const { gfx } = await import('../public/js/gfx.js');
const { orbitOf, orbitFromCampaign, roleOf, ORBIT, bigShip } = await import('../public/js/game/orbitstate.js');
const { OrbitFront, orbitSkyPlan } = await import('../public/js/game/orbitfront.js');
const { SkyWar, airForces, skyShipsPerType, noSkyShipsInConquest } = await import('../public/js/game/skywar.js');
const { SkyBattle } = await import('../public/js/game/skybattle.js');
const { seedSim } = await import('../public/js/game/simrandom.js');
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

// The sky over a galactic battle: which hulls a side's orbit gives it (OrbitFront.ships and skyCount), on a stub
// shooter with the orbit front. The retired SkyFleet drew them; upstream's air battle takes them after the merge.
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
  const sh = {
    world: {
      time: 1,
      n: 150,
      points: [],
      terrain: null,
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
  return sh;
};
const names = list => list && list.map(t => t.name);
{
  // no record: the sky is left to its own choice
  const sh = stub({ setup: { mode: 'land' } });
  assert.equal(sh.orbit.rec, null);
  assert.equal(sh.orbit.ships(0), undefined);
  assert.equal(sh.orbit.skyCount(0), undefined);
  assert.equal(sh.orbit.line(0), '');
  const a = stub({ setup: { mode: 'land' }, teams: [0, 1, 0], factions: ['EMPIRE', 'REBEL', 'EMPIRE'] });
  assert.equal(a.orbit.ships(2), undefined, 'nor for an ally');
}
{
  // the setting off: no record either
  const sh = stub({ setup: { mode: 'land', campaign: winCb }, cfg: { orbit: false } });
  assert.equal(sh.orbit.rec, null, "'Orbit rules' off");
  assert.equal(sh.orbit.ships(0), undefined);
  assert.equal(sh.orbit.skyCount(1), undefined);
}
{
  // invading after winning orbit: up to three of the real hull types, the defender's sky empty
  const sh = stub({ setup: { mode: 'land', campaign: winCb } });
  assert.equal(sh.orbit.role(0), 'hold');
  assert.equal(sh.orbit.role(1), 'home');
  assert.deepEqual(
    names(sh.orbit.ships(0)),
    ['Star_Destroyer', 'Victory_Destroyer', 'Acclamator_Assault_Ship', 'Tartan_Patrol_Cruiser'],
    'the survivor types, best first: capital ships, then the more numerous frigate'
  );
  assert.deepEqual(sh.orbit.ships(1), [], 'the defender has no hull overhead');
  assert.equal(sh.orbit.skyCount(0), 3);
  assert.equal(sh.orbit.skyCount(1), 0, 'the denied side shows no ship in the sky');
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

  // the lowest detail level: the count is the host's whole fleet, whatever this machine shows
  const was = gfx.level;
  gfx.level = 0;
  const lo = stub({ setup: { mode: 'land', campaign: winCb } });
  assert.equal(lo.orbit.skyCount(0), 3, 'the layout does not depend on the detail level');
  assert.equal(lo.orbit.few(), true);
  gfx.level = was;

  // the human defends (teams follow the players, not the side index)
  const d = stub({ setup: { mode: 'land', campaign: winCb }, teams: [1, 0], factions: ['REBEL', 'EMPIRE'] });
  assert.equal(d.orbit.role(0), 'home');
  assert.equal(d.orbit.role(1), 'hold');
  assert.deepEqual(d.orbit.ships(0), []);
  assert.equal(d.orbit.ships(1).length, 4, "the attacker's hulls");

  // allies on the holding team: the first side shows the hulls, the other uses them
  const a = stub({ setup: { mode: 'land', campaign: winCb }, teams: [0, 1, 0], factions: ['EMPIRE', 'REBEL', 'EMPIRE'] });
  assert.equal(a.orbit.ships(0).length, 4);
  assert.deepEqual(a.orbit.ships(2), [], 'no second fleet for the ally');
}
{
  // only a frigate survived: a frigate it is, not the faction's usual capital ship
  const sh = stub({
    setup: {
      mode: 'land',
      campaign: campaign({ fleets: [{ owner: 'Empire', planet: 3, leg: null, units: [tuple('Victory_Destroyer')] }] })
    }
  });
  assert.deepEqual(names(sh.orbit.ships(0)), ['Victory_Destroyer'], 'one frigate over the holder');
  assert.deepEqual(sh.orbit.ships(1), [], 'nothing over the defender');
}
{
  // two Rebel capital ships and a frigate over the Rebels (team 1, sides [attacker, defender]): the capital ships first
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
  assert.deepEqual(names(sh.orbit.ships(1)), ['Calamari_Cruiser', 'Home_One', 'Nebulon_B_Frigate'], 'two capital ships, then the frigate');
  assert.deepEqual(sh.orbit.ships(0), [], 'nothing over the Empire, which lost the orbit');
}
{
  // a raid: the defender's station hangs over its edge, the raiders have none
  const sh = stub({ setup: { mode: 'land', orbit: raidRec }, factions: ['REBEL', 'EMPIRE'] });
  assert.deepEqual(sh.orbit.ships(0), []);
  assert.deepEqual(names(sh.orbit.ships(1)), ['Empire_Star_Base_3'], "the raid shows the defender's station");
  assert.equal(sh.orbit.line(0), 'ORBIT LOST: enemy Space Station Level 3 overhead');
}
{
  // an open orbit keeps the sky's own choice
  const sh = stub({
    setup: {
      mode: 'land',
      campaign: campaign({ fleets: [{ owner: 'Empire', planet: 3, leg: null, units: [tuple('Imperial_Landing_Craft', 'x')] }] })
    }
  });
  assert.equal(sh.orbit.role(0), 'open');
  assert.equal(sh.orbit.ships(0), undefined, 'nobody has warships: no orbit fleet');
  assert.equal(sh.orbit.line(0), 'ORBIT CLEAR: no warships overhead');
  // nothing up there: the galactic battle keeps its empty sky, no made-up dogfight or strafing runs
  sh.game.shooter = sh;
  assert.equal(sh.orbit.skyOn(), false);
  assert.equal(noSkyShipsInConquest(sh.game), true);
}
{
  // a client: the host's record (sh-all) gives it the same orbit
  const csh = stub({ setup: { mode: 'land', campaign: winCb }, cfg: { shuttle: false }, client: true });
  assert.equal(csh.orbit.line(0), '', "a client shows no orbit line before the host's word");
  assert.equal(csh.orbit.ships(0), undefined, 'nor its hulls');
  const host = stub({ setup: { mode: 'land', campaign: winCb } }),
    hostOrb = host.orbit.rec;
  csh.orbit.netRec(JSON.parse(JSON.stringify(host.orbit.netOut())));
  assert(csh.orbit.line(0).startsWith('ORBIT HELD'), "the host's orbit line");
  assert.deepEqual(names(csh.orbit.ships(0)), names(host.orbit.ships(0)), "and the host's hulls");

  // the host decides: a client with its own 'Orbit rules' off still follows a host that has them on, and the reverse
  const off = stub({ setup: { mode: 'land', campaign: winCb }, cfg: { orbit: false }, client: true });
  off.orbit.netRec(hostOrb);
  assert.equal(off.orbit.role(1), 'home', "the host's record, whatever the client's setting");
  const on = stub({ setup: { mode: 'land', campaign: winCb }, client: true });
  on.orbit.netRec(null);
  assert.equal(on.orbit.role(1), null, 'the host has no record: neither has the client');
  assert.equal(on.orbit.line(1), '');
}

// The sky over the battle follows the orbit (orbitSkyPlan, read by upstream's SkyWar): the holder's real hulls, none
// for a side under an enemy orbit, which also keeps fewer dogfighters and flies no strafing runs; a galactic battle
// with a record has a sky after all.
globalThis.shooterSkyShips = 3;
{
  // a plain skirmish: no plan, the sky keeps its own choice
  const plain = stub({ setup: { mode: 'land' } });
  plain.game.shooter = plain;
  assert.equal(orbitSkyPlan(plain, 0), undefined);
  assert.equal(plain.orbit.skyPlan(1), undefined);
  assert.equal(plain.orbit.skyOn(), false);
  assert.equal(noSkyShipsInConquest(plain.game), false);
}
{
  // invading after winning orbit: every real hull, best first; the defender at home none
  const sh = stub({ setup: { mode: 'land', campaign: winCb } });
  sh.game.shooter = sh;
  const P0 = orbitSkyPlan(sh, 0),
    P1 = orbitSkyPlan(sh, 1);
  assert.deepEqual(P0.hulls, sh.orbit.rec.teams[0].ships, 'one name per hull, as the record has them');
  assert.equal(P0.hulls.length, 5);
  assert.equal(P0.capital.name, 'Star_Destroyer', "the sky's own capital ship is the holder's best hull");
  assert.equal(P0.show, 3);
  assert.equal(P0.air, 1);
  assert.equal(P0.runs, true);
  assert.deepEqual(P1.hulls, [], 'no hull over the defender');
  assert.equal(P1.capital, null, 'nor a capital ship of the sky its own');
  assert(P1.air < 1, 'and fewer dogfighters');
  assert.equal(P1.runs, false, 'and no strafing runs');

  // the galactic battle has a sky after all, the setting's size
  assert.equal(sh.orbit.skyOn(), true);
  assert.equal(noSkyShipsInConquest(sh.game), false);
  assert.equal(skyShipsPerType(sh.game), 3);
  const off = stub({ setup: { mode: 'land', campaign: winCb }, cfg: { orbit: false } });
  off.game.shooter = off;
  assert.equal(noSkyShipsInConquest(off.game), true, "'Orbit rules' off: no sky in a galactic battle, as upstream");
  assert.equal(skyShipsPerType(off.game), 0);

  // strafing runs: the holder's are planned, the defender's never
  const S = (side, P) => ({ side, fighters: airForces(sh.game.factions[side]).fighters, bombers: [], orbit: P }),
    sky = { world: sh.world, sh, game: sh.game, on: true, sides: [S(0, P0), S(1, P1)], nextRun: new Map() };
  assert.equal(sky.sides.filter(S => S.fighters.length).length, 2, 'both factions fly fighters');
  SkyWar.prototype.planRuns.call(sky);
  assert(sky.nextRun.has(0), 'the holder flies strafing runs');
  assert(!sky.nextRun.has(1), 'a side under an enemy orbit flies none');
  assert.equal(SkyWar.prototype.fightersPerSide.call(sky, sky.sides[0]), 6);
  assert(SkyWar.prototype.fightersPerSide.call(sky, sky.sides[1]) < 6);
  const plainSky = { ...sky, sides: sky.sides.map(S => ({ ...S, orbit: undefined })), nextRun: new Map() };
  SkyWar.prototype.planRuns.call(plainSky);
  assert(plainSky.nextRun.has(0) && plainSky.nextRun.has(1), 'without the rules both sides fly them');
}
{
  // a client: no orbit sky until the host's word, then the host's
  const csh = stub({ setup: { mode: 'land', campaign: winCb }, client: true });
  csh.game.shooter = csh;
  assert.equal(orbitSkyPlan(csh, 0), undefined);
  assert.equal(noSkyShipsInConquest(csh.game), true, 'a galactic battle stays empty until the host says otherwise');
  const host = stub({ setup: { mode: 'land', campaign: winCb } });
  csh.orbit.netRec(JSON.parse(JSON.stringify(host.orbit.netOut())));
  assert.equal(noSkyShipsInConquest(csh.game), false);
  const view = P => ({ ...P, capital: P.capital?.name ?? null });
  for (const s of [0, 1]) assert.deepEqual(view(orbitSkyPlan(csh, s)), view(orbitSkyPlan(host, s)), 'the same sky on both screens');
  const none = stub({ setup: { mode: 'land', campaign: winCb }, client: true });
  none.game.shooter = none;
  none.orbit.netRec(null);
  assert.equal(noSkyShipsInConquest(none.game), true, 'a host without a record: no sky, as upstream');
}
delete globalThis.shooterSkyShips;

// The sky battle (upstream's SkyBattle) flies the orbit's real hulls: fillSky puts them in its info, which every screen
// runs, and only hulls still waiting in orbit replace a loss (SkyBattle.died). A stand-in for the battle start builds
// from an info: each side's warships up there, and its reserve.
const skyBattle = (sh, info) => {
  const B = { sky: { sh }, lost: [], tick: 0, srand: SkyBattle.prototype.srand };
  B.plan = info.plan.map((P, i) => {
    const p = { S: { side: P.side }, player: { id: i }, reserve: P.reserve && P.reserve.map(n => db.type(n)).filter(Boolean) };
    p.live = P.ships.map((n, g) => ({ e: { player: p.player, isFighter: false }, type: db.type(n), g }));
    return p;
  });
  return B;
};
// the side's warship up there of this type (as refill would bring it) shot down
const shoot = (B, i, name) => {
  const p = B.plan[i];
  let L = p.live.find(l => l.type.name === name);
  if (!L) p.live.push((L = { e: { player: p.player, isFighter: false }, type: db.type(name), g: 0 }));
  SkyBattle.prototype.died.call(B, L.e);
};
const skyInfo = () => ({
  seed: 7,
  map: '_MP_SPACE_ATRAVIS_MADNESS.TED',
  edges: [1, 3],
  plan: [
    { side: 0, ships: ['Star_Destroyer', 'Victory_Destroyer'], squads: ['TIE_Fighter_Squadron'] },
    { side: 1, ships: ['Calamari_Cruiser', 'Nebulon_B_Frigate'], squads: ['X-Wing_Squadron'] }
  ]
});
{
  // a plain skirmish: the sky battle's own fleets, and a lost warship jumps back in
  const plain = stub({ setup: { mode: 'land' } });
  const info = skyInfo(),
    was = JSON.stringify(info);
  plain.orbit.fillSky(info, 3);
  assert.equal(JSON.stringify(info), was, "the sky battle's own fleets");
  const B = skyBattle(plain, info);
  shoot(B, 0, 'Star_Destroyer');
  assert.deepEqual(
    B.lost.map(L => L.type.name),
    ['Star_Destroyer'],
    'the same ship comes back from hyperspace'
  );
}
{
  // invading after winning orbit: the holder's real hulls as the duels have room for, the rest waiting in orbit;
  // nothing over the defender, which the battle takes (it no longer needs two fleets)
  const sh = stub({ setup: { mode: 'land', campaign: winCb } });
  const info = skyInfo();
  sh.orbit.fillSky(info, 3);
  assert.equal(info.orbit, 1, 'every screen is told the fleets are the orbit');
  assert.deepEqual(info.plan[0].ships, ['Star_Destroyer', 'Victory_Destroyer']);
  assert.deepEqual(info.plan[0].reserve, ['Victory_Destroyer', 'Acclamator_Assault_Ship', 'Tartan_Patrol_Cruiser']);
  assert.deepEqual(info.plan[1].ships, [], 'no warship over the defender');
  assert.deepEqual(info.plan[1].reserve, [], 'and none to come');
  assert.deepEqual(info.plan[0].squads, ['TIE_Fighter_Squadron'], 'squadrons as the sky battle picks them');
  const one = skyInfo();
  sh.orbit.fillSky(one, 1);
  assert.deepEqual(one.plan[0].ships, ['Star_Destroyer'], 'the setting at 1: one hull at a time');

  // host and client run the same battle: the client takes the host's info (sh-all, 'sky'), whatever its own orbit
  // says, and both bring the same real hulls back at the same ticks; past the last there is none
  const csh = stub({ setup: { mode: 'land', campaign: winCb }, client: true, cfg: { orbit: false } });
  const host = skyBattle(sh, info),
    client = skyBattle(csh, JSON.parse(JSON.stringify(info)));
  for (const B of [host, client]) {
    seedSim(11);
    for (const n of sh.orbit.rec.teams[0].ships) shoot(B, 0, n);
  }
  assert.deepEqual(
    host.lost.map(L => L.type.name),
    ['Victory_Destroyer', 'Acclamator_Assault_Ship', 'Tartan_Patrol_Cruiser'],
    'each loss brings the next real hull, then none'
  );
  assert.deepEqual(
    client.lost.map(L => [L.type.name, L.at]),
    host.lost.map(L => [L.type.name, L.at])
  );
  assert.deepEqual(host.plan[0].reserve, []);
}
{
  // contested: one hull each, the rest of each fleet waiting in orbit
  const sh = stub({
    setup: {
      mode: 'land',
      campaign: campaign({
        fleets: [
          { owner: 'Empire', planet: 3, leg: null, units: [tuple('Star_Destroyer'), tuple('Victory_Destroyer')] },
          { owner: 'Rebel', planet: 3, leg: null, units: [tuple('Calamari_Cruiser'), tuple('Nebulon_B_Frigate')] }
        ]
      })
    }
  });
  const info = skyInfo();
  sh.orbit.fillSky(info, 3);
  assert.deepEqual(
    info.plan.map(P => [P.ships, P.reserve]),
    [
      [['Star_Destroyer'], ['Victory_Destroyer']],
      [['Calamari_Cruiser'], ['Nebulon_B_Frigate']]
    ]
  );
  assert(orbitSkyPlan(sh, 1).runs && orbitSkyPlan(sh, 1).air === 1, 'both sides fly their fighters and runs');
}

// The bombard ship: when the holder's last hull able to bombard falls out of the sky battle, its orbital bombardment
// goes, once, on the host; while another one flies, comes back or waits in orbit, it stays.
{
  const fleet = units => campaign({ fleets: [{ owner: 'Empire', planet: 3, leg: null, units: units.map(n => tuple(n)) }] });
  const sh = stub({ setup: { mode: 'land', campaign: fleet(['Victory_Destroyer', 'Victory_Destroyer', 'Tartan_Patrol_Cruiser']) } });
  sh.world.orbitals = [{ present: true, readyAt: 0, countdownStart: 0 }];
  const info = skyInfo();
  sh.orbit.fillSky(info, 3);
  assert.deepEqual(info.plan[0].ships, ['Victory_Destroyer', 'Victory_Destroyer']);
  const B = skyBattle(sh, info);
  shoot(B, 0, 'Victory_Destroyer');
  assert.equal(sh.world.orbitals[0].present, true, 'the other one still flies');
  shoot(B, 0, 'Tartan_Patrol_Cruiser');
  assert.equal(sh.world.orbitals[0].present, true, 'a corvette lost: nothing to do with it');
  shoot(B, 0, 'Victory_Destroyer');
  assert.equal(sh.world.orbitals[0].present, false, 'the last one down: no bombardment');
  sh.world.orbitals[0].present = true;
  shoot(B, 0, 'Victory_Destroyer');
  assert.equal(sh.world.orbitals[0].present, true, 'only once');

  const csh = stub({ setup: { mode: 'land', campaign: fleet(['Victory_Destroyer']) }, client: true });
  csh.orbit.netRec(JSON.parse(JSON.stringify(stub({ setup: { mode: 'land', campaign: fleet(['Victory_Destroyer']) } }).orbit.netOut())));
  csh.world.orbitals = [{ present: true }];
  const C = skyBattle(csh, info);
  shoot(C, 0, 'Victory_Destroyer');
  shoot(C, 0, 'Victory_Destroyer');
  assert.equal(csh.world.orbitals[0].present, true, 'a client leaves it to the host');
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
    // open ground everywhere for upstream's landing spot (shuttle.js spot): one zone, all of it in play and in reach
    isOpen: () => true,
    placeZone: () => 0,
    inPlay: () => true,
    clear: () => true,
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
  await C.W.visual(['shut', 7, 0, 'Rebel_Infantry_Squad', 10, 10, 0, 1, 12]);
  assert.equal(C.sh.orbit.onFoot(0), true, 'after it, on foot');
  assert.equal(C.sh.orbit.waitText(0, 9), 'Reinforcements arrive on foot in 9 s');
  // a client joining after the first raid drop was shown no dropship: the host's record tells it (sh-all)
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
}

// Orbital strikes for the player. A land world from the LandWorld prototype as in test-land-bombard.mjs, a shooter
// stub on it with the orbit front: gating, opening barrage, reserve window, the strike key, peers, clients.
const { LandWorld } = await import('../public/js/game/land.js');
const { setupBombard, bombardOf, bombRunOf, canBombard, bombardCharge } = await import('../public/js/game/landbase.js');
const { ACTIONS, keysOf } = await import('../public/js/game/keybinds.js');
const { HOLD } = await import('../public/js/game/orbitstrike.js');
const { Mind } = await import('../public/js/game/landbrain.js');
const { LandScripts } = await import('../public/js/game/landscripts.js');
const { canBomb } = await import('../public/js/game/landbase.js');
seedSim(11);
const MIN_BOMBARD = db.constants.num('Min_Bombard_Interval_Seconds', 260);
const landWorld = (factions = ['Empire', 'Rebel'], teams = [0, 1]) =>
  Object.assign(Object.create(LandWorld.prototype), {
    factions,
    team: teams,
    campaign: false,
    time: 0,
    n: 150,
    units: [],
    squads: [],
    sites: [],
    points: [],
    pings: [],
    reveals: [],
    revealUntil: [0, 0],
    shields: [],
    shots: [],
    bombing: [],
    effects: [],
    owned: [new Set(), new Set()],
    fowOn: false,
    sidePlayers: [{}, {}],
    groundZ: () => 0
  });
const striker = ({ setup, w, me = 0, cfg = {}, client = false, peers = [] }) => {
  const flashes = [],
    said = [],
    sent = [],
    events = [];
  const sh = {
    world: w,
    me,
    cfg,
    state: 'alive',
    aim: { x: 1500, y: 1500 },
    netClient: client,
    remotes: new Map(),
    flashes,
    said,
    sent,
    game: {
      world: w,
      factions: w.factions.map(f => f.toUpperCase()),
      teams: w.team.slice(),
      setup,
      map: { playMin: [0, 0], playMax: [3000, 3000] },
      shooterNet: { peers: new Set(peers), events, session: { send: (to, m) => sent.push([to, m]) } }
    },
    peerSide: p => (p >= 100 ? 1 : 0),
    flash: t => flashes.push(t),
    announce: (t, tone) => said.push([t, tone]),
    keyText: () => 'U'
  };
  sh.orbit = new OrbitFront(sh);
  return sh;
};
const step = (sh, until) => {
  for (const w = sh.world; w.time < until; ) {
    w.time = Math.round((w.time + 0.25) * 100) / 100;
    sh.orbit.tick();
  }
};
// invading after winning orbit, straight after the space battle
const freshCb = () => campaign({ ...winCb, fleets: winCb.galaxy.fleets, time: 1000, planet: { lastSpaceConflict: 995 } });
{
  // gating: the skirmish rule armed both sides (as a Combined battle starts); the orbit leaves only the holder's
  const w = landWorld();
  setupBombard(w, null);
  assert(bombardOf(w, 0).present && bombardOf(w, 1).present, 'the skirmish rule arms every playable faction');
  const sh = striker({ setup: { mode: 'land', campaign: freshCb() }, w });
  assert.equal(sh.orbit.rec.fresh, true);
  sh.orbit.strikes.gate();
  assert.equal(bombardOf(w, 0).present, true, 'the holder keeps its bombardment');
  assert.equal(bombardOf(w, 1).present, false, 'the side under an enemy orbit has none');
  assert.equal(bombardOf(w, 0).readyAt, ORBIT.barrage, 'fresh from the space battle: the opening barrage is ready at 45 s');
  // not fresh: the data interval
  const w2 = landWorld();
  setupBombard(w2, null);
  const sh2 = striker({ setup: { mode: 'land', campaign: winCb }, w: w2 });
  sh2.orbit.strikes.gate();
  assert.equal(bombardOf(w2, 0).readyAt, MIN_BOMBARD, 'no barrage long after the space battle');
  // a galactic battle as the land game sets it up: only the ships in orbit give bombardment
  const w3 = landWorld();
  setupBombard(w3, freshCb());
  const sh3 = striker({ setup: { mode: 'land', campaign: freshCb() }, w: w3 });
  step(sh3, 1);
  assert(sh3.orbit.strikes.gated, 'gated on the first host tick past 0.5 s');
  assert.equal(bombardOf(w3, 0).present, true);
  assert(!w3.orbitals[1]?.present, 'the defender has none');
  assert.equal(bombardOf(w3, 0).readyAt, 0.5 + ORBIT.barrage, 'barrage counted from the gating tick');
  // without a record (a plain skirmish) the skirmish rule stands
  const w4 = landWorld();
  setupBombard(w4, null);
  const sh4 = striker({ setup: { mode: 'land' }, w: w4 });
  step(sh4, 1);
  assert(bombardOf(w4, 0).present && bombardOf(w4, 1).present && bombardOf(w4, 0).readyAt === MIN_BOMBARD, 'a plain skirmish keeps both');
}
{
  // a call before ready, then the reserve window: the AI is kept off the ready strike for 30 s while a human plays
  const w = landWorld();
  setupBombard(w, null);
  const sh = striker({ setup: { mode: 'land', campaign: freshCb() }, w });
  step(sh, 1);
  const ready = bombardOf(w, 0).readyAt;
  assert.equal(sh.orbit.call(), 'Orbital bombardment ready in 0:45', 'a call before ready says when');
  assert.deepEqual(sh.flashes, ['Orbital bombardment ready in 0:45']);
  assert.equal(bombardOf(w, 0).run, null, 'and fires nothing');
  assert.equal(sh.orbit.strikes.text(0), 'BOMBARDMENT 0:45', 'the chip counts down');
  w.sidePlayers[0].bombardmentOff = false; // a script's Disable_Orbital_Bombardment(false)
  step(sh, ready);
  assert.equal(w.sidePlayers[0].bombardmentOff, HOLD, 'ready: held back from the AI');
  assert.equal(canBombard(w, 0), false, "the side's AI cannot call it");
  assert(sh.orbit.held(0));
  assert.equal(sh.orbit.strikes.text(0), 'U: BOMBARDMENT READY', 'the chip says ready, with the key');
  assert.equal(sh.orbit.strikes.ready(0, 'orbital'), true, 'the player still can');
  step(sh, ready + ORBIT.reserve + 0.5);
  assert.equal(w.sidePlayers[0].bombardmentOff, false, "the window over: the script's value is back");
  assert.equal(canBombard(w, 0), true, 'the AI may use it now');
  step(sh, ready + ORBIT.reserve + 5);
  assert.equal(w.sidePlayers[0].bombardmentOff, false, 'no second window on the same charge');
  // the AI used it, the next charge opens a new window
  bombardOf(w, 0).readyAt = w.time + 3;
  bombardOf(w, 0).countdownStart = w.time;
  step(sh, w.time + 0.5);
  delete w.sidePlayers[0].bombardmentOff;
  step(sh, w.time + 3);
  assert.equal(w.sidePlayers[0].bombardmentOff, HOLD, 'the next charge is held again');
  step(sh, w.time + ORBIT.reserve + 1);
  assert.equal(w.sidePlayers[0].bombardmentOff, undefined, 'and given back as it was (never set)');
  // a strike a script switched off is not held, and the flag is not touched
  w.sidePlayers[0].bombardmentOff = true;
  bombardOf(w, 0).readyAt = w.time + 1;
  step(sh, w.time + 2);
  assert(!sh.orbit.held(0));
  assert.equal(sh.orbit.call(), 'Orbital bombardment is not available now');
  assert.equal(w.sidePlayers[0].bombardmentOff, true);
  // no human on side 1: nothing held there
  assert.equal(w.sidePlayers[1].bombardmentOff, undefined);
}
{
  // the window opens just before the strike is ready: the land scripts and the frame's world steps run before the
  // shooter's tick, so no AI step sees it ready first
  const w = landWorld();
  setupBombard(w, null);
  const sh = striker({ setup: { mode: 'land', campaign: freshCb() }, w });
  step(sh, 1);
  const ready = bombardOf(w, 0).readyAt;
  step(sh, ready - 0.5);
  assert.equal(w.sidePlayers[0].bombardmentOff, HOLD, 'held half a second early');
  w.time = ready;
  assert.equal(canBombard(w, 0), false, 'so on the tick it comes ready the AI cannot take it');
  sh.orbit.tick();
  assert.equal(sh.orbit.strikes.held[0].orbital.until, ready + ORBIT.reserve, 'the 30 s count from ready');
  // a script disables the strike during the window: it stays disabled for the player and after the window
  w.sidePlayers[0].bombardmentOff = true;
  assert.equal(sh.orbit.strikes.ready(0, 'orbital'), false, 'the player cannot call what a script switched off');
  assert.equal(sh.orbit.call(), 'Orbital bombardment is not available now');
  step(sh, w.time + 1);
  assert(!sh.orbit.held(0), 'the window closes');
  assert.equal(w.sidePlayers[0].bombardmentOff, true, "and the script's disable stands");
  step(sh, ready + ORBIT.reserve + 2);
  assert.equal(w.sidePlayers[0].bombardmentOff, true, 'also after the window would have ended');
  assert.equal(bombardOf(w, 0).run, null);
  // the script lets it go again: a fresh window for the player
  w.sidePlayers[0].bombardmentOff = false;
  step(sh, w.time + 0.5);
  assert.equal(w.sidePlayers[0].bombardmentOff, HOLD);
  // the same, a script disabling during a window opened on a flag it never set
  const w2 = landWorld();
  setupBombard(w2, null);
  const sh2 = striker({ setup: { mode: 'land', campaign: freshCb() }, w: w2 });
  step(sh2, ORBIT.barrage + 2);
  assert(sh2.orbit.held(0, 'orbital'));
  w2.sidePlayers[0].bombardmentOff = true;
  step(sh2, ORBIT.barrage + ORBIT.reserve + 2);
  assert.equal(w2.sidePlayers[0].bombardmentOff, true, 'not reset to never set');
}
{
  // the host's player in the tactical view uses the land HUD, whose buttons read the same flags: no window there
  const w = landWorld();
  setupBombard(w, null);
  const sh = striker({ setup: { mode: 'land', campaign: freshCb() }, w });
  step(sh, ORBIT.barrage + 2);
  assert(sh.orbit.held(0));
  sh.state = 'command';
  step(sh, w.time + 0.5);
  assert(!sh.orbit.held(0), 'scrolled out to command: the hold is lifted');
  assert.equal(w.sidePlayers[0].bombardmentOff, undefined);
  assert.equal(canBombard(w, 0), true, 'the land HUD button works');
  step(sh, w.time + 5);
  assert.equal(w.sidePlayers[0].bombardmentOff, undefined, 'and stays usable while he commands');
  sh.state = 'alive';
  step(sh, w.time + 0.5);
  assert.equal(w.sidePlayers[0].bombardmentOff, HOLD, 'back on the ground, the window is his again');
}
{
  // a bombing ticket (a captured or built structure) ignores bombingRunOff in the land brain and in bombingRun: the
  // window keeps the side's AI and plan scripts off it too
  const w = landWorld();
  setupBombard(w, null);
  const names = [...db.types.values()].map(t => t.name),
    probe = n => ((w.owned[0] = new Set([n])), canBomb(w, 0)),
    ticket = names.find(n => /BOMBING_RUN/i.test(n) && probe(n));
  assert(ticket, 'the data has a bombing ticket the brain knows by name');
  w.owned = [new Set([ticket]), new Set([ticket])];
  w.teamSides = s => [s];
  w.map = { zones: [] };
  w.ally = (a, b) => w.team[a] === w.team[b];
  const sh = striker({ setup: { mode: 'land' }, w });
  w.shooter = sh;
  const brain = { eq: new Map(), fnOf: new Map() },
    sees = side => new Mind(brain, w, side).see('Variable_Self.IsBombingRunAvailable', [], null);
  assert.equal(sees(0), 1, 'without the window the brain sees the ticket');
  step(sh, 1);
  assert(sh.orbit.held(0, 'bomb'), "the ticket's run is held for the player");
  assert.equal(sh.orbit.held(0, 'orbital'), false, 'and only that strike');
  assert.equal(sees(0), 0, 'the land AI (landai) does not see it available');
  assert.equal(sees(1), 1, 'the AI-only side still does');
  const scripts = new LandScripts({ world: w, factions: w.factions });
  assert.equal(scripts.view.bombingRun({ id: 0 }, 900, 900), 'No bombing run available', 'a plan script is refused');
  assert(w.owned[0].has(ticket) && !w.bombing.length, 'the ticket is kept');
  // with an orbit run ready as well (a galactic battle): the held orbit run is not spent either
  Object.assign(bombRunOf(w, 0), { present: true, running: false, readyAt: 0, countdownStart: 0, interval: 120 });
  step(sh, 2);
  assert.equal(sees(0), 0);
  assert.equal(scripts.view.bombingRun({ id: 0 }, 900, 900), 'No bombing run available');
  assert.equal(bombRunOf(w, 0).running, false, 'the orbit run is kept for the player');
  step(sh, 1 + ORBIT.reserve + 1);
  assert(!sh.orbit.held(0, 'bomb'), 'the window over');
  assert.equal(sees(0), 1, 'the AI may have it');
  // a Battlefront without the orbit rules: the brain as before
  const sh2 = striker({ setup: { mode: 'land' }, w, cfg: { orbit: false } });
  w.shooter = sh2;
  step(sh2, w.time + 1);
  assert.equal(sh2.orbit.held(0, 'bomb'), false);
  assert.equal(sees(0), 1);
}
{
  // the host's own call: aimed at the sky it is refused, off the map it is kept on it as a peer's is
  const w = landWorld();
  setupBombard(w, null);
  const sh = striker({ setup: { mode: 'land', campaign: freshCb() }, w });
  step(sh, ORBIT.barrage + 1);
  // a strike is an attack: one that goes out ends the caller's spawn protection, a refused one does not
  const ended = [];
  sh.body = { side: 0 };
  sh.front = { fired: u => ended.push(u) };
  sh.eyeAt = { x: 100, y: 1200, z: 60 };
  sh.aim = { x: 100 + 1590, y: 1200, z: 60 + Math.sqrt(1600 ** 2 - 1590 ** 2) };
  assert.equal(sh.orbit.call(), 'Aim at the ground to call a strike', 'the ray met nothing: the sky');
  assert.equal(bombardOf(w, 0).run, null, 'nothing spent');
  assert.deepEqual(ended, [], 'a refused call keeps spawn protection');
  sh.aim = { x: -400, y: 1200, z: 0 };
  assert.equal(sh.orbit.call(), null);
  assert.deepEqual(ended, [sh.body], 'the strike ends it');
  const run = bombardOf(w, 0).run;
  assert(run && run.x === 0 && run.y === 1200, 'fired at the spot kept on the map');
}
{
  // the player's call at the crosshair, a peer's call, the clients' replay
  const w = landWorld();
  setupBombard(w, null);
  const sh = striker({ setup: { mode: 'land', campaign: freshCb() }, w, peers: [5, 100] });
  step(sh, 46);
  assert(sh.orbit.held(0), 'held for the player');
  const N = sh.game.shooterNet;
  const orc = N.events.filter(e => e[0] === 'orc');
  assert(orc.length >= 2, 'the charge goes out when it changes');
  N.events.length = 0;
  // a peer of the side under the enemy orbit cannot call the holder's strike
  const ended = [];
  sh.front = { fired: u => ended.push(u) };
  sh.remotes.set(100, { side: 1, dead: false });
  assert.equal(sh.orbit.remoteCall(100, { k: 'sh-orb', kind: 'orbital', x: 900, y: 900 }), 'The enemy holds the orbit: no strikes from there');
  assert.deepEqual(sh.sent.at(-1), [100, { k: 'sh-why', t: 'The enemy holds the orbit: no strikes from there' }], 'refused with sh-why');
  assert.equal(bombardOf(w, 0).run, null, "the holder's strike is untouched");
  assert.equal(sh.orbit.remoteCall(9, { k: 'sh-orb', x: 1, y: 2 }), 'Deploy first to call a strike', 'a peer with no soldier');
  assert.equal(sh.orbit.remoteCall(100, { k: 'sh-orb', x: 'x', y: 2 }), null, 'junk is dropped');
  // a peer of the holding side: the spot is kept on the map
  assert.deepEqual(ended, [], "refused peers keep their spawn protection");
  sh.remotes.set(5, { side: 0, dead: false });
  assert.equal(sh.orbit.remoteCall(5, { k: 'sh-orb', kind: 'orbital', x: 9000, y: 1200 }), null);
  assert.deepEqual(ended, [sh.remotes.get(5)], "the peer's strike ends his");
  const run = bombardOf(w, 0).run;
  assert(run && run.x === 3000 && run.y === 1200, 'fired at the clamped spot');
  assert(!sh.orbit.held(0) && w.sidePlayers[0].bombardmentOff === undefined, 'the window is closed by the call');
  const orb = N.events.find(e => e[0] === 'orb');
  assert.deepEqual(orb, ['orb', 'orbital', 0, 3000, 1200, run.di], 'the host queues the strike with its scatter start');
  assert(sh.said.some(([t, tone]) => /^Strike inbound: our orbital bombardment/.test(t) && tone === 'good'), 'the host player is told');
  assert.equal(sh.orbit.strikes.rings.length, 1, 'and gets the ring');
  assert.equal(sh.orbit.call(), 'Orbital bombardment already under way', 'a second call while it falls');
  step(sh, w.time + 1);
  assert.equal(N.events.filter(e => e[0] === 'orb').length, 1, 'one event per strike');

  // the client: the host's charge for its chip, the strike replayed on its own world, harmlessly
  const cw = landWorld();
  setupBombard(cw, null);
  cw.time = 7;
  let hurts = 0;
  cw.hurt = () => hurts++;
  const T = { bool: () => true, str: () => '', num: (k, d) => d, name: 'Dummy' },
    victims = [0, 1].map(side => ({ side, x: 3000, y: 1200, z: 0, dead: false, health: 100, maxHealth: 100, armor: '', type: T }));
  cw.units.push(...victims);
  const cl = striker({ setup: { mode: 'land', campaign: freshCb() }, w: cw, me: 1, client: true });
  assert.equal(cl.orbit.strikes.text(0), '', 'a client shows nothing before the host speaks');
  cl.orbit.netEvent(['orc', sh.orbit.strikes.rows().out]);
  assert.equal(cl.orbit.strikes.text(0), sh.orbit.strikes.text(0), "the client's chip matches the host's");
  assert.equal(bombardOf(cw, 1).present, false, 'and the denied side shows none');
  cl.orbit.netEvent(orb);
  const crun = bombardOf(cw, 0).run;
  assert(crun && crun.x === 3000 && crun.y === 1200, 'the client replays the strike');
  assert.equal(crun.di, run.di, 'from the same scatter start');
  assert(cl.said.some(([t, tone]) => /^Strike inbound: enemy orbital bombardment/.test(t) && tone === 'bad'), 'the enemy is warned');
  assert.equal(cl.orbit.strikes.rings.length, 1, 'and gets the ring');
  for (let i = 0; i < 200 && bombardOf(cw, 0).run; i++) {
    cw.time += 0.1;
    cl.orbit.clientTick(0.1);
  }
  assert.equal(bombardOf(cw, 0).run, null, 'the client steps the replay to its end');
  assert(cw.shots.length > 2, 'its shells fall');
  for (const s of cw.shots) s.onLand(s);
  assert(hurts > 0, 'they land on the enemy');
  assert(victims.every(u => u.health === 100 && !u.dead), "but the client's world takes no damage: the host's does");
  cw.time += 30;
  cl.orbit.clientTick(0.1);
  assert.equal(cl.orbit.strikes.rings.length, 0, 'the ring goes with the strike');
  // a client's key asks the host, with its guess of the strike
  cl.orbit.netEvent(['orc', [[1, -50, 0, 0, 0, 0, 0, 0, 0, 1], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]]]);
  cl.me = 0;
  cl.aim = { x: 812.34, y: 99.99 };
  assert.equal(cl.orbit.call(), null);
  assert.deepEqual(cl.sent.at(-1), [0, { k: 'sh-orb', kind: 'orbital', x: 812.3, y: 100 }]);
  cl.state = 'dead';
  assert.equal(cl.orbit.call(), 'Deploy first to call a strike');

  // a bombing run, whoever calls it, is told too, with its bomber type
  w.bombing.push({ side: 0, x: 700, y: 800, type: db.type('TIE_Bomber_Bombing_Run'), flown: false, bombs: [] });
  step(sh, w.time + 0.5);
  assert.deepEqual(N.events.filter(e => e[0] === 'orb').at(-1), ['orb', 'bomb', 0, 700, 800, 0, 'TIE_Bomber_Bombing_Run']);
  sh.orbit.dispose();
  assert.equal(sh.orbit.strikes.rings.length, 0);
}
{
  // a Combined battle in a mirror match: the holder's bombers on its own side, not the first Empire side
  const w = landWorld(['Empire', 'Empire']);
  setupBombard(w, null);
  const rec = {
    v: 1,
    src: 'combined',
    raid: false,
    fresh: false,
    defender: 1,
    teams: [
      { faction: 'EMPIRE', ships: [], bombard: null, bombers: null, station: null },
      { faction: 'EMPIRE', ships: ['Star_Destroyer'], bombard: 'Star_Destroyer', bombers: { type: 'TIE_Bomber_Bombing_Run', count: 3 }, station: null }
    ]
  };
  const sh = striker({ setup: { mode: 'land', orbit: rec }, w, me: 1 });
  step(sh, 1);
  assert.equal(bombRunOf(w, 1).present, true, 'the holder gets the bombing run');
  assert.equal(bombRunOf(w, 1).type, db.type('TIE_Bomber_Bombing_Run'));
  assert.equal(bombRunOf(w, 0).present, false, 'the other Empire side does not');
  assert.equal(bombardOf(w, 1).ship, db.type('Star_Destroyer'), "bombardment from the holder's real ship");
  assert.equal(bombardOf(w, 0).present, false, 'the skirmish rule is lifted for the side that lost orbit');
  const mmss = t => `${Math.floor(Math.ceil(t) / 60)}:${String(Math.ceil(t) % 60).padStart(2, '0')}`;
  assert.equal(
    sh.orbit.strikes.text(1),
    `BOMBARDMENT ${mmss(bombardOf(w, 1).readyAt - w.time)}  ·  BOMBING RUN ${mmss(bombRunOf(w, 1).readyAt - w.time)}`,
    'the chip lists both strikes with their time to go'
  );
  assert.equal(mmss(119.5), '2:00');
  assert(bombardCharge(w, 1) < 1);
}
{
  // "Orbit rules" off: nothing gated, held or sent, and the key says so
  const w = landWorld();
  setupBombard(w, null);
  const sh = striker({ setup: { mode: 'land', campaign: freshCb() }, w, cfg: { orbit: false }, peers: [5] });
  step(sh, MIN_BOMBARD + 1);
  assert(bombardOf(w, 1).present && bombardOf(w, 0).readyAt === MIN_BOMBARD, 'the land game rules as before');
  assert.equal(w.sidePlayers[0].bombardmentOff, undefined, 'the AI keeps the strike');
  assert.equal(sh.game.shooterNet.events.length, 0);
  assert.equal(sh.orbit.call(), 'Orbital strikes are off (Orbit rules)');
}
{
  // the strike key: Battlefront page, its own cell, a key no other field action uses
  const a = ACTIONS.find(a => a.id === 'SHOOTER_STRIKE');
  assert(a && a.page === 5 && a.extra.col === 1 && a.extra.row === 20 && /^Battlefront: /.test(a.label));
  assert.deepEqual(keysOf('SHOOTER_STRIKE'), ['KeyU']);
  const live = ACTIONS.filter(b => b.id !== a.id && (/^SHOOTER_/.test(b.id) || /^(DIRECT_VIEW|ABILITY_\d|SCROLL_\w+)$/.test(b.id)));
  for (const b of live) assert(!b.keys.includes('KeyU'), 'U does not clash with ' + b.id);
  const cells = ACTIONS.filter(b => b.page === 5 && b.extra).map(b => b.extra.col + ':' + b.extra.row);
  assert.equal(new Set(cells).size, cells.length, 'each control has its own cell');
}

// Combined battle (skirmish, single player): the space battle's survivors become the ground battle's orbit.
globalThis.location ??= { search: '' };
const { orbitFromSpace } = await import('../public/js/game/orbitstate.js');
const { pairedLand, landChoices, offered, landSetupFrom, noteOrbit, takeOrbit, toGround, GROUND, combinedRow } = await import('../public/js/game/combined.js');
const { shooterWanted } = await import('../public/js/game/shooter.js');
// entities as the page sees them at game over (the space worker's mirror): a type, a player on a team, dead or not;
// fighters are units of their squadron as well
const teamP = id => ({ team: { id } });
const ship = (name, team, more = {}) => ({ type: db.type(name), player: teamP(team), ...more });
const squadron = (name, team, alive = null, more = {}) => {
  const T = db.type(name),
    q = { isSquad: true, type: T, player: teamP(team), ...more };
  q.fighters = T.list('Squadron_Units')
    .slice(0, alive ?? Infinity)
    .map(n => ({ type: db.type(n), player: q.player, squad: q }));
  return q;
};
const spaceEnd = list => {
  const squads = list.filter(e => e.isSquad);
  return { units: [...list.filter(e => !e.isSquad), ...squads.flatMap(q => q.fighters)], squads };
};
{
  // the Empire won in space: a Star Destroyer and bombers left, the Rebels' cruiser dead
  const { units, squads } = spaceEnd([
    ship('Victory_Destroyer', 0),
    ship('Star_Destroyer', 0),
    ship('Victory_Destroyer', 0, { dead: true }),
    squadron('TIE_Bomber_Squadron', 0, 3),
    squadron('TIE_Fighter_Squadron', 0),
    squadron('TIE_Bomber_Squadron', 0, null, { dead: true }),
    ship('Calamari_Cruiser', 1, { dead: true }),
    squadron('Y-Wing_Squadron', 1, 0),
    ship('Corellian_Corvette', 7)
  ]);
  const R = orbitFromSpace(units, squads, ['Empire', 'Rebel']);
  assert.equal(R.src, 'combined');
  assert.equal(R.fresh, true, 'the space battle was just fought: the opening barrage');
  assert.equal(R.defender, 1);
  assert.deepEqual(R.teams[0].ships, ['Star_Destroyer', 'Victory_Destroyer'], 'live hulls only, capital ships first, no fighters');
  assert.equal(R.teams[0].bombard, 'Star_Destroyer', 'a hull the Empire data lists for bombardment');
  assert.deepEqual(R.teams[0].bombers, { type: 'TIE_Bomber_Bombing_Run', count: 3 }, 'the bombers still flying, with their land run');
  assert.deepEqual(R.teams[1], { faction: 'REBEL', ships: [], bombard: null, bombers: null, station: null }, 'nothing left');
  assert.equal(roleOf(R, 0, false), 'hold');
  assert.equal(roleOf(R, 1, true), 'home', 'the defender walks in under the enemy orbit');
  assert.deepEqual(JSON.parse(JSON.stringify(R)), R, 'the record goes through the page transit as JSON');
  // a station counts as the team's station, not as a hull; bomber squadrons without a fighter list bring their complement
  const S = orbitFromSpace(
    [ship('Rebel_Star_Base_3', 1, { isStation: true })],
    [{ isSquad: true, type: db.type('Y-Wing_Squadron'), player: teamP(1) }],
    ['Empire', 'Rebel']
  );
  assert.deepEqual(S.teams[1].ships, []);
  assert.equal(S.teams[1].station, 'Rebel_Star_Base_3');
  assert.deepEqual(S.teams[1].bombers, { type: 'Y-Wing_Bombing_Run', count: 3 });
  assert.equal(roleOf(S, 1, true), 'hold');
  assert.equal(orbitFromSpace([], [], []), null);
}
{
  // team 0 wiped out in space: the invader still lands, under an enemy orbit
  const { units, squads } = spaceEnd([ship('Star_Destroyer', 0, { dead: true }), ship('Calamari_Cruiser', 1)]);
  const R = orbitFromSpace(units, squads, ['Empire', 'Rebel']);
  assert.equal(roleOf(R, 0, false), 'lost');
  assert.equal(roleOf(R, 1, true), 'hold');
  // both sides with hulls left: contested; nobody: open
  assert.equal(roleOf(orbitFromSpace([ship('Star_Destroyer', 0), ship('Nebulon_B_Frigate', 1)], [], ['Empire', 'Rebel']), 0), 'contest');
  assert.equal(roleOf(orbitFromSpace([], [], ['Empire', 'Rebel']), 0), 'open');
}
{
  // map pairing: _MP_SPACE_X to _MP_LAND_X, the list's own spelling; four space maps have no land twin
  const lands = ['_MP_LAND_ENDOR.TED', '_MP_LAND_TATOOINE.TED', '_MP_LAND_BOTHAWUI.TED', '_MP_LAND_HOTH.TED'];
  assert.equal(pairedLand('_MP_SPACE_TATOOINE.TED', lands), '_MP_LAND_TATOOINE.TED');
  assert.equal(pairedLand('_mp_space_tatooine.ted', lands), '_MP_LAND_TATOOINE.TED');
  assert.equal(pairedLand('Data/CustomMaps/_MP_SPACE_HOTH.TED', lands), '_MP_LAND_HOTH.TED');
  for (const m of ['_MP_SPACE_CORUSCANT.TED', '_MP_SPACE_KASHYYYK.TED', '_MP_SPACE_KUAT.TED', '_MP_SPACE_THEMAW.TED'])
    assert.equal(pairedLand(m, lands), null, m + ' has no land map: the player picks');
  assert.equal(pairedLand('_MP_SPACE_DANTOOINE.TED', lands), null, 'not in the list: not offered');
  // a campaign map goes through its planet type, when that land map is in the list
  const planet = [...db.types.values()].find(t => /\.ted$/i.test(t.str('Space_Tactical_Map')) && /\.ted$/i.test(t.str('Land_Tactical_Map')));
  assert(planet, 'a planet with both tactical maps');
  const land = planet.str('Land_Tactical_Map').trim();
  assert.equal(pairedLand(planet.str('Space_Tactical_Map').trim(), [land.toUpperCase()]), land.toUpperCase());
  assert.equal(pairedLand(planet.str('Space_Tactical_Map').trim(), lands), null);
  // the choices: the paired map first, maps without a start for every fleet left out, the paired one too
  const starts = { '_MP_LAND_ENDOR.TED': 6, '_MP_LAND_TATOOINE.TED': 4, '_MP_LAND_BOTHAWUI.TED': 2, '_MP_LAND_HOTH.TED': 6 };
  assert.deepEqual(landChoices('_MP_SPACE_BOTHAWUI.TED', lands, 2, m => starts[m]), {
    paired: '_MP_LAND_BOTHAWUI.TED',
    list: ['_MP_LAND_BOTHAWUI.TED', '_MP_LAND_ENDOR.TED', '_MP_LAND_TATOOINE.TED', '_MP_LAND_HOTH.TED']
  });
  assert.deepEqual(landChoices('_MP_SPACE_BOTHAWUI.TED', lands, 4, m => starts[m]), {
    paired: null,
    list: ['_MP_LAND_ENDOR.TED', '_MP_LAND_TATOOINE.TED', '_MP_LAND_HOTH.TED']
  });
  assert.deepEqual(landChoices('_MP_SPACE_KUAT.TED', lands, 6, m => starts[m]).list, ['_MP_LAND_ENDOR.TED', '_MP_LAND_HOTH.TED']);
}
{
  // offered only with Battlefront on, two teams, no net, the player not only watching
  assert.equal(offered({ shooter: true, teams: 2, net: false, spectate: false }), true);
  assert.equal(offered({ shooter: false, teams: 2, net: false, spectate: false }), false);
  assert.equal(offered({ shooter: true, teams: 3, net: false, spectate: false }), false);
  assert.equal(offered({ shooter: true, teams: 2, net: { session: {} }, spectate: false }), false);
  assert.equal(offered({ shooter: true, teams: 2, net: false, spectate: true }), false);
}
{
  // the ground battle's setup: a plain land skirmish played in Battlefront with the orbit record in place of a campaign
  const space = {
    mode: 'space',
    type: 'instant',
    mapFile: '_MP_SPACE_TATOOINE.TED',
    credits: 0,
    popCap: 0,
    fog: true,
    teamFactions: ['Empire', 'Rebel'],
    players: [
      { human: true, team: 0, color: '#3aa0ff', auto: false },
      { human: false, team: 1, difficulty: 'hard', color: '#ff8a2a', auto: false },
      { human: false, team: 0, difficulty: 'easy', color: '#b46cff', auto: false }
    ],
    instant: { turn: 1, armies: [['Star_Destroyer'], ['Calamari_Cruiser'], ['Victory_Destroyer']] },
    combined: { land: '_MP_LAND_TATOOINE.TED' }
  };
  const before = JSON.stringify(space);
  const orbit = orbitFromSpace([ship('Star_Destroyer', 0)], [], space.teamFactions);
  const L = landSetupFrom(space, orbit);
  assert.deepEqual(L, {
    mode: 'land',
    mapFile: '_MP_LAND_TATOOINE.TED',
    preBuilt: true,
    credits: GROUND.credits,
    popCap: GROUND.popCap,
    fog: false,
    teamFactions: ['Empire', 'Rebel'],
    players: [
      { human: true, team: 0, color: '#3aa0ff', auto: false },
      { human: false, team: 1, difficulty: 'hard', color: '#ff8a2a', auto: false },
      { human: false, team: 0, difficulty: 'easy', color: '#b46cff', auto: false }
    ],
    shooter: true,
    orbit
  });
  for (const k of ['instant', 'type', 'net', 'combined', 'campaign', 'spectate']) assert(!(k in L), 'no ' + k);
  assert.equal(JSON.stringify(space), before, 'the space setup is left alone');
  const was = globalThis.shooterMode;
  globalThis.shooterMode = false;
  assert.equal(shooterWanted(L), true, 'Battlefront even when the option was switched off since');
  assert.equal(shooterWanted(space), false, 'the space battle is not');
  globalThis.shooterMode = was;
  assert.equal(orbitOf(L), orbit, 'the land battle reads the record from the setup');
  // the land game's orbit front on it: sides follow the land teams
  const sh = { game: { setup: L, teams: [0, 1, 0], factions: ['EMPIRE', 'REBEL', 'EMPIRE'] }, cfg: {} };
  const F = new OrbitFront(sh);
  assert.deepEqual([F.role(0), F.role(1), F.role(2)], ['hold', 'home', 'hold']);
  assert.equal(F.waveEvery(0), ORBIT.hold.every);
  assert.equal(F.drops(1), false, 'the defender walks in');
}
{
  // game over: the record is taken once, just after (the worker's last record kills its units after its events),
  // with a word on what comes next; Continue stages it
  const said = [],
    staged = [],
    queued = [];
  const game = {
    setup: { mode: 'space', teamFactions: ['Empire', 'Rebel'], players: [{ human: true, team: 0, color: '#fff' }], combined: { land: '_MP_LAND_TATOOINE.TED' } },
    human: { team: { id: 0 } },
    world: spaceEnd([ship('Star_Destroyer', 0), ship('Calamari_Cruiser', 1)]),
    message: (t, cls) => said.push([t, cls])
  };
  noteOrbit(game, f => queued.push(f));
  assert.equal(game.combinedOrbit, undefined, 'not taken while the game over plays');
  assert.equal(queued.length, 1);
  // the rest of the record: the Star Destroyer whose loss ended the battle dies
  game.world.units[0].dead = true;
  queued[0]();
  const R = game.combinedOrbit;
  assert.equal(roleOf(R, 0), 'lost');
  assert.equal(said.length, 1);
  assert.match(said[0][0], /^Orbit lost\. Continue to land on .*Tatooine.* under fire\.$/i);
  assert.equal(said[0][1], 'bad');
  // what happens after game over (keep watching) does not change it
  game.world.units[1].dead = true;
  noteOrbit(game, f => queued.push(f));
  assert.equal(queued.length, 1, 'noted once');
  assert.equal(takeOrbit(game), R);
  assert.equal(said.length, 1, 'said once');
  toGround(game, s => staged.push(s));
  assert.equal(staged.length, 1);
  assert.equal(staged[0].mode, 'land');
  assert.equal(staged[0].orbit, R);
  assert.equal(staged[0].mapFile, '_MP_LAND_TATOOINE.TED');
  // the real gameOver hook queues a microtask: taken by the time the page's next task runs
  const quick = { ...game, combinedNoted: false, combinedOrbit: undefined, message: () => {} };
  noteOrbit(quick);
  assert.equal(quick.combinedOrbit, undefined);
  await null;
  assert.equal(roleOf(quick.combinedOrbit, 0), 'open', 'both hulls dead by now');
  // Continue straight away (no game over seen): taken then
  const direct = { ...game, combinedNoted: false, combinedOrbit: undefined, message: () => {} };
  toGround(direct, s => staged.push(s));
  assert.equal(staged[1].orbit, direct.combinedOrbit);
  // no combined setup: nothing taken
  const plain = { setup: { mode: 'space' }, world: game.world, message: () => assert.fail('no word') };
  noteOrbit(plain, () => assert.fail('nothing queued'));
  assert.equal(takeOrbit(plain), null);
  assert.equal(plain.combinedOrbit, undefined);
}
{
  // Instant Battle's option row, on stand-ins for the menu's el / button / select and its state
  const node = tag => ({
    tag,
    textContent: '',
    title: '',
    style: {},
    disabled: false,
    kids: [],
    on: new Set(),
    classList: {
      toggle(c, v) {
        this.n.on[v ? 'add' : 'delete'](c);
      }
    },
    append(...k) {
      this.kids.push(...k);
      k.forEach(c => (c.parent = this));
    },
    replaceWith(n) {
      const P = this.parent;
      P.kids[P.kids.indexOf(this)] = n;
      n.parent = P;
    }
  });
  const el = tag => {
    const n = node(tag);
    n.classList.n = n;
    return n;
  };
  const button = (label, fn) => Object.assign(el('button'), { textContent: label, click: fn });
  const select = (options, value, fn) => Object.assign(el('select'), { options, value, change: v => fn(v) });
  const lands = ['_MP_LAND_ENDOR.TED', '_MP_LAND_TATOOINE.TED', '_MP_LAND_BOTHAWUI.TED', '_MP_LAND_HOTH.TED'];
  const starts = { '_MP_LAND_ENDOR.TED': 6, '_MP_LAND_TATOOINE.TED': 4, '_MP_LAND_BOTHAWUI.TED': 2, '_MP_LAND_HOTH.TED': 6 };
  const watching = p => p.team === -1;
  const seat = (kind, team) => ({ kind, team });
  const M = { st: { mapFile: '_MP_SPACE_TATOOINE.TED' }, players: [seat('you', 0), seat('ai', 1)] };
  const menu = () => ({
    st: M.st,
    players: M.players,
    watching,
    filled: () => M.players.filter(p => p.kind !== 'open' && !watching(p)),
    teamsUsed: () => [...new Set(M.players.filter(p => p.kind !== 'open' && !watching(p)).map(p => p.team))]
  });
  const was = [globalThis.shooterMode, globalThis.localStorage];
  const kept = {};
  globalThis.localStorage = { getItem: k => kept[k] ?? null, setItem: (k, v) => (kept[k] = v) };
  globalThis.shooterMode = true;
  const G = combinedRow({ landMaps: lands, el, button, select, menu, starts: m => starts[m] }),
    toggle = G.el.kids[0],
    pick = () => G.el.kids[1];
  G.update();
  assert.equal(G.el.style.display, '', 'shown: Battlefront on, two teams');
  assert.equal(toggle.textContent, 'Then fight for the surface: Off', 'off until switched on');
  assert.deepEqual(G.part(), {}, 'off: nothing in the setup');
  toggle.click();
  assert.equal(kept['swr-combined'], '1', 'remembered');
  assert.equal(toggle.textContent, 'Then fight for the surface: On');
  assert(toggle.on.has('on'));
  assert.equal(pick().tag, 'select');
  assert.equal(pick().value, '_MP_LAND_TATOOINE.TED', 'the paired map picked');
  assert.match(pick().options[0][1], /\(paired\)$/);
  assert.deepEqual(G.part(), { combined: { land: '_MP_LAND_TATOOINE.TED' } });
  // a map of the player's own choosing stays while the space map does not change...
  pick().change('_MP_LAND_ENDOR.TED');
  G.update();
  assert.deepEqual(G.part(), { combined: { land: '_MP_LAND_ENDOR.TED' } });
  // ...and the paired one is picked again when it does
  M.st = { mapFile: '_MP_SPACE_HOTH.TED' };
  G.update();
  assert.equal(pick().value, '_MP_LAND_HOTH.TED');
  assert.deepEqual(G.part(), { combined: { land: '_MP_LAND_HOTH.TED' } });
  // a space map without a land twin keeps the pick
  M.st = { mapFile: '_MP_SPACE_KUAT.TED' };
  G.update();
  assert.deepEqual(G.part(), { combined: { land: '_MP_LAND_HOTH.TED' } });
  // fleets added: a picked map without a start for each is dropped for one that has
  M.st = { mapFile: '_MP_SPACE_TATOOINE.TED' };
  G.update();
  M.players = [seat('you', 0), seat('ai', 1), seat('ai', 0), seat('ai', 1), seat('ai', 1)];
  assert.deepEqual(G.part(), { combined: { land: '_MP_LAND_ENDOR.TED' } }, 'Tatooine has 4 starts: checked again at launch');
  assert.deepEqual(
    pick().options.map(o => o[0]),
    ['_MP_LAND_ENDOR.TED', '_MP_LAND_HOTH.TED']
  );
  // no land map has room: the button says so and the battle stays a plain one
  M.players = Array.from({ length: 7 }, (_, i) => seat(i ? 'ai' : 'you', i % 2));
  G.update();
  assert.equal(G.el.style.display, '');
  assert.equal(toggle.disabled, true);
  assert.match(toggle.textContent, /no land map fits/);
  assert(!toggle.on.has('on'));
  assert.equal(pick().style.display, 'none');
  assert.deepEqual(G.part(), {});
  // three teams, only watching, Battlefront off: hidden, nothing in the setup
  M.players = [seat('you', 0), seat('ai', 1), seat('ai', 2)];
  G.update();
  assert.equal(G.el.style.display, 'none');
  assert.deepEqual(G.part(), {});
  M.players = [seat('you', -1), seat('ai', 0), seat('ai', 1)];
  G.update();
  assert.equal(G.el.style.display, 'none');
  assert.deepEqual(G.part(), {});
  M.players = [seat('you', 0), seat('ai', 1)];
  globalThis.shooterMode = false;
  G.update();
  assert.equal(G.el.style.display, 'none');
  assert.deepEqual(G.part(), {});
  globalThis.shooterMode = true;
  G.update();
  assert.deepEqual(G.part(), { combined: { land: '_MP_LAND_TATOOINE.TED' } }, 'back on: the paired map');
  // switched off: nothing, remembered for the next menu
  toggle.click();
  assert.deepEqual(G.part(), {});
  assert.equal(kept['swr-combined'], '0');
  assert.equal(pick().style.display, 'none');
  // no land maps at all: never shown
  const N = combinedRow({ landMaps: [], el, button, select, menu });
  N.update();
  assert.equal(N.el.style.display, 'none');
  assert.deepEqual(N.part(), {});
  [globalThis.shooterMode, globalThis.localStorage] = was;
}
{
  // the hooks in upstream files stay one guarded line each
  const { readFileSync } = await import('node:fs');
  const src = f => readFileSync(new URL('../public/js/' + f, import.meta.url), 'utf8');
  assert.match(src('main.js'), /\n    if \(this\.setup\?\.combined\) noteOrbit\(this\);\n/);
  assert.equal(src('game/summary.js').match(/else if \(game\.setup\?\.combined\) toGround\(game\);/g).length, 2);
  assert.match(src('game/instantmenu.js'), /if \(ground\) Object\.assign\(setup, ground\.part\(\)\);/);
  // the menu state the row reads, by name: an upstream rename shows here, not as a row that stops updating
  const im = src('game/instantmenu.js');
  assert.match(im, /menu: \(\) => \(\{ st, filled, teamsUsed, players, watching \}\)/);
  for (const re of [/\n  const filled = \(\) => /, /\n  const teamsUsed = \(\) => /, /\nconst watching = p => /, /\n  let players = /, /\bst\.mapFile = /])
    assert.match(im, re);
  assert.match(im, /\n    ground\?\.update\(\);\n/, 'redrawn with the map options');
  assert.match(src('main.js'), /landMaps: \[\.\.\.landMaps, /, 'the land maps handed to the menu');
  // the saves keep what the second half needs: the space battle its land map, the ground battle its record
  assert.match(src('game/savegame.js'), /\n      \.\.\.\(setup\.combined \? \{ combined: \{ land: setup\.combined\.land \} \} : \{\}\),\n/);
  assert.match(src('game/landgame.js'), /\n        \.\.\.\(s\.orbit \? \{ orbit: s\.orbit \} : \{\}\),\n/);
  // a client takes the host's record from sh-all on its own, now that no SkyFleet carries it
  assert.match(src('game/shooternet.js'), /\n    if \(m\.orb !== undefined\) this\.game\.shooter\?\.orbit\?\.netRec\(m\.orb\);\n/);
  assert.match(src('game/shooternet.js'), /k: 'sh-all', .*, orb: this\.game\.shooter\?\.orbit\?\.netOut\(\) \?\? null \}\);\n/);
  // and nothing of the retired SkyFleet is left to fight upstream's sky (Shooter.sky, cfg.sky and the 'sky' event)
  for (const f of ['game/shooter.js', 'game/shuttle.js', 'game/shooternet.js', 'game/shootersave.js', 'game/landgame.js'])
    assert.doesNotMatch(src(f), /SkyFleet|skyfleet\.js|sky\??\.(plan|settle|drive|after|descentFor|atRest|goHome|netFleet|rec|prepare)\(/, f);
}

console.log(
  'PASS: orbit - record from the galaxy snapshot (fleets at the planet, warships only, station, bombard, bombers, fresh), roles, JSON round trip, orbit hulls of real survivors (up to 3, defender empty, frigate, raid station, allies, whole count on low detail), no orbit fleet without a record, host decides for clients (sh-all), deploy line on its own row; wave pace by role (12 s holder, 15 s at home, 22 s raiders), no-drop sides walk in through direct() without a dropship, queued players wait and count down, first raid wave drops, client wait text, walk-ins face the middle at a held post (peer points snapped), late-join clients and shuttles-off hosts told by the record, unchanged 15 s without a record, pace on the deploy line; strikes - gating by orbit (skirmish rule lifted, plain skirmish kept), opening barrage, reserve window with script values (also set during the window), opened before ready, lifted in the tactical view, kept off the land AI and plan scripts with a bombing ticket, calls before ready, sky and off-map aim, peer calls from the wrong side refused and clamped, orb and orc events, harmless client replay from the same scatter start, warnings and rings, mirror-match bombers, rules off, the U key; combined battle - survivors at game over (live hulls, station, bombers in flight), invader wiped out lands under fire, map pairing and choices, offered when, the ground setup (Battlefront, no instant/net), game-over word and Continue, the Instant Battle row (shown when, paired map picked again, picks dropped when fleets no longer fit, no map fits, part()), upstream hooks and the saves'
);
process.exit(0);
