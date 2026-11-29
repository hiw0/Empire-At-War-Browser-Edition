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
const { LandInstances, viewTest } = await import('../public/js/game/landinstances.js');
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
  assert.deepEqual(
    S.rec().map(r => r[1]),
    ['Star_Destroyer', 'Calamari_Cruiser'],
    "the 'sky' event names each ship's type even before its model is in"
  );
  assert(
    !a.ready && S.descentFor({ side: 0, o: { x: 500, y: 1500 }, face: 0 }) >= SKY.min,
    'the first wave flies even while the ship loads'
  );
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
  assert(holder.parent === S.air && S.air.parent === scene, 'flying from a group of its own, not as a unit');
  // the unit batches cull a unit by its landing pad: looking up at the ship, the pad is out of view, the craft is not
  const B = new LandInstances(scene, { compileAsync: async () => {} }, cam),
    unit = { holder, inst: L.inst, x: base.x, y: base.y, z: base.z };
  let culled = false,
    checked = 0,
    lastMesh = null;
  L.inst.root.traverse(o => {
    if (o.isMesh) lastMesh = o;
  });
  // a mesh the batches took while the craft rested on its pad is given back when it lifts off
  lastMesh._taken = true;
  lastMesh.layers.set(1);
  scene.remove(holder);
  scene.add(holder);
  S.lift(craft);
  assert(!lastMesh._taken && lastMesh.layers.isEnabled(0), 'meshes the batches had taken are drawn again');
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
      // the player stands past the pad towards the ship and looks up at the craft: the pad is behind him
      const flat = Math.hypot(p.x - base.x, p.y - base.y) || 1;
      cam.position.set(base.x + ((p.x - base.x) / flat) * 500, base.y + ((p.y - base.y) / flat) * 500, base.z + 20);
      cam.up.set(0, 0, 1);
      cam.lookAt(p);
      cam.updateMatrixWorld();
      cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
      const see = viewTest(cam);
      if (p.z > base.z + 600 && !see(unit, 40)) {
        B.collect([unit], { x: base.x, y: base.y, r: 1e6, see }, [], cam.position);
        culled ||= !holder.visible || !L.inst.root.visible || !lastMesh.layers.isEnabled(0);
        B.restore();
        checked++;
      }
      if (last) jump = Math.max(jump, p.distanceTo(last));
      last = p;
    }
  }
  assert(seen, 'visible on the way down');
  assert(checked > 10 && !culled, 'not culled by its landing pad being out of view: ' + checked);
  {
    // what it was before: a unit holder in the scene with its pad out of view is hidden by the batches
    const plain = new THREE.Group(),
      see = viewTest(cam);
    plain.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
    scene.add(plain);
    B.collect([{ ...unit, holder: plain }], { x: base.x, y: base.y, r: 1e6, see }, [], cam.position);
    assert(!plain.visible, 'a unit holder at the same pad is culled');
    B.restore();
    scene.remove(plain);
  }
  assert(last.distanceTo(landAt) < 40, 'arriving where the LAND animation starts: ' + last.distanceTo(landAt));
  assert(jump < 80, 'a smooth flight, no jumps: ' + jump);
  S.drive(step);
  assert(
    holder.position.equals(base) && holder.scale.x === L.scale && L.inst.root.visible && craft.sky.done,
    'then it rests where LAND starts from'
  );
  assert(holder.parent === scene, 'a unit in the scene again');
  cam.position.set(1500, 1500, 60);
  cam.lookAt(1500, 1600, 60);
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

  // a cinematic camera draws the frame without Shooter.frame: the ships are placed about that camera instead
  {
    const cine = new THREE.PerspectiveCamera(50, 1, 5, 40000);
    cine.position.set(800, 400, 900);
    S.driven = false;
    S.after(step, cine);
    const dir = new THREE.Vector3(a.px, a.py, a.pz).sub(cine.position),
      drawn = a.holder.position.clone().sub(cine.position);
    assert(dir.clone().normalize().dot(drawn.clone().normalize()) > 0.99999, 'drawn on the cinematic camera line of sight');
    assert(Math.abs(a.holder.scale.x / a.scale - drawn.length() / dir.length()) < 1e-6, 'and scaled about that eye');
  }

  // the host: once TAKEOFF ends and land.js takes the craft out, drive sees it and flies it back up into its ship
  {
    sh.waves.flights.clear();
    const t = {
      ...craft,
      craft: { gone: false, dead: false, health: 100 },
      stage: 'leave',
      anim: new AnimState(L.inst, L.off, {}),
      off: L.off
    };
    t.sky = craft.sky;
    S.track.add(t);
    t.anim.step(1e4);
    scene.remove(holder);
    t.craft.gone = true;
    t.craft.dead = true;
    S.drive(step);
    assert(S.homing.length === 1 && holder.parent === S.air, 'it flies home');
    for (let i = 0; i < 30 * 9 && holder.parent; i++) S.drive(step);
    assert(!holder.parent && !S.homing.length, 'and is gone once inside its ship');
    // a craft that never came down from the ship does not go up into it
    assert(!S.goHome({ ...t, sky: false }), 'no flight down, no flight home');
  }

  // no LAND animation: nothing to fly, the descent is given back so troops land when they did before
  {
    const t = { holder: new THREE.Group(), inst: L.inst, anim: null, heading, side: 0, stage: 'land', hold: d0 + 2 },
      F = { t, descent: d0, side: 0 };
    sh.waves.flights.set(2, F);
    S.drive(step);
    assert(t.sky === false && Math.abs(t.hold - 2) < 1e-9 && F.descent === 0, 'hold back to the plain wait: ' + t.hold);
    sh.waves.flights.clear();
  }
  const hostRec = S.rec();
  S.dispose();
  assert(!a.holder.parent && !S.air.parent, 'dispose removes the ships');

  // A client: its own 'Shuttle deploys' setting is off (it only matters on a host), and its prepare in the
  // constructor ran before it knew it was a client. The host's 'sky' event still gives it the host's ships, and a
  // real 'shut' event is flown the same way: hidden in the ship, down to the LAND start, LAND, and back up.
  {
    const n = 151,
      terrain = { size: n, heights: new Float32Array(n * n).fill(25) },
      sc = new THREE.Scene(),
      cw = {
        time: 1,
        n,
        points: [],
        terrain,
        scene: sc,
        ally: (x, y) => x === y,
        teamColorFor: () => null,
        landingCraft: name => LandWorld.prototype.landingCraft.call({}, name)
      };
    const csh = {
      world: cw,
      cfg: { shuttle: false },
      benchN: 0,
      game: { factions: ['EMPIRE', 'REBEL'], map: {}, setup: {}, paused: false, speed: 1 },
      home: () => null,
      hq: () => null,
      points: () => []
    };
    csh.waves = new ShuttleWaves(csh);
    csh.sky = new SkyFleet(csh);
    csh.sky.prepare();
    assert(!csh.sky.types.length, 'before it is known to be a client, nothing is prepared');
    csh.netClient = true;
    csh.sky.netFleet(hostRec);
    assert.deepEqual(
      csh.sky.ships.map(x => x.list[0].name),
      ['Star_Destroyer', 'Calamari_Cruiser'],
      "the client shows the host's ship types"
    );
    const C = csh.sky.ships[0];
    assert.equal(C.x, hostRec[0][2], "at the host's spot");
    const D2 = 6;
    await csh.waves.visual(['shut', 7, 0, 'Imperial_Armor_Group', 1500, 1200, heading, D2 + 2, 12, D2]);
    const V = csh.waves.visuals.get(7);
    assert(V && V.ready && V.descent === D2, 'the visual carries its descent');
    const vbase = V.holder.position.clone();
    // the ship may still be loading: the craft waits for it instead of giving up its flight
    csh.sky.drive(step);
    if (!C.ready) assert.equal(V.sky, undefined, 'still waiting for its ship, not given up');
    for (let i = 0; i < 200 && !C.ready; i++) await new Promise(r => setTimeout(r, 20));
    assert(C.ready, 'the client ship loads');
    const ccam = new THREE.PerspectiveCamera(70, 1, 5, 40000);
    ccam.position.set(1500, 1500, 80);
    const vmid = () => {
      V.holder.updateMatrixWorld(true);
      const o = new THREE.Vector3();
      for (const bn of V.inst.bones) o.add(new THREE.Vector3().setFromMatrixPosition(bn.matrixWorld));
      return o.multiplyScalar(1 / V.inst.bones.length);
    };
    let hidden = false,
      down = false,
      prev = null,
      vjump = 0,
      landedAt = null;
    let homed = false;
    for (let i = 0; i < 30 * 60 && !(V.gone && !csh.sky.homing.length); i++) {
      cw.time += step;
      csh.waves.stepVisuals(step);
      csh.sky.plan();
      csh.sky.settle();
      csh.sky.drive(step);
      if (V.stage === 'land' && V.hold > D2) hidden ||= V.inst.root.visible === false && V.sky;
      if (V.stage === 'land' && V.hold > 0 && V.hold < D2) {
        down ||= V.inst.root.visible && V.holder.parent === csh.sky.air;
        const p = vmid();
        if (prev) vjump = Math.max(vjump, p.distanceTo(prev));
        prev = p;
      }
      if (V.stage !== 'land' && !landedAt) landedAt = V.holder.position.clone();
      homed ||= V.gone && csh.sky.homing.length === 1 && V.holder.parent === csh.sky.air;
      csh.sky.after(step, ccam);
    }
    assert(hidden, 'the client craft waits hidden inside its ship');
    assert(down && vjump < 80, 'then flies down smoothly: ' + vjump);
    assert(landedAt && landedAt.equals(vbase), 'and lands at its pad, from where its LAND animation plays');
    assert(homed && V.gone && !V.holder.parent && !csh.sky.homing.length, 'after TAKEOFF it flew back up and is gone');
    // a client with the sky turned off when the host's layout came still gets it once turned on
    const late = { ...csh, cfg: { shuttle: true, sky: false } };
    late.sky = new SkyFleet(late);
    late.sky.netFleet(hostRec);
    assert(!late.sky.ships.length, 'off: no ships');
    late.cfg.sky = true;
    late.sky.plan();
    assert.equal(late.sky.ships.length, 2, 'turned on: the host layout');
    late.sky.dispose();
    csh.sky.dispose();
  }
}
console.log(
  'PASS: skyfleet - ship choice per faction and from orbit, hangar bones, descent path to the LAND start, hold accounting, flight, batch culling, camera scaling, cinematic camera, climb home, no-LAND fallback, client net path'
);
process.exit(0);
