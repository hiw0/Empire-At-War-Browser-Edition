// Space Battlefront, milestone 1 ("fly any ship"): who may fly, what can be flown, the pilot command on the battle
// thread, the page's mouse-aim mapping through the mirror, wingman hand-off, the takeover AI, unit scripts and autofire
// leaving the flown craft alone, an unchanged battle with the mode off, and the battle thread's own hooks.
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
const THREE = await import('../public/vendor/three/build/three.module.js');
const { db, loadGameData } = await import('../public/js/gamedata.js');
await loadGameData();
const { loadMap } = await import('../public/js/ted.js');
const { preloadModels } = await import('../public/js/model.js');
const S = await import('../public/js/game/sim.js');
const { seedSim } = await import('../public/js/game/simrandom.js');
const { SpaceRecorder } = await import('../public/js/game/spacerecord.js');
const { keeper, hookBattle, stepRecord, plain } = await import('../public/js/game/spacebattlehooks.js');
const { SpaceMirror } = await import('../public/js/game/spacemirror.js');
const { execute } = await import('../public/js/game/commands.js');
const { stateHash } = await import('../public/js/game/netgame.js');
const { SkirmishAI } = await import('../public/js/game/ai.js');
const { aiUseAbilities } = await import('../public/js/game/abilities.js');
const { loadSpaceBrain } = await import('../public/js/game/spacebrain.js');
const { Pilots, craftChoices, craftKind, pilotWanted } = await import('../public/js/game/spacepilotrules.js');
const P = await import('../public/js/game/spacepilot.js');
const { ACTIONS } = await import('../public/js/game/keybinds.js');

const TICK = 1 / 30;
const nothing = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : nothing), apply: () => undefined });
const angle = a => Math.atan2(Math.sin(a), Math.cos(a));

// 1. Who gets a pilot.
{
  const was = globalThis.shooterSpace;
  globalThis.shooterSpace = true;
  assert.equal(pilotWanted({ mode: 'space', mapFile: 'x' }), true, 'a space skirmish with the option on');
  assert.equal(pilotWanted({ mapFile: 'x', instant: { armies: [] } }), true, 'an Instant Battle');
  assert.equal(pilotWanted({ mode: 'land' }), false, 'not a land battle');
  assert.equal(pilotWanted({ mode: 'galactic' }), false, 'not the galactic map');
  assert.equal(pilotWanted({ campaign: { linked: { cinematic: 1 } } }), false, 'not a linked mission');
  // galactic conquest space battles are milestone 4: reserves and story scripts read the human flag the takeover clears
  assert.equal(pilotWanted({ campaign: {} }), false, 'not a galactic battle yet (milestone 4)');
  assert.equal(pilotWanted({ restore: { battle: {} } }), false, 'not a restored save');
  assert.equal(pilotWanted({ benchmark: 1 }), false, 'not the benchmark');
  assert.equal(pilotWanted({ attract: true }), false, 'not the menu backdrop');
  assert.equal(pilotWanted({ spectate: true }), false, 'not a spectator');
  assert.equal(pilotWanted({ net: { me: 0 } }), false, 'multiplayer only when the lobby set it');
  assert.equal(pilotWanted({ net: { me: 0 }, pilot: { tickets: 150 } }), true, 'multiplayer with setup.pilot');
  assert.equal(pilotWanted({ net: { me: 2, spectators: [2] }, pilot: {} }), false, 'a multiplayer spectator');
  assert.equal(pilotWanted({ replay: {}, pilot: {} }), true, 'a replay of a Battlefront battle');
  globalThis.shooterSpace = false;
  assert.equal(pilotWanted({ mode: 'space' }), false, 'the option off');
  assert.equal(pilotWanted({ replay: {} }), false, 'a replay follows its recording, not the option');
  globalThis.shooterSpace = was;
  assert.equal(P.pilotWanted, pilotWanted, 'the page module hands out the same test');
}

