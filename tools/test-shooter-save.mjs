// Battlefront save round trips (bug 6): a battle saved mid-fight loads back as a Battlefront battle, with its tickets,
// the played soldier (on foot, driving, dead, or still in a landed dropship's bay), vehicle crews, the conquest
// record and the sky fleet. The save and the load go through landgame's own landSnapshot, landRestore, thingRef and
// savedThing, on a world that stands in for the real one (its spawn makes a plain squad and counts the calls).
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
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
globalThis.parent ??= globalThis;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.location ??= { search: '' };
globalThis.addEventListener ??= () => {};
const THREE = await import('three');
const { db, loadGameData } = await import('../public/js/gamedata.js');
await loadGameData();
const { LandWorld } = await import('../public/js/game/land.js');
const { Shooter, shooterWanted } = await import('../public/js/game/shooter.js');
const { shooterSnapshot, restoreShooter } = await import('../public/js/game/shootersave.js');
const { shooterNoSave } = await import('../public/js/game/savegame.js');
const { saveable } = await import('../public/js/game/resume.js');
const { LandGame } = await import('../public/js/game/landgame.js');
const { SquadOrders } = await import('../public/js/game/squadorders.js');
const { hostOf, putInside } = await import('../public/js/game/landbase.js');

const T = name => {
  const t = db.type(name);
  assert(t, name);
  return t;
};
const json = v => JSON.parse(JSON.stringify(v));

const makeWorld = () =>
  Object.assign(Object.create(LandWorld.prototype), {
    time: 0,
    wild: 3,
    n: 50,
    shots: [],
    units: [],
    squads: [],
    team: [0, 1, 2, 3],
    factions: ['EMPIRE', 'REBEL'],
    mods: [],
    shields: [],
    sideMods: null,
    transports: [],
    beaten: new Set(),
    terrain: { size: 11, heights: new Float32Array(121) },
    nearestOpen: (x, y) => ({ x, y }),
    unstamp: () => {},
    order: () => {},
    scene: { remove: () => {}, add: () => {} },
    // what landSnapshot reads and landRestore writes back, empty here
    weather: { i: 0, left: 0, out: false, phases: [] },
    spawners: new Map(),
    queues: [
      { units: [], upgrades: [] },
      { units: [], upgrades: [] }
    ],
    owned: [new Set(), new Set()],
    orbitals: [],
    bombRuns: [],
    credits: [0, 0],
    ready: [[], []],
    scriptPoints: [],
    points: [],
    sites: [],
    garrisons: new Map(),
    energyOf: () => null,
    reinforce: async () => null,
    spawned: 0,
    // a saved squad comes back as its first member's type, at his place and health
    async spawn(name, x, y, h, side, members) {
      this.spawned++;
      const m = members && members[0],
        company = m && m.type !== name ? name : null,
        u = spawn(this, m ? m.type : name, side, x, y, company);
      if (m) u.health = m.hp;
      return u.squad;
    }
  });

// One squad of one unit, as Battlefront fields them; a vehicle squad is a company of vehicles.
const spawn = (w, name, side, x, y, company = null) => {
  const t = T(name),
    vehicle = !/infantry/i.test(t.str('MovementClass')),
    q = { type: company ? T(company) : t, side, members: [], native: false, abilities: [], mates: null },
    u = {
      type: t,
      x,
      y,
      z: 0,
      side,
      squad: q,
      heading: 0.5,
      dead: false,
      health: 100,
      maxHealth: 100,
      hitRadius: vehicle ? 10 : 2,
      aimZ: 6,
      speed: 30,
      range: 150,
      need: 1,
      path: [],
      kind: vehicle ? 'VEHICLE' : 'INFANTRY',
      foot: !vehicle,
      shield: 0,
      off: { x: 0, y: 0 },
      holder: new THREE.Object3D()
    };
  u.weapon = { proj: db.type(t.list('Projectile_Types')[0]), damage: 10, recharge: 1, cooldown: 0, left: 0, pulses: 1 };
  q.members.push(u);
  w.squads.push(q);
  w.units.push(u);
  return u;
};

