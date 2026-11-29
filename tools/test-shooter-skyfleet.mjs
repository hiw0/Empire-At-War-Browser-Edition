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
const { loadModel } = await import('../public/js/model.js');
const { AnimState } = await import('../public/js/ala.js');
const { LandWorld } = await import('../public/js/game/land.js');
const { ShuttleWaves } = await import('../public/js/game/shuttle.js');
const { SkyFleet, SKY, shipChoices, orbitShips, hangarOf, descentPath, climbPath, landStart, descentTime } = await import(
  '../public/js/game/skyfleet.js'
);

// Ship choice from the game's own data: the faction's usual capital ship, from what its skirmish stations build.
const want = { EMPIRE: 'Star_Destroyer', REBEL: 'Calamari_Cruiser', UNDERWORLD: 'Krayt_Class_Destroyer' },
  models = {};
for (const [f, name] of Object.entries(want)) {
  const list = shipChoices(f);
  assert(list.length, `${f} has ships`);
  assert.equal(list[0].name, name, `${f} shows its usual capital ship`);
  assert(list[0].categories().has('CAPITAL'));
  const tiers = list.map(t => ['CAPITAL', 'FRIGATE', 'CORVETTE'].findIndex(k => t.categories().has(k)));
  assert(
    tiers.every((k, i) => k >= 0 && (i === 0 || k >= tiers[i - 1])),
    `${f}: capital ships, then frigates, then corvettes`
  );
  assert(tiers.includes(1), `${f} falls back to a frigate`);
  assert(
    !list.slice(0, 3).some(t => t.bool('Is_Named_Hero') || [...t.categories()].some(c => c.includes('HERO'))),
    `${f}: no named hero unless it is in orbit`
  );
  const inst = await loadModel(list[0].str('Space_Model_Name'));
  assert(inst && inst.bones.length, `${f}: the ship model loads`);
  models[f] = inst;
}
assert.deepEqual(shipChoices('NOBODY'), [], 'an unknown faction has no ship');

// A galactic battle: a capital ship in orbit above the planet wins over the station's; a frigate in orbit does not.
const setup = {
  campaign: {
    planet: 3,
    galaxy: {
      fleets: [
        { owner: 'Empire', planet: 3, leg: null, units: [['Victory_Destroyer'], ['Accuser_Star_Destroyer'], ['TIE_Bomber_Squadron']] },
        { owner: 'Empire', planet: 3, leg: { a: 3, b: 4 }, units: [['Admonitor_Star_Destroyer']] },
        { owner: 'Rebel', planet: 3, leg: null, units: [['Nebulon_B_Frigate']] },
        { owner: 'Empire', planet: 4, leg: null, units: [['Star_Destroyer']] }
      ]
    }
  }
};
assert.deepEqual(
  orbitShips(setup, 'EMPIRE'),
  ['Victory_Destroyer', 'Accuser_Star_Destroyer', 'TIE_Bomber_Squadron'],
  'only fleets resting above the planet count'
);
assert.equal(shipChoices('EMPIRE', orbitShips(setup, 'EMPIRE'))[0].name, 'Accuser_Star_Destroyer', 'the capital ship in orbit is shown');
assert.equal(
  shipChoices('REBEL', orbitShips(setup, 'REBEL'))[0].name,
  'Calamari_Cruiser',
  'a frigate in orbit does not beat a capital ship'
);
assert.deepEqual(orbitShips({}, 'EMPIRE'), [], 'no galaxy, no orbit');

// The hangar: the Star Destroyer's fighter bay bone, the Mon Calamari cruiser (none) the middle of its underside.
{
  const sd = models.EMPIRE,
    h = hangarOf(db.type('Star_Destroyer'), sd),
    bone = new THREE.Vector3().setFromMatrixPosition(sd.bone('spawn_00').matrixWorld);
  assert(h.distanceTo(bone) < 0.01, 'Star Destroyer dropships leave from its hangar bone');
  const mc = models.REBEL,
    u = hangarOf(db.type('Calamari_Cruiser'), mc);
  assert(Math.abs(u.z - mc.box.min.z) < 0.01, 'without a hangar bone they leave from the underside');
}

// Path math against a real landing craft: from the hangar to the LAND animation's first frame, smooth, and arriving
// as fast and in the same direction as the animation starts.
const L = await LandWorld.prototype.landingCraft.call({}, 'Imperial_Armor_Group');
assert(L && L.land, 'the Imperial landing craft and its LAND animation load');
const heading = 0.7,
  base = new THREE.Vector3(1500, 1200, 40),
  holder = new THREE.Group();
holder.add(L.inst.root);
holder.position.copy(base);
holder.rotation.z = heading + Math.PI / 2;
holder.scale.setScalar(L.scale);
const LS = landStart(holder, L.inst, L.land);
assert(LS.at.z > 1000, 'the LAND animation starts high above the pad: ' + LS.at.z);
assert(LS.at.x * Math.cos(heading) + LS.at.y * Math.sin(heading) < -300, 'and behind it, coming in nose first');
assert(LS.vel.z < 0 && LS.vel.length() > 100, 'moving down at speed');
const hangar = new THREE.Vector3(-400, 900, 2900),
  landAt = base.clone().add(LS.at),
  D = descentTime(hangar, landAt),
  P = descentPath(hangar, landAt, LS.vel, D);