const maps = [...archive.index.keys()].filter(n => /\\MAPS\\[^\\]*\.TED$/.test(n));
const mapFile = maps.find(n => /_SPACE_PLANET_/.test(n) && /KUAT/.test(n)) || maps.find(n => /SPACE/.test(n));
assert(mapFile, 'a space map');
const map = await loadMap(mapFile.split('\\').pop());

const of = f => t =>
  t
    .str('Affiliation')
    .toUpperCase()
    .split(/[,\s]+/)
    .includes(f);
const pickType = (want, f) =>
  db.type(want) ||
  [...db.types.values()].find(
    t =>
      t.tag === 'SpaceUnit' &&
      of(f)(t) &&
      !S.isSquadronType(t) &&
      t.num('Build_Cost_Credits', 0) > 0 &&
      t.num('Max_Speed', 0) > 0 &&
      t.str('Space_Model_Name')
  );
const ship = pickType('Tartan_Patrol_Cruiser', 'EMPIRE'),
  target = pickType('Corellian_Corvette', 'REBEL'),
  squadron = [...db.types.values()].find(t => S.isSquadronType(t) && of('EMPIRE')(t) && t.num('Build_Cost_Credits', 0) > 0),
  station = db.type('Skirmish_Empire_Star_Base_1'),
  // a ship with an ability the sim's autofire loop uses (a tractor beam)
  autoShip = ['Star_Destroyer', 'Generic_Star_Destroyer'].map(n => db.type(n)).find(Boolean);
assert(ship && squadron && target && station, 'an Empire ship, squadron and station and a Rebel ship');

const names = new Set(),
  seen = new Set();
for (const t of [ship, squadron, target, station, autoShip].filter(Boolean)) S.modelsForType(t, null, names, seen);
await preloadModels([...names].filter(Boolean));

function build(events, extra = null) {
  S.resetEntityIds();
  seedSim(11);
  const w = new S.World({
    scene: new THREE.Scene(),
    fx: events ? keeper('fx', events) : nothing,
    audio: events ? keeper('audio', events) : nothing,
    map
  });
  w.modelOpts = { headless: true };
  w.artReady = () => true;
  w.onEvent = () => {};
  w.skirmish = true;
  w.fog = false;
  const players = ['Empire', 'Rebel'].map((f, i) => {
    const team = w.addTeam(new S.Team(i, f));
    return w.addPlayer(new S.Player(i, team, { human: i === 0, credits: 0, color: new THREE.Color(i ? 0xff0000 : 0x00ff00) }));
  });
  w.viewer = players[0];
  w.spawn(ship, players[0], -2000, -1500, 0);
  w.spawn(squadron, players[0], -2000, 1500, 0);
  w.spawn(target, players[1], 2500, 0, Math.PI);
  w.spawn(target, players[1], 9000, 9000, Math.PI);
  extra?.(w, players);
  w.recountPop();
  return w;
}
const step = w => {
  w.updateBegin(TICK);
  w.updateSome(Infinity);
  w.updateEnd();
};
const said = [];
const listen = (...a) => said.push(a);
const pilotCmd = (w, p, cmd) => execute(w, p, { c: 'pilot', ...cmd });
const fly = (turn, throttle, fire, x = 0, y = 0, z = 0, flags = 0) => [turn, throttle, fire, 0, 0, x, y, z, flags, -1];