const makeShooter = (w, setup = {}) => {
  const sh = Object.assign(Object.create(Shooter.prototype), {
    world: w,
    game: { setup, factions: ['EMPIRE', 'REBEL'], keys: null, invasionBook: setup.campaign ? { companies: new Map(), pending: 0 } : null },
    me: 0,
    body: null,
    rideQ: null,
    gunQ: null,
    post: null,
    state: 'deploy',
    readyAt: 0,
    role: 'trooper',
    third: true,
    yaw: 0,
    pitch: -0.05,
    P: { f: 0, s: 0, h: 0, vz: 0, yaw: 0 },
    A: { v: 0 },
    spot: {},
    twist: { rigid: [] },
    gun: { kind: 'heat', heat: 0, hot: false, lastShot: -9, per: 0.1, ammo: 0, max: 0, refillAt: 0, reloadAt: 0 },
    cfg: { crosshair: 'dot' },
    cross: {},
    tip: {},
    panel: { style: {} },
    hud: { style: {} },
    hinted: true,
    ov: null,
    lock: () => {},
    hurtMarks: [],
    crewed: new Set(),
    kept: new WeakSet(),
    bornOf: new WeakMap(),
    singles: new WeakSet(),
    firstOf: new WeakMap(),
    dummyOf: new Map(),
    pendingDummies: [],
    bots: new Map(),
    remotes: new Map(),
    lastOf: new Map(),
    spawning: 0,
    guardLifts: 0,
    benchN: 0,
    respawns: [],
    spawningN: [],
    noFootClass: [],
    tickets: [150, 150],
    ticketStart: 150,
    history: [],
    historyAt: 0,
    bleedAt: 0,
    lowWarned: [],
    kills: 0,
    deaths: 0,
    assists: 0,
    caps: 0,
    matchScore: 0,
    heroAt: 500,
    heroSaid: false,
    stats: { heads: 0, vehicles: 0 },
    losses: [],
    ledger: new Map(),
    names: new Map(),
    nameCount: [],
    introAt: 0,
    introUntil: 0,
    conquest: setup.campaign ? { ready: false, pools: new Map(), byUnit: new WeakMap(), crewed: new WeakSet() } : null,
    waves: { room: null, inRoom: () => false, endRoom: () => {}, on: () => false, sent: [] },
    sky: {
      planned: false,
      ships: [],
      spare: [],
      on: () => true,
      prepare() {},
      add(r) {
        this.ships.push({ side: r[0], type: db.type(r[1]), list: [], x: r[2], y: r[3], z: r[4], heading: r[5] });
      }
    }
  });
  return sh;
};

// A save, then a load, the way landgame does them: landSnapshot writes the land battle with the Battlefront part
// under it, landRestore makes every squad again in save order, then the hook in LandGame.start puts the Battlefront
// part back with savedThing.
const gameOf = (w, sh) =>
  Object.assign(Object.create(LandGame.prototype), {
    world: w,
    setup: {
      mode: 'land',
      mapFile: 'test.ted',
      teamFactions: ['EMPIRE', 'REBEL'],
      players: [{ human: true, team: 0 }, { team: 1 }],
      ...sh.game.setup
    },
    map: { planet: 'Test' },
    speed: 1,
    view: { x: 0, y: 0, dist: 500, yaw: 0, pitch: -1 },
    me: 0,
    shooter: sh,
    scripts: null,
    factions: ['EMPIRE', 'REBEL'],
    say: () => {}
  });
// (map: what the map itself makes again on a load, before the save goes back on)
const roundTrip = async (shA, wA, setup = {}, map = () => {}) => {
  const snap = json(gameOf(wA, shA).landSnapshot('', { version: 1, build: 'test' }));
  const wB = makeWorld(),
    shB = makeShooter(wB, setup),
    gB = gameOf(wB, shB);
  gB.setup.restore = snap;
  map(wB);
  const made = await gB.landRestore(snap.battle),
    spawned = wB.spawned;
  restoreShooter(shB, snap.battle.shooter, gB.savedThing(made), made.squads);
  await new Promise(r => setTimeout(r, 0));
  return { shB, wB, squads: made.squads, made, saved: snap.battle.shooter, snap, spawned };
};

