// Battlefront save round trips (bug 6): a battle saved mid-fight loads back as a Battlefront battle, with its tickets,
// the played soldier (on foot, driving, dead, or still in a landed dropship's bay), vehicle crews, the conquest
// record and the sky fleet. The land save's own squads are stood in for here by a list made again in save order,
// named the way landgame's thingRef / savedThing name them.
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
globalThis.parent ??= globalThis;
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.location ??= { search: '' };
const THREE = await import('three');
const { db, loadGameData } = await import('../public/js/gamedata.js');
await loadGameData();
const { LandWorld } = await import('../public/js/game/land.js');
const { Shooter, shooterWanted } = await import('../public/js/game/shooter.js');
const { shooterSnapshot, restoreShooter } = await import('../public/js/game/shootersave.js');
const { shooterNoSave } = await import('../public/js/game/savegame.js');
const { saveable } = await import('../public/js/game/resume.js');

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
    spawn: async () => null
  });

// One squad of one unit, as Battlefront fields them; a vehicle squad is a company of vehicles.
const spawn = (w, name, side, x, y, company = null) => {
  const t = T(name),
    vehicle = !/infantry/i.test(t.str('MovementClass')),
    q = { type: company ? T(company) : t, side, members: [], native: false, abilities: [] },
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
    waves: { room: null, inRoom: () => false, endRoom: () => {}, on: () => false },
    sky: {
      planned: false,
      ships: [],
      on: () => true,
      prepare() {},
      add(r) {
        this.ships.push({ side: r[0], type: db.type(r[1]), list: [], x: r[2], y: r[3], z: r[4], heading: r[5] });
      }
    }
  });
  return sh;
};

// landgame's references: a live squad by its place in the save, a unit by its squad and its place in it.
const refsOf = w => {
  const live = w.squads.filter(q => !q.structure && !q.arriving && q.members.length);
  const ref = x => {
    if (!x || x.dead) return null;
    if (x.members) {
      const i = live.indexOf(x);
      return i >= 0 ? 'q' + i : null;
    }
    const i = live.indexOf(x.squad);
    return i >= 0 ? 'q' + i + '.' + x.squad.members.indexOf(x) : null;
  };
  return { live, ref };
};
const thingOf = squads => r => {
  const m = /^q(\d+)(?:\.(\d+))?$/.exec(String(r || ''));
  if (!m) return null;
  const q = squads[+m[1]];
  return m[2] === undefined ? q || null : q?.members[+m[2]] || null;
};
// A save, then a load: the land part makes every squad again in save order, then the Battlefront part goes back on.
const roundTrip = (shA, wA, setup = {}) => {
  const { live, ref } = refsOf(wA),
    land = json(
      live.map(q => ({
        type: q.members[0].type.name,
        company: q.type !== q.members[0].type ? q.type.name : null,
        side: q.side,
        x: q.members[0].x,
        y: q.members[0].y,
        hp: q.members[0].health
      }))
    ),
    saved = json(shooterSnapshot(shA, ref));
  const wB = makeWorld();
  wB.time = wA.time;
  const squads = land.map(s => {
    const u = spawn(wB, s.type, s.side, s.x, s.y, s.company);
    u.health = s.hp;
    return u.squad;
  });
  const shB = makeShooter(wB, setup);
  restoreShooter(shB, saved, thingOf(squads), squads);
  return { shB, wB, squads, saved };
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
  sh.record(foe).kills = 2;
  sh.nameFor(bot);
  sh.sky.planned = true;
  sh.sky.ships.push(
    { side: 0, type: T('Star_Destroyer'), list: [], x: -1600, y: 400, z: 2600, heading: 1.57 },
    { side: 1, type: null, list: [T('Calamari_Cruiser')], x: 3200, y: 400, z: 2600, heading: -1.57 }
  );

  const { shB, wB, squads, saved } = roundTrip(sh, w);
  assert.equal(saved.v, 1);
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
  assert.equal(shB.ledger.get('me').kills, 7, 'the player keeps his line on the end of battle table');
  assert.equal(shB.ledger.get(squads[4].members[0])?.kills, 2, 'and a bot his');
  assert.equal(shB.names.get(squads[0].members[0]), sh.names.get(bot), 'bots keep their names');
  assert.deepEqual(
    shB.sky.ships.map(S => [S.side, S.type?.name, S.x, S.z]),
    [
      [0, 'Star_Destroyer', -1600, 2600],
      [1, 'Calamari_Cruiser', 3200, 2600]
    ],
    'the capital ships hang where they were'
  );
  assert.equal(shB.sky.planned, true, 'and are not placed again');
  assert.equal(shB.savedCap, sh.fieldCap(), 'the field cap is the one the battle had');
  globalThis.shooterCap = 120;
  assert.equal(shB.fieldCap(), saved.cap, 'whatever the option says now');
  delete globalThis.shooterCap;
  assert.equal(wB.units.length, w.units.length, 'nothing extra is spawned');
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

  const { shB, squads } = roundTrip(sh, w, { campaign });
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
  const { shB } = roundTrip(sh, w);
  assert.equal(shB.state, 'deploy', 'a dead player picks his next deploy');
  assert.equal(shB.body, null);
  assert.equal(shB.readyAt, 54, 'once his respawn wait is over');
  assert.equal(shB.introAt, 1, 'without the opening fly-over');

  sh.state = 'command';
  const cmd = roundTrip(sh, w);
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
  const back = roundTrip(sh, w);
  assert.equal(back.shB.state, 'alive', 'a player still in the bay of a landed dropship lands with the load');
  assert.equal(back.shB.body, back.squads[1].members[0]);
  assert.equal(back.shB.body.inside, undefined);
  assert(back.shB.nades > 0, 'with a full set of grenades');
  assert.equal(back.shB.gun.heat, 0, 'and a cold gun');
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
  'PASS: shooter save - tickets, history, scores, the played soldier on foot / driving / dead / in a dropship bay, crews, conquest lives, sky fleet, field cap, load and save gating'
);
process.exit(0);