// 2. What can be flown.
{
  let jumper, unarmed;
  const w = build(null, (w, [me]) => {
    w.spawn(station, me, -4000, 0, 0);
    jumper = w.spawn(ship, me, -3000, -3000, 0);
    unarmed = w.spawn(ship, me, -3000, 3000, 0);
  });
  const [me, foe] = w.players;
  w.startHyperspace(jumper);
  unarmed.hasWeapons = false;
  const pilots = (w.pilots = new Pilots(w, {}, listen));
  const list = () => craftChoices(w, me).map(c => c.e);
  const shipA = w.units.find(u => u.type === ship && u.player === me && u !== jumper && u !== unarmed),
    sq = w.squads.find(s => s.player === me);
  assert(list().includes(shipA) && list().includes(sq), 'a ship and a squadron can be flown');
  assert(!list().some(e => e.isStation), 'not a station');
  assert(!list().some(e => e.isFighter), 'a squadron is listed, not its fighters');
  assert(!list().includes(jumper), 'not a ship still in hyperspace');
  assert(!list().includes(unarmed), 'not a ship without weapons');
  assert(!craftChoices(w, me).some(c => c.e.player !== me), 'only your own side');
  assert.equal(craftKind(sq), sq.isBomber ? 'bomber' : 'fighter', 'a squadron is a fighter or bomber');
  assert.equal(craftKind(shipA), 'corvette', 'a patrol cruiser is a corvette');
  pilotCmd(w, me, { op: 'take', u: [shipA.id] });
  assert(!list().includes(shipA), 'not a craft someone already flies');
  assert.deepEqual(pilotCmd(w, me, { op: 'take', u: [jumper.id] }).why ? 1 : 0, 1, 'a take of a ship in hyperspace is refused');
  assert(pilotCmd(w, foe, { op: 'take', u: [sq.id] }).why, 'a take of another player’s craft is refused');
  pilots.release(me);
}

// 3. Taking and leaving a craft.
{
  const w = build(null);
  const [me, foe] = w.players;
  const pilots = (w.pilots = new Pilots(w, {}, listen));
  const ai = new SkirmishAI(w, me, 'medium', null);
  const shipA = w.units.find(u => u.type === ship),
    sq = w.squads.find(s => s.player === me),
    lead = sq.fighters[0];
  shipA.setOrder({ kind: 'move', x: 0, y: 0 });
  said.length = 0;
  assert.deepEqual(pilotCmd(w, me, { op: 'take', u: [shipA.id] }), {}, 'take answers with no complaint');
  assert(shipA.direct && shipA.direct.pilot === me.id, 'take sets direct control and who flies it');
  assert.equal(shipA.noAI, true, 'take hides the craft from the AI');
  assert.equal(shipA.order.kind, 'idle', 'take drops the craft’s order');
  assert(!ai.mine().includes(shipA), 'the commander AI no longer counts the flown craft');
  assert.equal(said.at(-1)[0], 'took', 'the pages hear of the take');
  assert.equal(plain(said.at(-1)[2]).$u, shipA.id, 'with the craft as a reference');
  pilotCmd(w, me, { op: 'take', u: [lead.id] });
  assert(sq.direct && sq.direct.pilot === me.id, 'a fighter’s id takes its squadron');
  assert(!lead.direct, 'the fighter itself is not directed');
  assert.equal(shipA.direct, null, 'taking another craft lets go of the first');
  assert.equal(shipA.noAI, undefined, 'and gives it back to the AI');
  step(w);
  assert(ai.mine().includes(shipA) && !ai.mine().includes(sq), 'the AI has the ship back (from its next look) and not the squadron');
  pilotCmd(w, me, { op: 'leave' });
  assert.equal(sq.direct, null, 'leave lets go');
  // a script's own noAI survives a flight
  shipA.noAI = true;
  pilotCmd(w, me, { op: 'take', u: [shipA.id] });
  pilotCmd(w, me, { op: 'leave' });
  assert.equal(shipA.noAI, true, 'leave puts back a noAI a script had set');
  assert.equal(shipA.direct, null);
  shipA.noAI = undefined;

  // 4. Steering is only taken from the pilot, and only when it makes sense.
  pilotCmd(w, me, { op: 'take', u: [shipA.id] });
  const D = shipA.direct;
  pilotCmd(w, me, { op: 'fly', u: [shipA.id], t: 0, m: fly(0.5, 1, 1) });
  assert.equal(D.turn, 0.5);
  assert.equal(D.throttle, 1);
  assert.equal(D.firing, true);
  pilotCmd(w, foe, { op: 'fly', u: [shipA.id], t: 0, m: fly(-1, 0, 0) });
  assert.equal(D.turn, 0.5, 'a fly from another player is ignored');
  pilotCmd(w, me, { op: 'fly', u: [shipA.id], t: 0, m: [NaN, 0, 0, 0, 0, 0, 0, 0, 0, -1] });
  assert.equal(D.turn, 0.5, 'a fly with NaN is ignored');
  pilotCmd(w, me, { op: 'fly', u: [shipA.id], t: 0, m: fly(7, 0, 0) });
  assert.equal(D.turn, 0.5, 'a fly with a turn out of range is ignored');
  pilotCmd(w, me, { op: 'fly', u: [shipA.id], t: 0, m: [0, 0] });
  assert.equal(D.turn, 0.5, 'a short fly is ignored');
  pilotCmd(w, me, { op: 'fly', u: [shipA.id], t: 0, m: fly(0, 0, 1, 1e9, -1e9, 1e9, 1) });
  assert(D.spot.x === w.max.x && D.spot.y === w.min.y && D.spot.z <= 2000, 'a free aim point is kept inside the battle');
  assert.equal(D.target, D.spot, 'flag 1 fires at the free aim point');
  pilotCmd(w, me, { op: 'fly', u: [sq.id], t: 0, m: fly(-1, 0, 0) });
  assert.equal(D.turn, 0, 'a fly aimed at a craft the pilot does not fly is ignored');
  assert.equal(sq.direct, null, 'and it does not take that craft');
  const foeShip = w.units.find(u => u.player === foe);
  pilotCmd(w, foe, { op: 'take', u: [foeShip.id] });
  pilotCmd(w, me, { op: 'fly', u: [foeShip.id], t: 0, m: fly(1, 1, 1) });
  assert.equal(foeShip.direct.turn, 0, 'a fly aimed at another player’s craft is ignored');
  pilotCmd(w, me, { op: 'fly', u: [shipA.id], t: w.units.find(u => u.player === me && u !== shipA).id, m: fly(0, 0, 1) });
  assert.equal(D.target, null, 'a friendly target is not taken');
  pilotCmd(w, me, { op: 'fly', u: [shipA.id], t: foeShip.id, m: fly(0, 0, 1) });
  assert.equal(D.target, foeShip, 'an enemy target is taken');
  // with the mode off the command does nothing
  const off = build(null);
  assert.deepEqual(pilotCmd(off, off.players[0], { op: 'take', u: [off.units[0].id] }), {});
  assert(!off.units[0].direct, 'no pilot rules, no take');
}