// A skirmish: tickets, the soldier on foot, a crewed enemy tank, the scores, the sky fleet.
{
  const w = makeWorld(),
    sh = makeShooter(w);
  w.time = 312.4;
  const bot = spawn(w, 'Squad_Stormtrooper', 0, 100, 100),
    me = spawn(w, 'Squad_Stormtrooper', 0, 140, 90),
    tank = spawn(w, 'T2B_Tank', 1, 600, 600, 'Rebel_Light_Tank_Brigade'),
    driver = spawn(w, 'Rebel_Trooper', 1, 590, 600),
    foe = spawn(w, 'Rebel_Trooper', 1, 700, 650);
  for (const q of w.squads) sh.made(q);
  assert(sh.crewed.has(tank.squad), 'the tank has crew seats');
  sh.board(driver, tank.squad);
  sh.possess(me.squad, me, false);
  sh.nades = 1;
  sh.gun.heat = 0.4;
  sh.yaw = sh.P.yaw = 1.25;
  me.health = 63;
  sh.tickets = [97, 64];
  sh.history = [
    [5.04, 150, 150],
    [305, 99, 70]
  ];
  sh.historyAt = 310;
  sh.bleedAt = 314.5;
  sh.lowWarned.t1 = true;
  Object.assign(sh, { kills: 7, deaths: 2, assists: 3, caps: 2, matchScore: 450, heroAt: 600 });
  sh.stats.heads = 4;
  sh.losses = [12, 30];
  sh.record(me).kills = 7;
  sh.record(foe).kills = 12;
  sh.nameFor(bot);
  // a long battle: many more bots on the table than a save keeps, all of them ahead of the player
  for (let i = 0; i < 45; i++) sh.ledger.set({}, { name: 'Bot ' + i, side: 1, kills: 10, vkills: 0, caps: 0, me: false });
  // a Battlefront dropship coming down, and a plain reinforcement landing
  w.transports.push(
    { stage: 'land', typeName: 'Rebel_Trooper', side: 1, x: 800, y: 800, cargo: async () => [] },
    { stage: 'land', typeName: 'Squad_Stormtrooper', side: 0, x: 200, y: 220 }
  );
  // the rebels have sent a wave already: under an enemy orbit raiders drop only their first (orbit rules)
  sh.waves.sent[1] = 3;
  sh.sky.planned = true;
  sh.sky.ships.push(
    { side: 0, type: T('Star_Destroyer'), list: [], x: -1600, y: 400, z: 2600, heading: 1.57 },
    { side: 1, type: null, list: [T('Calamari_Cruiser')], x: 3200, y: 400, z: 2600, heading: -1.57 }
  );
  // a hull the lowest detail level keeps off screen (orbit rules) is saved too
  sh.sky.spare.push([0, 'Victory_Destroyer', -1600, 2400, 2600, 1.57]);

  const { shB, wB, squads, saved, snap, made, spawned } = await roundTrip(sh, w);
  assert.equal(saved.v, 1);
  assert.equal(snap.setup.shooter, true, 'the save says it is a Battlefront battle');
  assert.equal(snap.battle.shooter, saved, 'with the mode under the battle, where shooterWanted looks');
  assert(snap.name.includes('(Battlefront)'));
  assert.deepEqual(
    snap.battle.landing.map(l => l.type),
    ['Squad_Stormtrooper'],
    'a Battlefront dropship in the air is not saved, a plain landing is'
  );
  assert.equal(made.landing.length, 1);
  assert.equal(spawned, w.squads.length + 1, 'the load makes every squad and the one landing');
  assert.equal(wB.spawned, spawned, 'and the Battlefront part spawns nothing more');
  assert.deepEqual(shB.tickets, [97, 64], 'the tickets come back');
  assert.equal(shB.ticketStart, 150);
  assert.deepEqual(
    shB.history,
    [
      [5, 150, 150],
      [305, 99, 70]
    ],
    'and their history, for the end of battle graph'
  );
  assert.equal(shB.bleedAt, 314.5, 'the next bleed is not brought forward');
  assert.deepEqual([!!shB.waves.sent[0], !!shB.waves.sent[1]], [false, true], 'a side that sent a wave has sent it after a load too');
  assert.equal(shB.lowWarned.t1, true, 'a low tickets warning is not given twice');
  assert.equal(shB.state, 'alive', 'the player is playing on');
  const meB = squads[1].members[0];
  assert.equal(shB.body, meB, 'in the very soldier he played');
  assert.equal(meB.pilot, shB.P, 'his input drives that soldier');
  assert.equal(meB.squad.noAI, true, 'not the AI');
  assert.equal(meB.health, 63);
  assert.equal(shB.nades, 1, 'with the grenades he had left');
  assert(Math.abs(shB.gun.heat - 0.4) < 1e-9, 'and his gun as hot as it was');
  assert.equal(shB.yaw, 1.25, 'looking the same way');
  assert.equal(shB.introAt, 1, 'no opening fly-over on a load');
  assert.equal(squads[0].members[0].pilot, undefined, 'the other soldier is a bot');
  const tankB = squads[2],
    driverB = squads[3].members[0];
  assert(shB.crewed.has(tankB), 'the loaded tank has its crew seats again');
  assert.equal(tankB.crew.in, driverB, 'and its driver back in it');
  assert.equal(driverB.inside, tankB.members[0]);
  assert.equal(driverB.holder.visible, false);
  assert.equal(tankB.noAI, false, 'a crewed vehicle fights under its AI');
  assert(meB.cmods, 'soldiers get the longer Battlefront range back');
  assert.deepEqual(
    [shB.kills, shB.deaths, shB.assists, shB.caps, shB.matchScore, shB.heroAt, shB.stats.heads],
    [7, 2, 3, 2, 450, 600, 4],
    'the scores and the hero unlock'
  );
  assert.deepEqual(shB.losses, [12, 30]);
  assert.equal(shB.ledger.get('me').kills, 7, 'the player keeps his line on the end of battle table, though behind 40 bots');
  assert.equal(shB.ledger.size, 41, 'which keeps only the best 40 bots');
  assert.equal(shB.ledger.get(squads[4].members[0])?.kills, 12, 'and a bot his');
  assert.equal(shB.names.get(squads[0].members[0]), sh.names.get(bot), 'bots keep their names');
  assert.deepEqual(
    shB.sky.ships.map(S => [S.side, S.type?.name, S.x, S.z]),
    [
      [0, 'Star_Destroyer', -1600, 2600],
      [1, 'Calamari_Cruiser', 3200, 2600],
      [0, 'Victory_Destroyer', -1600, 2600]
    ],
    'the capital ships hang where they were, the one a low detail level kept off screen too'
  );
  assert.equal(shB.sky.planned, true, 'and are not placed again');
  assert.equal(shB.savedCap, sh.fieldCap(), 'the field cap is the one the battle had');
  globalThis.shooterCap = 120;
  assert.equal(shB.fieldCap(), saved.cap, 'whatever the option says now');
  delete globalThis.shooterCap;
  assert.equal(wB.units.length, w.units.length + 1, 'the saved units and the landed squad, nothing more');
}