assert(D >= SKY.min && D <= SKY.max, 'descent time ' + D);
assert(P.at(0).distanceTo(hangar) < 1e-6, 'the path starts at the hangar');
assert(P.at(1).distanceTo(landAt) < 1e-6, 'and ends where the LAND animation starts');
assert(P.vel(0).z < 0, 'it drops out of the ship');
const end = P.vel(1);
assert(end.clone().normalize().dot(LS.vel.clone().normalize()) > 0.999, 'it arrives along the LAND animation direction');
assert(Math.abs(end.length() / LS.vel.length() - 1) < 0.05, 'at the LAND animation speed: ' + end.length() + ' vs ' + LS.vel.length());
{
  let prev = P.at(0),
    pv = P.vel(0),
    most = 0,
    turn = 0;
  const n = 400,
    len = [];
  for (let i = 1; i <= n; i++) {
    const p = P.at(i / n),
      v = P.vel(i / n);
    len.push(p.distanceTo(prev));
    turn = Math.max(turn, v.angleTo(pv));
    prev = p;
    pv = v;
  }
  most = Math.max(...len);
  const mean = len.reduce((a, b) => a + b) / n;
  assert(most < mean * 3, 'no jumps along the path');
  assert(turn < 0.05, 'no kinks along the path: ' + turn);
}
{
  const up = climbPath(landAt, new THREE.Vector3(0, -300, 400), hangar, D);
  assert(
    up.at(0).distanceTo(landAt) < 1e-6 && up.at(1).distanceTo(hangar) < 1e-6 && up.vel(1).z > 0,
    'the climb back enters the hangar from below'
  );
}

// Hold accounting: the descent is part of the shuttle's hold, and the 'shut' event carries both for clients.
{
  const calls = [],
    events = [];
  const world = {
    time: 0,
    n: 100,
    points: [],
    transports: [],
    ally: (a, b) => a === b,
    nearestOpen: (x, y) => ({ x, y }),
    reinforce: (side, name, x, y, face, landed, opts) => {
      calls.push({ hold: opts.hold });
      return Promise.resolve(null);
    }
  };
  const T = { name: 'Stormtrooper_Squad', str: k => (k === 'Company_Transport_Unit' ? 'Craft' : ''), num: (_, d) => d };
  const sh = {
    world,
    cfg: {},
    benchN: 0,
    game: { shooterNet: { peers: new Set([1]), events }, factions: ['EMPIRE', 'REBEL'] },
    points: () => [{ x: 100, y: 100, reinforce: true, side: 0 }],
    home: () => null,
    hq: () => null,
    panel: { style: {} },
    lock: () => {},
    classes: () => [],
    isDummy: () => false,
    realOf: () => null,
    realTypes: () => null,
    sky: { descentFor: () => 5 }
  };
  const W = new ShuttleWaves(sh);
  W.add({ side: 0, who: 'me', unit: T, company: T, cls: {}, point: { x: 100, y: 100 } });
  assert.equal(calls[0].hold, 3 + 5, 'the craft holds for the wave launch plus its descent');
  const shut = events.find(e => e[0] === 'shut');
  assert.equal(shut[7], 8, 'clients get the whole hold');
  assert.equal(shut[9], 5, 'and the descent time');
  const F = W.flights.get(1);
  F.t = { stage: 'land', hold: 7, sky: {} };
  assert.equal(W.netLaunch({ F }), 2, 'the troop bay counts down to the launch from the ship, not to the landing');
  F.t.hold = 4;
  assert.equal(W.netLaunch({ F }), 0, 'then it is the descent');
  delete F.t.sky;
  F.t.hold = 7;
  assert.equal(W.netLaunch({ F }), 7, 'with no ship the old countdown stands');
  assert.equal(W.netLaunch({ V: { stage: 'land', hold: 7, descent: 5, sky: {} } }), 2, 'a client rider counts down the same way');
  sh.sky = null;
  calls.length = 0;
  W.add({ side: 1, who: 'bot', unit: T, company: T, done: () => {} });
  world.time = 3;
  W.step();
  assert.equal(calls[0].hold, 0, 'no capital ship: the hold is what it was');
}