// The page and the battle thread, joined by the mirror as in a worker battle.
function joined() {
  const events = [],
    spawns = [];
  const worker = build(events);
  events.length = 0;
  hookBattle(worker, events, spawns);
  worker.pilots = new Pilots(worker, {}, (...a) => events.push(['game', 'pilotEvent', a.map(x => plain(x))]));
  const page = build(null);
  const sent = [];
  const game = new Proxy(
    {
      world: page,
      human: page.players[0],
      over: false,
      advisor: undefined,
      lock: undefined,
      reveal: false,
      message: () => {},
      command: cmd => sent.push(mirror.ours(cmd))
    },
    { get: (t, k) => (k in t ? t[k] : nothing) }
  );
  const mirror = SpaceMirror.headless(game);
  mirror.worker = { postMessage: () => {} };
  game.mirror = mirror;
  for (const e of [...page.units, ...page.squads, ...page.squads.flatMap(q => q.fighters)]) mirror.match(e.id, e);
  const rec = new SpaceRecorder(worker);
  const pilot = P.SpacePilot.headless(game);
  const me = worker.players[0];
  const run = n => {
    for (let i = 0; i < n; i++) {
      pilot.frame(TICK);
      for (const cmd of sent.splice(0)) execute(worker, me, cmd);
      step(worker);
      worker.pilots.step(TICK);
      mirror.apply(structuredClone(stepRecord(worker, rec, spawns, events).message));
    }
  };
  const twin = e => worker.units.find(u => u.id === mirror.toW.get(e)) || worker.squads.find(q => q.id === mirror.toW.get(e));
  return { worker, page, pilot, run, twin, mirror };
}