// Conquest: a crewed vehicle lost before the save still counts in each side's starting tickets after the load, so
// the ticket bars and the low-ticket warning measure against the battle's real start.
{
  const campaign = {
    attacker: { side: 0, units: [{ gid: 11, type: 'Imperial_Stormtrooper_Squad' }] },
    defender: { side: 1, units: [{ gid: 22, type: 'Rebel_Infantry_Squad' }] }
  };
  const w = makeWorld(),
    sh = makeShooter(w, { campaign });
  w.time = 60;
  spawn(w, 'Squad_Stormtrooper', 0, 100, 100);
  spawn(w, 'Rebel_Trooper', 1, 800, 800);
  const tank = spawn(w, 'T2B_Tank', 1, 900, 800, 'Rebel_Light_Tank_Brigade');
  for (const q of w.squads) sh.made(q);
  sh.conquestSetup();
  const starts = sh.ticketStarts.slice();
  tank.dead = true;
  w.units = w.units.filter(u => u !== tank);
  w.squads = w.squads.filter(q => q !== tank.squad);
  sh.crewed.delete(tank.squad);
  const { shB } = await roundTrip(sh, w, { campaign });
  assert.deepEqual(shB.ticketStarts, starts, "each side's ticket bar measures against the battle's real start");
}

// Conquest: the player drives a walker; the companies keep the lives they had, and the tickets are their sum.
{
  const campaign = {
    attacker: { side: 0, units: [{ gid: 11, type: 'Imperial_Stormtrooper_Squad' }] },
    defender: { side: 1, units: [{ gid: 22, type: 'Rebel_Infantry_Squad' }] }
  };
  const w = makeWorld(),
    sh = makeShooter(w, { campaign });
  w.time = 95;
  const me = spawn(w, 'Squad_Stormtrooper', 0, 100, 100),
    walker = spawn(w, 'AT_ST_Walker', 0, 120, 100),
    bot = spawn(w, 'Squad_Stormtrooper', 0, 160, 100),
    rebel = spawn(w, 'Rebel_Trooper', 1, 800, 800),
    tank = spawn(w, 'T2B_Tank', 1, 900, 800, 'Rebel_Light_Tank_Brigade');
  for (const q of w.squads) sh.made(q);
  sh.conquest.crewed.add(tank.squad);
  sh.conquestSetup();
  assert(sh.conquest.ready && sh.conquest.pools.size === 2);
  sh.claimFor(me.squad, 11);
  sh.claimFor(bot.squad, 11);
  sh.claimFor(rebel.squad, 22);
  sh.conquest.pools.get(11).lives = 140;
  sh.conquest.pools.get(22).lives = 37;
  sh.conquestTally();
  const want = sh.tickets.slice();
  sh.role = 'heavy';
  sh.possess(me.squad, me, false);
  sh.drive(walker.squad);
  assert.equal(sh.rideQ, walker.squad);

  const { shB, squads, wB, spawned } = await roundTrip(sh, w, { campaign });
  assert.equal(wB.spawned, spawned, 'no crewman is sent again to a vehicle that had one');
  const C = shB.conquest;
  assert(C.ready, 'the conquest record is back');
  assert.equal(C.pools.get(11).lives, 140, 'each company keeps the lives it had left');
  assert.equal(C.pools.get(22).lives, 37);
  assert.deepEqual(shB.tickets, want, 'and the tickets are their sum again');
  assert.equal(C.byUnit.get(squads[2].members[0]), 11, 'a soldier still belongs to his company');
  assert.equal(C.byUnit.get(squads[3].members[0]), 22);
  assert(C.crewed.has(squads[4]), 'a vehicle that was sent its crewman is not sent another');
  const meB = squads[0].members[0],
    walkerB = squads[1];
  assert.equal(shB.body, meB);
  assert.equal(shB.role, 'heavy', 'as the class he chose');
  assert.equal(shB.nades, 0, 'a heavy has no grenades');
  assert.equal(shB.rideQ, walkerB, 'the player is back at the controls of his walker');
  assert.equal(walkerB.crew.in, meB);
  assert.equal(meB.inside, walkerB.members[0]);
  assert.equal(walkerB.direct?.lead, walkerB.members[0]);
}