// The fleet itself: one ship per side past its home, high up; flying a real craft through its hold.
{
  const scene = new THREE.Scene();
  const world = { time: 1, n: 150, points: [], terrain: null, scene, ally: (a, b) => a === b, teamColorFor: () => null };
  const sh = {
    world,
    cfg: {},
    benchN: 0,
    game: { factions: ['EMPIRE', 'REBEL'], map: { playMin: [0, 0], playMax: [3000, 3000] }, setup: {}, paused: false, speed: 1 },
    waves: { on: () => true, zones: () => [], flights: new Map(), visuals: new Map(), room: null },
    home: s => ({ x: s ? 2700 : 300, y: 1500 }),
    hq: () => null
  };
  const S = new SkyFleet(sh);
  sh.cfg.sky = false;
  S.plan();
  assert.equal(S.ships.length, 0, 'the setting turns the fleet off');
  sh.cfg.sky = true;
  S.plan();
  assert.equal(S.ships.length, 2, 'one ship for each side');
  const [a, b] = S.ships;
  assert(a.x < 300 - 1000 && b.x > 2700 + 1000, 'each past its own home, outwards from the map centre');
  assert(a.z >= SKY.alt && b.z >= SKY.alt, 'high over the battlefield');
  await new Promise(r => setTimeout(r, 0));
  for (let i = 0; i < 100 && !(a.ready && b.ready); i++) await new Promise(r => setTimeout(r, 20));
  assert(a.ready && b.ready && a.type.name === 'Star_Destroyer' && b.type.name === 'Calamari_Cruiser', 'their models load');
  assert(a.holder.parent === scene && !a.holder.userData.casts, 'in the scene, casting no shadow on the battlefield');
  const len = Math.max(a.inst.box.max.x - a.inst.box.min.x, a.inst.box.max.y - a.inst.box.min.y) * a.scale;
  assert(Math.abs(len - SKY.len[0]) < 1, 'a believable size: ' + len);
  const F = { side: 0, o: { x: 500, y: 1500 }, face: 0 };
  const d0 = S.descentFor(F);
  assert(d0 >= SKY.min && d0 <= SKY.max, 'descent time for a flight ' + d0);
  assert.equal(S.descentFor({ ...F, side: 5 }), 0, 'a side without a ship has none');

  // drive a landing craft through its hold, the way the host drives a transport
  const craft = { holder, inst: L.inst, anim: new AnimState(L.inst, L.land, {}), heading, side: 0, stage: 'land', hold: d0 + 2 };
  holder.position.copy(base);
  craft.anim.pose();
  sh.waves.flights.set(1, { t: craft, descent: d0, side: 0 });
  const cam = new THREE.PerspectiveCamera(70, 1, 5, 40000);
  cam.position.set(1500, 1500, 60);
  const at = new THREE.Vector3(),
    mid = () => {
      holder.updateMatrixWorld(true);
      at.set(0, 0, 0);
      for (const bn of L.inst.bones) at.add(new THREE.Vector3().setFromMatrixPosition(bn.matrixWorld));
      return at.multiplyScalar(1 / L.inst.bones.length).clone();
    };
  const step = 1 / 30;
  S.drive(step);
  assert.equal(L.inst.root.visible, false, 'hidden while inside the ship');
  a.k = 1;
  const hang = S.hangarAt(a);
  assert(mid().distanceTo(hang) < 1, 'waiting at the hangar');
  assert(craft.sky.base.equals(base), 'its landing place is kept');
  let last = null,
    jump = 0,
    seen = false;
  while (craft.hold > 0) {
    craft.hold = Math.max(0, craft.hold - step);
    world.time += step;
    S.drive(step);
    if (craft.hold > 0 && craft.hold <= d0) {
      seen ||= L.inst.root.visible;
      const p = mid();
      if (last) jump = Math.max(jump, p.distanceTo(last));
      last = p;
    }
  }
  assert(seen, 'visible on the way down');
  assert(last.distanceTo(landAt) < 40, 'arriving where the LAND animation starts: ' + last.distanceTo(landAt));
  assert(jump < 80, 'a smooth flight, no jumps: ' + jump);
  S.drive(step);
  assert(
    holder.position.equals(base) && holder.scale.x === L.scale && L.inst.root.visible && craft.sky.done,
    'then it rests where LAND starts from'
  );
  assert(mid().distanceTo(landAt) < 0.5, 'the LAND animation starts from exactly there');

  // the camera trick: drawn nearer, the same picture, within the fog
  const { lighting } = await import('../public/js/model.js');
  lighting.fogRange.value.set(0, 3500);
  S.view(cam);
  const dir = new THREE.Vector3(a.px, a.py, a.pz).sub(cam.position),
    drawn = a.holder.position.clone().sub(cam.position);
  assert(
    drawn.length() < 3500 * 0.5 && dir.clone().normalize().dot(drawn.clone().normalize()) > 0.99999,
    'drawn nearer along the same line of sight'
  );
  assert(Math.abs(a.holder.scale.x / a.scale - drawn.length() / dir.length()) < 1e-6, 'scaled about the eye, so it looks the same');

  // after TAKEOFF it climbs back up and is removed at the hangar
  const off = { ...craft, off: L.off, stage: 'leave', anim: new AnimState(L.inst, L.off, {}) };
  off.anim.seek(1);
  scene.remove(holder);
  assert(S.goHome(off), 'it flies home');
  assert(holder.parent === scene, 'back in the scene for its climb');
  for (let i = 0; i < 30 * 9 && holder.parent; i++) S.drive(step);
  assert(!holder.parent, 'and is gone once inside its ship');
  S.dispose();
  assert(!a.holder.parent, 'dispose removes the ships');
}
console.log(
  'PASS: skyfleet - ship choice per faction and from orbit, hangar bones, descent path to the LAND start, hold accounting, flight, camera scaling, climb home'
);
process.exit(0);