// 5. Mouse-aim through the page: the craft turns to where the camera looks and the throttle moves it.
for (const pick of [w => w.units.find(u => u.type === ship), w => w.squads.find(s => s.player === w.players[0])]) {
  const { page, pilot, run, twin } = joined();
  run(3);
  const pe = pick(page),
    we = twin(pe);
  pilot.select(pe);
  pilot.deploySelected();
  assert.equal(pilot.state, 'taking');
  run(2);
  assert.equal(pilot.state, 'flying', 'the page flies once the battle thread took the craft');
  assert.equal(pilot.craft, pe);
  assert(we.direct && we.direct.pilot === 0, 'the battle thread flies it for player 0');
  const lead = () => (we.isSquad ? we.fighters[0] : we);
  const h0 = lead().heading,
    x0 = lead().x,
    y0 = lead().y,
    want = angle(h0 + Math.PI / 2);
  pilot.cam.yaw = want;
  let t = 0;
  while (Math.abs(angle(lead().heading - want)) > 0.1 && t < 150) {
    run(1);
    t++;
  }
  const off = Math.abs(angle(lead().heading - want));
  assert(off <= 0.1, `${we.type.name} turns 90 degrees to the camera (${off.toFixed(3)} rad off after ${(t / 30).toFixed(1)} s)`);
  assert(t < 150, 'in under 5 s');
  run(60);
  assert(Math.abs(angle(lead().heading - want)) < 0.15, `${we.type.name} holds the camera's heading`);
  assert(Math.hypot(lead().x - x0, lead().y - y0) > 50, `${we.type.name} moves under throttle`);
  console.log(`  ${we.type.name}: 90 degrees in ${(t / 30).toFixed(2)} s`);
}

// Aim the camera at a point (the eye moves with the pitch, so a few rounds).
const aimAt = (C, x, y, z) => {
  for (let i = 0; i < 6; i++) {
    const R = P.camRay(C);
    C.yaw = Math.atan2(y - R.y, x - R.x);
    C.pitch = Math.atan2(R.z - z, Math.hypot(x - R.x, y - R.y));
  }
};
const life = u => u.health + (u.shield || 0) + (u.hardpoints || []).reduce((s, hp) => s + (hp.health || 0), 0);

// 6. Fire only while held, at the enemy under the reticle.
{
  const { worker, page, pilot, run, twin, mirror } = joined();
  run(3);
  const pe = page.units.find(u => u.type === ship),
    we = twin(pe);
  pilot.select(pe);
  pilot.deploySelected();
  run(2);
  const wt = worker.units.find(u => u.type === target),
    pt = page.units.find(u => mirror.toW.get(u) === wt.id);
  wt.x = pt.x = we.x + Math.cos(we.heading) * 900;
  wt.y = pt.y = we.y + Math.sin(we.heading) * 900;
  wt.z = pt.z = we.z;
  wt.setOrder({ kind: 'idle' });
  pilot.setting = 0;
  aimAt(pilot.cam, pt.x, pt.y, pt.z);
  run(3);
  assert.equal(pilot.target, pt, 'the assist picks the enemy under the reticle');
  const before = life(wt);
  run(90);
  assert.equal(life(wt), before, 'no shot without the trigger');
  pilot.fire = true;
  for (let i = 0; i < 240; i++) {
    aimAt(pilot.cam, pt.x, pt.y, pt.z);
    run(1);
  }
  pilot.fire = false;
  assert(life(wt) < before, 'holding fire hurts the target');
}