// Dead and waiting to deploy: the deploy screen, with the respawn wait he had left; in a landed dropship's bay: his soldier.
{
  const w = makeWorld(),
    sh = makeShooter(w);
  w.time = 50;
  spawn(w, 'Squad_Stormtrooper', 0, 100, 100);
  sh.state = 'dead';
  sh.readyAt = 54;
  const { shB } = await roundTrip(sh, w);
  assert.equal(shB.state, 'deploy', 'a dead player picks his next deploy');
  assert.equal(shB.body, null);
  assert.equal(shB.readyAt, 54, 'once his respawn wait is over');
  assert.equal(shB.introAt, 1, 'without the opening fly-over');

  sh.state = 'command';
  const cmd = await roundTrip(sh, w);
  assert.equal(cmd.shB.state, 'deploy', 'without the commander mode on, the deploy screen');
  const shC = makeShooter(makeWorld());
  shC.ov = { on: true };
  restoreShooter(shC, cmd.saved, () => null, []);
  assert.equal(shC.state, 'dead', "with it on, the commander's view opens again, as after its own Deploy menu");
  assert(shC.deadAt < -1e6);
  sh.state = 'dead';

  const rider = spawn(w, 'Squad_Stormtrooper', 0, 300, 300);
  rider.inside = { craft: true };
  sh.waves.room = { F: { inside: new Map([[{ who: 'me' }, rider]]) } };
  // what the soldier before him had left is not his
  sh.nades = 0;
  sh.gun.heat = 0.9;
  const back = await roundTrip(sh, w);
  assert.equal(back.shB.state, 'alive', 'a player still in the bay of a landed dropship lands with the load');
  assert.equal(back.shB.body, back.squads[1].members[0]);
  assert.equal(back.shB.body.inside, undefined);
  assert(back.shB.nades > 0, 'with a full set of grenades');
  assert.equal(back.shB.gun.heat, 0, 'and a cold gun');
}

// A rocket trooper saved while reloading goes on reloading; a launcher saved empty with no reload going (an older
// save) starts one.
{
  const w = makeWorld(),
    sh = makeShooter(w);
  w.time = 200;
  const me = spawn(w, 'Plex_Soldier', 0, 300, 300);
  sh.possess(me.squad, me, false);
  assert.equal(sh.gun.kind, 'ammo', 'a launcher');
  sh.gun.ammo = 0;
  sh.reload();
  w.time += 1;
  const { shB, wB, saved } = await roundTrip(sh, w);
  const g = shB.gun;
  assert.equal(g.ammo, 0);
  assert(Math.abs(g.reloadAt - wB.time - 2) < 0.11, 'his reload goes on with the time it had left');
  assert.equal(shB.canFire(), false);
  wB.time = g.reloadAt;
  shB.coolGun(0.1);
  assert.equal(g.ammo, g.max, 'and fills the launcher');

  delete saved.player.weapon.reload;
  const shC = makeShooter(wB),
    soldier = spawn(wB, 'Plex_Soldier', 0, 400, 400);
  restoreShooter(shC, saved, r => (r === saved.player.body ? soldier : null), []);
  assert(shC.gun.reloadAt > wB.time, 'an empty launcher without a reload starts one');
}

// A soldier firing from a bunker that is not on a build site (the land save puts back only those) is back inside it.
{
  const w = makeWorld(),
    sh = makeShooter(w);
  w.time = 220;
  const me = spawn(w, 'Squad_Stormtrooper', 0, 300, 300),
    bunker = { type: T('Garrison_Bunker_Empire'), structure: true, side: 0, x: 310, y: 300, z: 0, heading: 0.7, dead: false };
  hostOf(bunker);
  w.units.push(bunker);
  sh.possess(me.squad, me, false);
  assert(putInside(w, me.squad, bunker), 'he goes into the bunker');
  sh.post = bunker;
  // the map makes its bunker again, empty
  const bunkerB = { ...bunker };
  hostOf(bunkerB);
  const { shB, saved } = await roundTrip(sh, w, {}, wB => wB.units.push(bunkerB));
  assert.match(saved.player.post, /^at:Garrison_Bunker_Empire:/);
  assert.equal(shB.post, bunkerB, 'he is back in the bunker');
  assert.equal(shB.body.inside, bunkerB);
  assert.equal(shB.body.gunner, false);
  assert(bunkerB.holds.includes(shB.body.squad));
}