// 7. The lead fighter dies: the squadron keeps flying and the next fighter leads.
{
  const { worker, page, pilot, run, twin } = joined();
  run(3);
  const pe = page.squads.find(s => s.player === page.players[0]),
    we = twin(pe);
  pilot.select(pe);
  pilot.deploySelected();
  run(2);
  const first = we.fighters[0],
    n = we.fighters.length;
  assert(n > 1, 'the squadron has wingmen');
  worker.kill(first, worker.players[1]);
  run(5);
  assert(we.direct && we.direct.pilot === 0, 'the squadron is still flown');
  assert.notEqual(we.fighters[0], first, 'a wingman leads');
  assert.equal(we.fighters.length, n - 1);
  assert.equal(pilot.state, 'flying', 'the page keeps flying');
  assert.equal(
    pilot.lead(),
    page.squads.find(s => s === pe).fighters.find(f => !f.dead),
    'the page follows the new lead'
  );
  // shot down: the last hit names the killer for the kill cam
  const foe = worker.units.find(u => u.type === target);
  for (const f of [...we.fighters]) {
    worker.applyDamage(f, 1, { from: foe, attacker: foe.player });
    worker.kill(f, foe.player);
  }
  run(2);
  assert.equal(pilot.state, 'down', 'the page knows the craft is down');
  assert.equal(
    pilot.killer,
    page.units.find(u => u.type === target),
    'and who shot it down'
  );
  assert.equal(worker.pilots.by.size, 0, 'the battle thread let go of it');
}

// 8. The takeover AI runs the side and leaves the flown craft alone.
{
  const w = build(null, (w, [me]) => {
    w.spawn(ship, me, -2600, -1200, 0);
    w.spawn(ship, me, -2600, -1800, 0);
  });
  const [me] = w.players;
  w.pilots = new Pilots(w, {}, listen);
  me.human = false;
  // the AI's own military loop (goal plans need the Lua scripts, which this test does not run)
  const ais = [new SkirmishAI(w, me, 'medium', await loadSpaceBrain('Empire'))];
  await Promise.all(ais.map(ai => ai.brainReady));
  const flown = w.units.find(u => u.type === ship && u.player === me);
  pilotCmd(w, me, { op: 'take', u: [flown.id] });
  for (let i = 0; i < 900; i++) {
    step(w);
    w.pilots.step(TICK);
    for (const ai of ais) ai.update(TICK);
  }
  const others = [
    ...w.units.filter(u => u.player === me && u.isMobile && !u.squad && u !== flown && !u.dead),
    ...w.squads.filter(s => s.player === me && !s.dead)
  ];
  assert(others.length, 'the side has other craft');
  const ordered = others.filter(e => e.order.kind !== 'idle' || e.aiPlan || e.target);
  assert(ordered.length, `the commander AI gives the other craft orders (${others.map(e => e.order.kind).join(', ')})`);
  assert(flown.direct && flown.direct.pilot === me.id && flown.order.kind === 'idle' && !flown.aiPlan, 'the flown craft has no AI order');
}

// 8b. Unit scripts and the sim's autofire loop leave the flown craft's abilities to the pilot.
if (autoShip) {
  let flown, other;
  const w = build(null, (w, [me]) => {
    flown = w.spawn(autoShip, me, -2600, -1200, 0);
    other = w.spawn(autoShip, me, -2600, -1800, 0);
  });
  const [me, foe] = w.players;
  me.human = false;
  const auto = u => u.abilities.find(s => s.def.autofire && (s.def.spec || s.def.blast));
  assert(auto(flown), `${autoShip.name} has an ability the autofire loop uses`);
  const kind = auto(flown).def.kind;
  auto(flown).auto = auto(other).auto = true;
  const used = [];
  w.scripts = { cmd: { ability: (e, k) => (used.push([e, k]), null) } };
  w.pilots = new Pilots(w, {}, listen);
  pilotCmd(w, me, { op: 'take', u: [flown.id] });
  assert.equal(auto(flown).auto, false, 'autofire is off on the flown craft');
  assert.equal(auto(other).auto, true, 'and stays on for the rest of the side');
  assert.notEqual(w.scripts.cmd.ability(flown, kind, true), null, 'a unit script cannot use the flown craft’s abilities');
  assert.equal(w.scripts.cmd.ability(other, kind, true), null, 'it still can on the others');
  assert.deepEqual(used, [[other, kind]]);
  const foeShip = w.units.find(u => u.player === foe);
  foeShip.x = flown.x + 600;
  foeShip.y = flown.y - 300;
  foeShip.setOrder({ kind: 'idle' });
  for (let i = 0; i < 90; i++) {
    flown.target = other.target = foeShip;
    step(w);
    w.pilots.step(TICK);
    // the sim's own 0.5 s loop runs inside step(); this asks it every step
    aiUseAbilities(w, flown, true);
    aiUseAbilities(w, other, true);
  }
  const fired = st => st.active || st.cooldown > 0;
  assert(fired(auto(other)), `the auto loop fires ${kind} from an AI craft (the test can tell)`);
  assert(!fired(auto(flown)), 'and not from the flown craft');
  auto(flown).auto = true;
  w.pilots.step(TICK);
  assert.equal(auto(flown).auto, false, 'autofire a script turns back on is off again by the next step');
  pilotCmd(w, me, { op: 'leave' });
  assert.equal(auto(flown).auto, true, 'leaving gives the AI its autofire back');
  assert.equal(w.scripts.cmd.ability(flown, kind, true), null, 'and its scripts the abilities');
}