// A reserve hero the player called in to play, still landing: the load brings him down and hands him to the player.
{
  const w = makeWorld(),
    sh = makeShooter(w);
  w.time = 400;
  spawn(w, 'Squad_Stormtrooper', 0, 100, 100);
  const vader = T('Darth_Vader');
  sh.heroLanding = { unit: vader, until: w.time + 70 };
  w.transports.push({ stage: 'land', typeName: 'Darth_Vader', side: 0, x: 500, y: 500 });
  const { shB, wB, saved } = await roundTrip(sh, w);
  assert.deepEqual(saved.player.hero, { unit: 'Darth_Vader', left: 70 });
  assert.equal(shB.state, 'deploy');
  assert.equal(shB.heroLanding?.unit, vader, 'the deploy screen waits for the hero');
  assert.equal(shB.heroLanding.until, wB.time + 70);
  shB.takeLandedHero();
  assert.equal(shB.body?.type, vader, "who is the player's as soon as he is down");
  assert.equal(shB.role, 'hero');
  assert.equal(shB.heroLanding, null);
}

// The Battlefront part goes back on in LandGame.start once the land save (or a galactic battle's) has made its
// squads, and before the battle scripts and the HUD come up.
{
  const src = readFileSync(new URL('../public/js/game/landgame.js', import.meta.url), 'utf8'),
    hook = src.indexOf('restoreShooter(this.shooter, save.shooter, this.savedThing(this.loadedLand), this.loadedLand.squads)');
  assert(hook > 0, 'the restore hook');
  assert(
    src.indexOf('this.restoreLandCampaign(setup.restore.campaign, (this.loadedLand = await this.landRestore(save)))') < hook,
    'after a galactic battle is loaded'
  );
  assert(src.indexOf('} else if (save) this.loadedLand = await this.landRestore(save);') < hook, 'after a skirmish is loaded');
  assert(src.indexOf('this.savedScripts =') > hook, 'before the battle scripts');
  assert(src.indexOf('world.onReady =') > hook);
}

// The squad the player leads and his order to it, and spawn protection still running, come back after a load.
{
  const w = makeWorld(),
    sh = makeShooter(w);
  w.time = 40;
  w.points = [{ x: 900, y: 900, side: -1, taker: -1, progress: 0 }];
  const lead = spawn(w, 'Squad_Stormtrooper', 0, 200, 200),
    mate = spawn(w, 'Squad_Stormtrooper', 0, 210, 200),
    fresh = spawn(w, 'Squad_Stormtrooper', 0, 50, 50);
  for (const q of w.squads) sh.made(q);
  sh.orders = new SquadOrders(sh);
  const TA = { side: 0, lead, mates: [lead, mate], n: 3, cmd: 'me', pin: { kind: 'hold', p: null, spot: { x: 250.04, y: 260 }, fails: 0 } };
  sh.teams = [TA];
  sh.orders.own.set('me', TA);
  fresh.spawnSafe = { until: w.time + 2, was: 0 };
  fresh.invulnUntil = w.time + 2;
  const { shB, wB, saved } = await roundTrip(sh, w, {}, wB => (wB.points = [{ x: 900, y: 900, side: -1, taker: -1, progress: 0 }]));
  assert.deepEqual(saved.squad.pin, { kind: 'hold', p: -1, spot: [250, 260] }, 'the order is saved');
  assert.equal(saved.safe.length, 1, 'one soldier still protected');
  const leadB = wB.units.find(u => u.x === 200 && u.y === 200),
    mateB = wB.units.find(u => u.x === 210),
    freshB = wB.units.find(u => u.x === 50);
  assert(freshB.spawnSafe && Math.abs(freshB.spawnSafe.until - wB.time - 2) < 0.05, 'spawn protection comes back as spawn protection');
  shB.orders = new SquadOrders(shB);
  // the load's own restore ran before orders existed in this harness: run it again now that they do
  restoreShooter(shB, saved, r => (wB.units.find(u => u === leadB) && r === saved.squad.lead ? leadB : null), []);
  assert(shB.orders.restored && shB.orders.restored.lead === leadB, 'the led squad waits for organize() to make the teams');
  const TB = { side: 0, lead: leadB, mates: [leadB, mateB], n: 7, cmd: null, pin: null };
  shB.teams = [TB];
  const applied = [];
  shB.orders.apply = T => applied.push(T);
  shB.orders.sync = () => {};
  shB.orders.reclaim();
  assert.equal(shB.orders.own.get('me'), TB, 'he leads the same soldiers again');
  assert.equal(TB.cmd, 'me');
  assert.deepEqual([TB.pin.kind, TB.pin.spot], ['hold', { x: 250, y: 260 }], 'with the same order');
  assert.deepEqual(applied, [TB], 'the order is given again');
  assert.equal(shB.orders.restored, null, 'once');
}