// 9. With the mode off the battle runs exactly as before; the pilot rules alone change nothing either.
{
  const hashOf = (pilots, commands) => {
    const w = build(null);
    if (pilots) w.pilots = new Pilots(w, {}, () => {});
    const [me] = w.players;
    const ai = new SkirmishAI(w, w.players[1], 'medium', null);
    for (let i = 0; i < 600; i++) {
      if (commands) {
        const sq = w.squads.find(s => s.player === me && !s.dead);
        execute(w, me, { c: 'pilot', op: i ? 'fly' : 'take', u: sq ? [sq.id] : [], t: 0, m: fly(1, 1, 1) });
      }
      step(w);
      w.pilots?.step(TICK);
      ai.update(TICK);
    }
    return stateHash(w);
  };
  const base = hashOf(false, false);
  assert.equal(hashOf(false, true), base, 'pilot commands with the mode off leave the battle as it was');
  assert.equal(hashOf(true, false), base, 'the pilot rules with nobody flying leave the battle as it was');
  assert.notEqual(hashOf(true, true), base, 'flying does change the battle (the test can tell)');
}

// No key of its own in milestone 1: the pilot reuses the throttle (scroll), Battlefront enter and ability keys.
for (const id of ['SCROLL_UP', 'SCROLL_DOWN', 'SHOOTER_ENTER', 'SHOOTER_ABILITY_1', 'SHOOTER_ABILITY_2', 'SHOOTER_ABILITY_3', 'PAUSE'])
  assert(
    ACTIONS.some(a => a.id === id),
    `the pilot's key ${id} is bound`
  );

// The deploy screen (and its Enter) waits for the load screen's Begin and for a cinematic such as the Instant Battle
// fleet intro.
{
  const waits = game => P.SpacePilot.prototype.waiting.call({ game });
  assert.equal(waits({ cine: { on: false } }), false, 'no load screen, no cinematic: the deploy screen shows');
  assert.equal(waits({ cine: { on: true } }), true, 'it waits for the fleet intro');
  assert.equal(waits({ cine: { on: false }, tacticalCinematics: { on: true } }), true, 'and a battle cinematic');
}

// 10. The battle thread itself (spacebattleworker.js), started as the page starts it: with setup.pilot it readies the
// commander AI's brain, hands the human side to it once, adds no second one when the player leaves, and passes the
// page's 'pilot' commands to the pilot rules. Last: the worker module takes over the global message handlers.
{
  globalThis.location ??= { search: '', href: 'http://localhost/' };
  const { battleSnapshot } = await import('../public/js/game/spaceprobe.js');
  const page = build(null);
  const start = battleSnapshot({
    world: page,
    renderer: { rig: { x: 0, y: 0, dist: 1000, yaw: 0, pitch: 0.5 } },
    map: { planet: 'Kuat', activeEnvironment: 0 },
    setup: {
      mode: 'space',
      mapFile: mapFile.split('\\').pop(),
      credits: 0,
      popCap: 0,
      fog: false,
      teamFactions: ['Empire', 'Rebel'],
      players: [],
      pilot: { tickets: 150 }
    },
    ui: { groups: new Map(), selection: [] },
    speed: 1,
    human: page.players[0]
  });
  assert.equal(start.players[0].human, true, 'the page hands the battle thread a human player 0');
  const minds = new Set(),
    update = SkirmishAI.prototype.update;
  SkirmishAI.prototype.update = function (...a) {
    minds.add(this);
    return update.apply(this, a);
  };
  const out = [];
  let steps = 0,
    acking = true;
  globalThis.onmessage = null;
  globalThis.postMessage = m => {
    out.push(m);
    // no route thread here: the battle plans its routes without one
    if (m?.k === 'spawnRoute') m.port.close();
    if (m?.k === 'step') {
      steps++;
      if (acking) setTimeout(() => globalThis.onmessage({ data: { k: 'seen', n: 1 } }));
    }
  };
  await import('../public/js/game/spacebattleworker.js');
  const toWorker = c => globalThis.onmessage({ data: c });
  const until = async (ok, what, ms = 60000) => {
    for (const t0 = Date.now(); !ok(); await new Promise(r => setTimeout(r, 5))) assert(Date.now() - t0 < ms, 'the battle thread ' + what);
  };
  toWorker({ ...start, k: 'run', base: '', nojobs: true, pageroutes: false, switches: ['noscripts'] });
  await until(() => out.some(m => m?.k === 'ready') || out.some(m => m?.ok === false), 'gets ready');
  assert(!out.some(m => m?.ok === false), 'the battle thread starts: ' + out.find(m => m?.ok === false)?.error);
  toWorker({ k: 'pace', speed: 4 });
  await until(() => steps >= 10, 'steps');
  const ours = () => [...minds].filter(a => a.player.id === 0);
  assert.equal(ours().length, 1, 'the commander AI runs the pilot’s side');
  const w = ours()[0].world,
    me = ours()[0].player;
  assert.equal(me.human, false, 'the pilot’s side is no longer human to the battle');
  assert(w.pilots instanceof Pilots, 'the battle has the pilot rules');
  const craft = craftChoices(w, me)[0]?.e;
  assert(craft, 'a craft to fly');
  toWorker({ k: 'cmd', cmd: { c: 'pilot', op: 'take', u: [craft.id] } });
  const at = steps;
  await until(() => steps >= at + 3, 'steps after the take');
  assert(craft.direct && craft.direct.pilot === 0, 'a take from the page reaches the pilot rules');
  const took = out.flatMap(m => (m?.k === 'step' ? m.events : [])).find(e => e[1] === 'pilotEvent' && e[2][0] === 'took');
  assert(took && took[2][1] === 0 && took[2][2].$u === craft.id, 'and the page hears of it');
  toWorker({ k: 'cmd', cmd: { c: 'pilot', op: 'fly', u: [craft.id], t: 0, m: fly(0.5, 1, 0) } });
  toWorker({ k: 'cmd', cmd: { c: 'left' } });
  const at2 = steps;
  await until(() => steps >= at2 + 10, 'steps after the player left');
  assert.equal(craft.direct?.turn, 0.5, 'a fly from the page steers the craft');
  assert.equal(ours().length, 1, 'a player who leaves gets no second commander AI');
  // the pilot rules step with the battle: a craft shot down is let go and the page is told
  const foe = w.players.find(p => p.team !== me.team);
  for (const u of craft.isSquad ? [...craft.fighters] : [craft]) w.kill(u, foe);
  const at3 = steps;
  await until(() => steps >= at3 + 3, 'steps after the craft went down');
  assert.equal(w.pilots.by.size, 0, 'the battle thread lets go of a craft shot down');
  assert(
    out.flatMap(m => (m?.k === 'step' ? m.events : [])).some(e => e[1] === 'pilotEvent' && e[2][0] === 'down' && e[2][1] === 0),
    'and tells the page'
  );
  acking = false;
  SkirmishAI.prototype.update = update;
}

console.log(`space battlefront ok (${ship.name}, ${squadron.name}, target ${target.name})`);