// A Combined battle's ground half (combined.js): its orbit record lives only in the setup, so the save keeps it and the
// load reads it back; a plain skirmish's save has none, as before.
{
  const { orbitFromSpace, orbitOf } = await import('../public/js/game/orbitstate.js');
  const { OrbitFront } = await import('../public/js/game/orbitfront.js');
  const rec = json(orbitFromSpace([{ type: T('Calamari_Cruiser'), player: { team: { id: 1 } } }], [], ['Empire', 'Rebel']));
  const w = makeWorld(),
    sh = makeShooter(w, { mode: 'land', shooter: true, orbit: rec }),
    snap = json(gameOf(w, sh).landSnapshot('', { version: 1, build: 'test' }));
  assert.deepEqual(snap.setup.orbit, rec, 'the record goes with the save');
  // the load the way main.js launches it
  const setup = { ...snap.setup, mode: 'land', players: snap.setup.players.map(p => ({ ...p })), restore: snap };
  assert.deepEqual(orbitOf(setup), rec);
  const F = new OrbitFront({ game: { setup, teams: [0, 1], factions: ['EMPIRE', 'REBEL'] }, cfg: {} });
  assert.deepEqual([F.role(0), F.role(1)], ['lost', 'hold'], 'the orbit rules come back with it');
  const plain = json(gameOf(makeWorld(), makeShooter(makeWorld())).landSnapshot('', { version: 1, build: 'test' }));
  assert(!('orbit' in plain.setup), 'a plain skirmish saves no record');
}

// Which battles load as Battlefront ones, and which can be saved.
{
  const save = shooter => ({ mode: 'land', battle: { kind: 'land', ...(shooter ? { shooter: {} } : {}) } });
  globalThis.shooterMode = false;
  assert.equal(shooterWanted({ mode: 'land', restore: save(true) }), true, 'a saved Battlefront battle loads as one, with the option off');
  globalThis.shooterMode = true;
  assert.equal(shooterWanted({ mode: 'land', restore: save(false) }), false, 'a saved RTS battle stays one, with the option on');
  assert.equal(shooterWanted({ mode: 'land', campaign: {}, restore: save(true) }), true, 'a galactic battle too');
  assert.equal(shooterWanted({ mode: 'land', campaign: { linked: true }, restore: save(true) }), false);
  assert.equal(shooterWanted({ mode: 'land' }), true);
  globalThis.shooterMode = false;
  assert.equal(shooterWanted({ mode: 'land' }), false, 'a new battle follows the option as before');
  const bf = { setup: { mode: 'land' }, shooter: {} };
  assert.equal(shooterNoSave(bf), '');
  assert.equal(saveable(bf), true, 'a single player Battlefront battle saves, by hand and in the background');
  assert(shooterNoSave({ setup: { mode: 'land' }, shooter: {}, shooterNet: {} }), 'a multiplayer one does not');
}

console.log(
  'PASS: shooter save - through landSnapshot / landRestore: tickets, history, scores, the table, the played soldier on foot / driving / dead / in a dropship bay / in a bunker, his reload, a landing hero, crews, conquest lives, the led squad and its order, spawn protection, sky fleet, waves sent (orbit rules), field cap, dropships in the air, the orbit record of a Combined battle, load and save gating'
);
process.exit(0);
