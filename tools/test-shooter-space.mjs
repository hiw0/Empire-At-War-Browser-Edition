// Space Battlefront, milestone 1 ("fly any ship"): who may fly, what can be flown, the pilot command on the battle
// thread, the page's mouse-aim mapping through the mirror, wingman hand-off, the takeover AI, unit scripts and autofire
// leaving the flown craft alone, an unchanged battle with the mode off, and the battle thread's own hooks.
// Milestone 2 ("feels like a starfighter"): the classic command keeps milestone 1's battle, the sim intents (goal and
// height band, heading goal under input delay, turrets on their own, loops, boost, subsystems), the page's lock and
// cycle, barrel roll, flight schemes and settings, and the target key's slot.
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
const { Pilots, craftChoices, craftKind, pilotWanted, PILOT } = await import('../public/js/game/spacepilotrules.js');
const P = await import('../public/js/game/spacepilot.js');
const { ACTIONS, keysOf } = await import('../public/js/game/keybinds.js');
const { CFG_KEY } = await import('../public/js/game/shooter.js');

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
  autoShip = ['Star_Destroyer', 'Generic_Star_Destroyer'].map(n => db.type(n)).find(Boolean),
  // a frigate whose turrets defend it while its pilot looks elsewhere (milestone 2)
  frigate = ['Acclamator_Assault_Ship', 'Victory_Destroyer'].map(n => db.type(n)).find(Boolean) || ship,
  // a Rebel ship with subsystems to single out
  capital = ['Nebulon_B_Frigate', 'Calamari_Cruiser'].map(n => db.type(n)).find(Boolean),
  // the design's acceptance: Y-wings bomb a Star Destroyer's shield generator
  bomber = db.type('Y-Wing_Squadron');
assert(ship && squadron && target && station, 'an Empire ship, squadron and station and a Rebel ship');

const names = new Set(),
  seen = new Set();
for (const t of [ship, squadron, target, station, autoShip, frigate, capital, bomber].filter(Boolean)) S.modelsForType(t, null, names, seen);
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
function joined(extra = null) {
  const events = [],
    spawns = [];
  const worker = build(events, extra);
  events.length = 0;
  hookBattle(worker, events, spawns);
  worker.pilots = new Pilots(worker, {}, (...a) => events.push(['game', 'pilotEvent', a.map(x => plain(x))]));
  const page = build(null, extra);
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

// 6. Fire only while held, at the enemy under the reticle (classic controls: with mouse-aim a ship's turrets also fire
// on their own, milestone 2).
{
  const { worker, page, pilot, run, twin, mirror } = joined();
  pilot.cfg.spaceAim = 'classic';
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

// ---- Milestone 2: "feels like a starfighter" ----
const F = PILOT.flag;
const flyM = (w, p, e, m, t = 0) => pilotCmd(w, p, { op: 'fly', u: [e.id], t, m });

// M2-1. The classic command (milestone 1's, and its 8-field form) leaves the battle exactly as milestone 1 flew it:
// the starfighter intents are only read while their flags are set.
{
  const hashFly = (pick, how) => {
    const w = build(null);
    w.pilots = new Pilots(w, {}, () => {});
    const [me] = w.players;
    const ai = new SkirmishAI(w, w.players[1], 'medium', null);
    for (let i = 0; i < 600; i++) {
      const e = pick(w);
      if (e && !e.dead) {
        if (!i) pilotCmd(w, me, { op: 'take', u: [e.id] });
        else if (how === 'direct' && e.direct) Object.assign(e.direct, { turn: 1, throttle: 1, firing: true, target: null });
        else if (how) flyM(w, me, e, how === 'm8' ? [1, 1, 1, 0, 0, 0, 0, 0] : fly(1, 1, 1));
      }
      step(w);
      w.pilots.step(TICK);
      ai.update(TICK);
    }
    return stateHash(w);
  };
  for (const [what, pick] of [
    ['a squadron', w => w.squads.find(s => s.player === w.players[0])],
    ['a ship', w => w.units.find(u => u.type === ship)]
  ]) {
    const m1 = hashFly(pick, 'direct');
    assert.equal(hashFly(pick, 'm10'), m1, `${what}: the 10-field classic command flies as milestone 1 did`);
    assert.equal(hashFly(pick, 'm8'), m1, `${what}: and so does the 8-field one`);
    assert.notEqual(hashFly(pick, null), m1, `${what}: flying changes the battle (the test can tell)`);
  }
  // the classic page sends no starfighter intent
  const { page, pilot, run } = joined();
  pilot.cfg.spaceAim = 'classic';
  run(3);
  pilot.select(page.units.find(u => u.type === ship));
  pilot.deploySelected();
  run(2);
  pilot.keys.add('KeyD');
  pilot.keys.add('KeyW');
  run(2);
  const m = pilot.sentM;
  assert.equal(m[0], 1, 'D turns right');
  assert.equal(m[1], 1, 'W is full throttle');
  assert.equal(m[3] + m[4], 0, 'no boost, no heading goal');
  assert.equal(m[8] & ~F.spot, 0, 'no starfighter flag: ' + m[8]);
}

// M2-2. D.goal: a squadron climbs to the goal's height, never past the band, and settles on a lower one.
{
  const w = build(null);
  const [me] = w.players;
  w.pilots = new Pilots(w, {}, () => {});
  const sq = w.squads.find(s => s.player === me);
  pilotCmd(w, me, { op: 'take', u: [sq.id] });
  const lead = () => sq.fighters[0];
  const goal = gz => {
    const l = lead();
    flyM(w, me, sq, [0, 0.5, 0, 0, 0, l.x + Math.cos(l.heading) * 1500, l.y + Math.sin(l.heading) * 1500, gz, F.goal | F.pace, -1]);
  };
  goal(5000);
  assert.equal(sq.direct.goal.z, PILOT.goalBand, 'a goal above the band is brought down to it');
  assert.equal(sq.direct.intent, true, 'the squadron is flown by the intents');
  assert.equal(w.fighterDecisions.fitsKernel(sq, sq.fighters), false, 'so it is decided by World.updateFighter, not the kernel');
  const z0 = lead().z;
  let top = -Infinity;
  for (let i = 0; i < 900; i++) {
    goal(5000);
    step(w);
    w.pilots.step(TICK);
    top = Math.max(top, lead().z);
  }
  assert(top > z0 + 400, `the squadron climbs (${z0.toFixed(0)} to ${top.toFixed(0)})`);
  assert(top <= PILOT.goalBand + 60, `and stays in the band (${top.toFixed(0)})`);
  // the climb rate follows the goal's angle, so the last of the height comes in slowly
  for (let i = 0; i < 1200; i++) {
    goal(200);
    step(w);
    w.pilots.step(TICK);
  }
  assert(Math.abs(lead().z - 200) < 60, `it settles on a lower goal (${lead().z.toFixed(0)})`);
  // the classic command hands the squadron back to the kernel
  flyM(w, me, sq, fly(0, 0, 0));
  assert.equal(sq.direct.goal, null);
  assert.equal(w.fighterDecisions.fitsKernel(sq, sq.fighters), true, 'a classic squadron goes back to the kernel');
  console.log(`  goal: ${squadron.name} climbed to ${top.toFixed(0)}, settled at ${lead().z.toFixed(0)}`);
}

// M2-3. D.face: a ship follows a camera swung through 90 degrees with its commands 6 steps late, and overshoots by
// no more than 0.15 rad (milestone 1's turn controller, for comparison, is printed).
{
  const swing = useFace => {
    const w = build(null);
    const [me] = w.players;
    w.pilots = new Pilots(w, {}, () => {});
    const e = w.units.find(u => u.type === ship);
    pilotCmd(w, me, { op: 'take', u: [e.id] });
    const h0 = e.heading,
      want = h0 + Math.PI / 2,
      late = [];
    let over = 0,
      t = 0;
    for (; t < 300; t++) {
      const yaw = h0 + (Math.PI / 2) * Math.min(1, t / 15),
        err = angle(e.heading - yaw),
        turn = Math.abs(err) < 0.004 ? 0 : Math.max(-1, Math.min(1, err / ((e.turnRate || 0.3) * 0.35)));
      late.push(useFace ? [0, 0.5, 0, 0, yaw, 0, 0, 0, F.face, -1] : [turn, 0.5, 0, 0, 0, 0, 0, 0, 0, -1]);
      if (late.length > 6) flyM(w, me, e, late.shift());
      step(w);
      w.pilots.step(TICK);
      over = Math.max(over, angle(e.heading - want));
    }
    return { over, off: Math.abs(angle(e.heading - want)) };
  };
  const face = swing(true),
    turn = swing(false);
  assert(face.off < 0.02, `the heading goal is reached (${face.off.toFixed(3)} rad off)`);
  assert(face.over <= 0.15, `with no more than 0.15 rad overshoot (${face.over.toFixed(3)})`);
  console.log(`  face: overshoot ${face.over.toFixed(3)} rad with a 6-step delay (the turn controller: ${turn.over.toFixed(3)})`);
}

// M2-4. D.auto: a frigate's turrets fire on their own with no trigger held, and not without the flag.
{
  const hurt = auto => {
    let fr;
    const w = build(null, (w, [me]) => (fr = w.spawn(frigate, me, 1400, 0, 0)));
    const [me] = w.players;
    w.pilots = new Pilots(w, {}, () => {});
    const foe = w.units.find(u => u.type === target);
    foe.x = fr.x + 700;
    foe.y = fr.y + 200;
    foe.setOrder({ kind: 'idle' });
    pilotCmd(w, me, { op: 'take', u: [fr.id] });
    // the pilot looks the other way, trigger up; only the frigate's own shots count (its hangar launches bombers)
    let dealt = 0;
    const apply = w.applyDamage;
    w.applyDamage = function (t, amount, o) {
      if (o && o.from === fr) dealt += amount;
      return apply.call(this, t, amount, o);
    };
    for (let i = 0; i < 240; i++) {
      flyM(w, me, fr, [0, 0, 0, 0, fr.heading, fr.x - 2000, fr.y, 0, F.spot | (auto ? F.auto | F.face : 0), -1]);
      foe.setOrder({ kind: 'idle' });
      foe.target = null;
      step(w);
      w.pilots.step(TICK);
    }
    return dealt;
  };
  assert.equal(hurt(false), 0, 'without the flag the turrets wait for the trigger');
  assert(hurt(true) > 0, `${frigate.name}'s turrets defend it on their own`);
}

// M2-5. D.loops: a squadron reverses through a loop in about its loop time; without the flag it turns flat, slower.
{
  const reverse = loops => {
    const w = build(null);
    const [me] = w.players;
    w.pilots = new Pilots(w, {}, () => {});
    const sq = w.squads.find(s => s.player === me),
      l = sq.fighters[0];
    pilotCmd(w, me, { op: 'take', u: [sq.id] });
    for (let i = 0; i < 60; i++) {
      flyM(w, me, sq, [0, 1, 0, 0, 0, l.x + Math.cos(l.heading) * 1500, l.y + Math.sin(l.heading) * 1500, l.z, F.goal | F.pace, -1]);
      step(w);
    }
    const back = l.heading + Math.PI,
      gx = l.x + Math.cos(back) * 1500,
      gy = l.y + Math.sin(back) * 1500;
    let t = 0;
    for (; t < 300 && Math.abs(angle(l.heading - back)) > 0.35; t++) {
      flyM(w, me, sq, [0, 1, 0, 0, 0, gx, gy, l.z, F.goal | F.pace | (loops ? F.loops : 0), -1]);
      step(w);
    }
    return { t: t / 30, lift: w.flight(l).lift };
  };
  const loop = reverse(true),
    flat = reverse(false),
    loopTime = Math.PI / 2 / loop.lift;
  assert(loop.lift > 0, 'the fighter can pitch');
  assert(loop.t <= loopTime + 0.5, `a loop reverses within its loop time (${loop.t.toFixed(2)} s, loop ${loopTime.toFixed(2)} s)`);
  assert(loop.t < flat.t, `faster than a flat turn (${flat.t.toFixed(2)} s)`);
}

// M2-6. Boost: the energy boost is granted while there is energy, makes the craft faster, and once spent needs a share
// back before it starts again.
{
  const w = build(null);
  const [me] = w.players;
  w.pilots = new Pilots(w, {}, () => {});
  const e = w.units.find(u => u.type === ship);
  pilotCmd(w, me, { op: 'take', u: [e.id] });
  const go = (boost, n) => {
    for (let i = 0; i < n; i++) {
      flyM(w, me, e, [0, 1, 0, boost, 0, 0, 0, 0, 0, -1]);
      step(w);
      w.pilots.step(TICK);
    }
  };
  go(0, 150);
  const cruise = e.speed;
  go(1, 30);
  assert.equal(e.direct.boost, PILOT.boost.mult, 'boost is granted');
  go(1, 30);
  assert(e.speed > cruise * 1.2, `and the ship goes faster (${cruise.toFixed(0)} to ${e.speed.toFixed(0)})`);
  let n = 0;
  for (; e.direct.boost > 0 && n < PILOT.boost.drain * 30; n++) go(1, 1);
  assert.equal(e.direct.boost, 0, `the energy runs out, and the boost with it (after ${((n + 60) / 30).toFixed(1)} s)`);
  go(1, 30);
  assert.equal(e.direct.boost, 0, 'held on empty, it does not start again at once');
  go(1, PILOT.boost.restart * PILOT.boost.refill * 30);
  assert.equal(e.direct.boost, PILOT.boost.mult, 'with a share back it does');
}

// M2-7. Subsystems: the page's lock key steps from the enemy under the reticle through its subsystems, and a pilot's
// chosen subsystem is the hardpoint that takes the shots.
{
  assert(capital, 'a Rebel ship with subsystems');
  const w = build(null, (w, [, foe]) => w.spawn(capital, foe, 2500, -600, Math.PI));
  const [me] = w.players;
  const foe = w.units.find(u => u.type === capital),
    other = w.units.find(u => u.type === target);
  other.x = 1500;
  other.y = foe.y + 400;
  w.units.find(u => u.type === target && u !== other).x = -9000;
  const R = { x: 0, y: foe.y, z: foe.z, dx: 1, dy: 0, dz: 0 },
    subs = P.subsystemsOf(foe);
  assert(foe.hpDriven && subs.length > 1, `${capital.name} has subsystems`);
  let L = P.nextLock(w, me, R, null, null);
  assert.equal(L.lock, foe, 'the first press locks the enemy under the reticle');
  assert.equal(L.hp, null);
  for (const h of subs) {
    L = P.nextLock(w, me, R, L.lock, L.hp);
    assert.equal(L.hp, h, 'each press then picks the next subsystem: ' + P.subsystemName(h));
  }
  L = P.nextLock(w, me, R, L.lock, L.hp);
  assert.equal(L.lock, other, 'then the next enemy ahead');
  L = P.nextLock(w, me, { ...R, dx: -1 }, null, null);
  assert.equal(L.lock, null, 'nothing ahead, nothing locked');
  assert.equal(P.subsystemName({ kind: 'HARD_POINT_SHIELD_GENERATOR' }), 'Shield generator');

  // the shots go to the chosen hardpoint (shields down, so the hardpoint itself takes them)
  const hit = (pick, at) => {
    const w = build(null, (w, [, foe]) => w.spawn(capital, foe, 9000, -9000, Math.PI));
    const [me] = w.players;
    w.pilots = new Pilots(w, {}, () => {});
    const e = pick(w),
      lead = e.isSquad ? e.fighters[0] : e,
      foe = w.units.find(u => u.type === capital);
    foe.x = lead.x + Math.cos(lead.heading) * at;
    foe.y = lead.y + Math.sin(lead.heading) * at;
    foe.z = lead.z;
    foe.shield = foe.maxShield = 0;
    pilotCmd(w, me, { op: 'take', u: [e.id] });
    // the nearest subsystem the battle's own choice would not take
    const subs = P.subsystemsOf(foe),
      usual = w.pickHardpoint(foe, lead.x, lead.y, lead),
      at2 = h => {
        const p = h.worldPos({});
        return (p.x - lead.x) ** 2 + (p.y - lead.y) ** 2;
      },
      want = subs.filter(h => h !== usual).sort((a, b) => at2(a) - at2(b))[0],
      k = foe.hardpoints.indexOf(want);
    for (let i = 0; i < 300 && want.alive && want.health === want.maxHealth; i++) {
      foe.setOrder({ kind: 'idle' });
      foe.target = null;
      // a squadron flies at the target at its slowest, a ship holds still
      flyM(w, me, e, [0, 0, 1, 0, 0, foe.x, foe.y, foe.z, e.isSquad ? F.goal | F.pace : 0, k], foe.id);
      step(w);
      w.pilots.step(TICK);
    }
    assert.equal(e.isSquad ? e.direct.hp : e.targetHp, want, 'the pick reaches the battle');
    const loss = h => 1 - h.health / h.maxHealth;
    console.log(
      '  ' + e.type.name,
      subs.map(h => P.subsystemName(h) + (h === want ? '*' : '') + (h === usual ? '(usual)' : '') + ' ' + loss(h).toFixed(2)).join(', ')
    );
    assert(loss(want) > 0, `${e.type.name} hits the chosen ${P.subsystemName(want)}`);
    for (const h of subs) if (h !== want) assert(loss(h) <= loss(want), `${P.subsystemName(h)} is not hit harder than the pick`);
  };
  hit(w => w.units.find(u => u.type === ship), 700);
  hit(w => w.squads.find(s => s.player === w.players[0]), 350);
}

// M2-8. The page: mouse-aim sends a squadron a goal along the camera's look and a ship a heading, with its turrets on
// their own; the barrel roll pushes the goal sideways and rolls the camera; the settings are shared with the land
// Battlefront's.
{
  const { page, pilot, run, twin } = joined();
  run(3);
  const pq = page.squads.find(s => s.player === page.players[0]);
  pilot.select(pq);
  pilot.deploySelected();
  run(2);
  assert.equal(pilot.cam.pitch, 0, 'a fighter starts looking level');
  pilot.cam.pitch = -0.4;
  run(2);
  let m = pilot.sentM;
  assert.equal(m[8] & (F.goal | F.pace | F.loops), F.goal | F.pace | F.loops, 'a squadron gets a goal, a throttle and loops');
  const wq = twin(pq);
  assert(wq.direct.goal && wq.direct.goal.z > pilot.lead().z + 300, 'looking up puts the goal above the craft');
  // the roll: the goal moves to the right of the look and back, the camera turns once round
  const R = P.camRay(pilot.cam),
    l = pilot.lead(),
    side = P.goalOf(l, R, 1500, 200),
    mid = P.goalOf(l, R, 1500, 0);
  assert(Math.abs((side.x - mid.x) * R.dx + (side.y - mid.y) * R.dy) < 1e-6, 'the sideways push is square to the look');
  assert(Math.abs(Math.hypot(side.x - mid.x, side.y - mid.y) - 200) < 1e-6);
  assert((side.x - mid.x) * R.dy - (side.y - mid.y) * R.dx > 0, 'a positive push is to the right');
  pilot.barrelRoll();
  pilot.rollAt -= P.FEEL.roll.time / 2;
  const r = pilot.rollNow(true);
  assert(Math.abs(r.side) > 0 && Math.abs(r.angle) > 0, 'mid-roll the goal is pushed and the camera rolled');
  pilot.rollAt -= P.FEEL.roll.time;
  assert.deepEqual(pilot.rollNow(true), { angle: 0, side: 0 }, 'and the roll ends');
  pilot.leave();
  run(2);
  const ps = page.units.find(u => u.type === ship);
  pilot.select(ps);
  pilot.deploySelected();
  run(2);
  pilot.cam.yaw += 0.5;
  run(2);
  m = pilot.sentM;
  assert.equal(m[8] & (F.face | F.auto), F.face | F.auto, 'a ship gets a heading goal and its turrets on their own');
  assert(Math.abs(angle(m[4] - pilot.cam.yaw)) < 2e-3, 'the heading is the camera’s');
  assert.equal(m[8] & F.goal, 0, 'and no squadron goal');
  // settings: one storage key with the land Battlefront, which keeps its own entries
  const store = new Map([[CFG_KEY, JSON.stringify({ fov: 90, view: 'first' })]]),
    was = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  };
  pilot.setCfg('spaceAim', 'classic');
  pilot.setCfg('spaceView', 'cockpit');
  const saved = JSON.parse(store.get(CFG_KEY));
  assert.equal(saved.spaceAim, 'classic');
  assert.equal(saved.spaceView, 'cockpit');
  assert(saved.fov === 90 && saved.view === 'first', 'the land settings are kept');
  assert.equal(pilot.cam.cockpit, true, 'the cockpit view comes on');
  assert.equal(
    P.SpacePilot.headless({ ...pilot.game, world: page, human: page.players[0] }).cfg.spaceAim,
    'classic',
    'and the next flight reads them'
  );
  globalThis.localStorage = was;
  // in the cockpit the reticle's ray starts at the nose
  const E = pilot.eyeAt(pilot.lead(), pilot.cam.eye),
    C = P.camRay(pilot.cam);
  assert(C.x === E.x && C.y === E.y && C.z === E.z, 'the cockpit ray starts at the eye');
  assert(Math.hypot(E.x - pilot.lead().x, E.y - pilot.lead().y) < pilot.lead().hitRadius, 'which sits inside the craft');
}

// M2-10. The design's acceptance, through the page and the mirror: Y-wings with a Star Destroyer's shield generator
// locked bomb that generator. The page's pick reaches the battle thread as the same hardpoint.
if (bomber && autoShip) {
  const { page, pilot, run, twin } = joined((w, [me, foe]) => {
    w.spawn(bomber, me, -6000, -6000, 0);
    w.spawn(autoShip, foe, -4800, -6000, Math.PI);
  });
  run(3);
  const pq = page.squads.find(s => s.type === bomber || s.fighters[0]?.type === bomber) || page.squads.find(s => /Y-Wing/i.test(s.type.name)),
    psd = page.units.find(u => u.type === autoShip),
    wq = twin(pq),
    wsd = twin(psd),
    gen = P.subsystemsOf(psd).find(h => h.kind === 'HARD_POINT_SHIELD_GENERATOR');
  assert(pq && wq && wsd && gen, `${autoShip.name} has a shield generator and the Y-wings are there`);
  const wgen = wsd.hardpoints[psd.hardpoints.indexOf(gen)];
  assert.equal(wgen.kind, gen.kind, 'the page and the battle thread list the hardpoints alike');
  pilot.select(pq);
  pilot.deploySelected();
  run(2);
  assert.equal(pilot.state, 'flying');
  pilot.lock = psd;
  pilot.lockHp = gen;
  pilot.fire = true;
  // shields down (the bombs go to the hardpoint itself), and the Y-wings outlast the Destroyer's guns
  wsd.shield = wsd.maxShield = 0;
  let i = 0;
  for (; i < 900 && wgen.health === wgen.maxHealth; i++) {
    for (const f of wq.fighters) if (!f.dead) f.health = f.maxHealth;
    const p = gen.worldPos({});
    aimAt(pilot.cam, p.x, p.y, p.z);
    run(1);
  }
  assert(wq.direct.hp === wgen, 'the locked generator is the battle thread’s pick');
  assert(wgen.health < wgen.maxHealth, `the Y-wings hit the shield generator (${(i / 30).toFixed(1)} s)`);
  console.log(`  ${pq.type.name} hit ${autoShip.name}'s shield generator after ${(i / 30).toFixed(1)} s`);
} else console.log('  (no Y-wings or no Star Destroyer: the acceptance run is skipped)');

// M2-11. The page after review: the enemy under the reticle takes the shots over a lock the guns cannot reach, and a
// lock in reach takes them when nothing is under the reticle; the boost meter runs on battle time, not the page's
// clock; the kill cam leaves the cockpit; the cockpit keeps the flown craft out of the instancer's draw by a flag,
// never by its parts' layers.
{
  const { worker, page, pilot, run, twin } = joined((w, [, foe]) => w.spawn(target, foe, -1300, -1500, Math.PI));
  run(3);
  const ps = page.units.find(u => u.type === ship),
    close = page.units.find(u => u.type === target && Math.abs(u.x + 1300) < 1),
    far = page.units.find(u => u.type === target && Math.abs(u.x - 2500) < 1);
  pilot.select(ps);
  pilot.deploySelected();
  run(2);
  assert.equal(pilot.state, 'flying');
  const D = twin(ps).direct;
  assert(!page.directBears(ps, far), 'the far enemy is out of the guns’ reach');
  pilot.lock = far;
  aimAt(pilot.cam, close.x, close.y, close.z);
  run(3);
  assert(D.target === twin(close), 'the enemy under the reticle takes the shots, not the far lock');
  // a look to the side (straight back, the chase eye would sit past the close enemy with it on the ray), held past
  // the reticle's grace on the page's own clock
  pilot.cam.yaw += Math.PI / 2;
  pilot.targetAt -= P.FEEL.hold + 1;
  run(15);
  assert(!pilot.target && D.target === D.spot, 'nothing under the reticle and the lock out of reach: the shots go free');
  pilot.lock = close;
  run(3);
  if (page.directBears(ps, close)) assert(D.target === twin(close), 'a lock in reach takes them');

  // boost: a squadron with no boost of its own
  pilot.leave();
  run(2);
  const pq = page.squads.find(s => s.player === page.players[0]);
  pilot.select(pq);
  pilot.deploySelected();
  run(2);
  assert.equal(pilot.boostAbility(), -1, `${pq.type.name} spends the energy boost`);
  pilot.keys.add(keysOf('SHOOTER_SPRINT')[0]);
  // the first frame spends the battle step that passed since the last one; then the battle stands still
  pilot.frame(TICK);
  const e0 = pilot.energy;
  for (let i = 0; i < 60; i++) pilot.frame(TICK);
  assert.equal(pilot.energy, e0, 'a paused battle spends no boost on the page either');
  run(45);
  const r = worker.pilots.by.get(0);
  assert(pilot.energy < 1 && Math.abs(pilot.energy - r.energy) <= (2 * TICK) / PILOT.boost.drain, `the meter follows the battle (${pilot.energy.toFixed(3)} / ${r.energy.toFixed(3)})`);
  pilot.keys.clear();

  // the kill cam
  pilot.setCfg('spaceView', 'cockpit');
  assert.equal(pilot.cam.cockpit, true);
  pilot.shotDown(null);
  assert.equal(pilot.cam.cockpit, false, 'the kill cam looks from outside');
  pilot.setCfg('spaceView', 'cockpit');
  assert.equal(pilot.cam.cockpit, false, 'and stays outside while down');
  pilot.setCfg('spaceView', 'chase');

  // the cockpit's hidden craft: a flag the instancer reads, the parts' layers untouched
  const { Instances } = await import('../public/js/game/instances.js');
  const lead = pq.fighters.find(f => !f.dead),
    other = pq.fighters.find(f => !f.dead && f !== lead),
    masks = [];
  lead.obj.traverse(o => masks.push(o.layers.mask));
  pilot.hideOwn(lead);
  assert.equal(lead.pilotHidden, true);
  pilot.hideOwn(other);
  assert(!lead.pilotHidden && other.pilotHidden, 'a new lead hides instead');
  pilot.hideOwn(lead);
  const cam = new THREE.PerspectiveCamera(60, 1, 1, 1e6);
  cam.up.set(0, 0, 1);
  cam.position.set(lead.x - 400, lead.y, lead.z + 100);
  cam.lookAt(lead.x, lead.y, lead.z);
  cam.updateMatrixWorld();
  const I = new Instances(page.scene || lead.obj.parent);
  I.jobs = null;
  I.collect([lead, other], cam);
  assert(I.put.includes(lead.obj) && !lead.obj.visible, 'the instancer leaves the flown craft out of this frame’s draw');
  assert(other.obj.visible || I.put.includes(other.obj), 'and draws its wingman as ever');
  I.restore();
  assert(lead.obj.visible, 'it shows again after the frame');
  pilot.hideOwn(null);
  assert(!lead.pilotHidden && !other.pilotHidden, 'leaving the cockpit shows it');
  const after = [];
  lead.obj.traverse(o => after.push(o.layers.mask));
  // the instancer itself moves pooled parts to its own layer on its scan; the pilot never does
  I.collect([lead], cam);
  assert(lead.obj.visible || I.put.includes(lead.obj));
  I.restore();
  assert.equal(after.length, masks.length);
}

// M2-9. The target key has its own slot on the Battlefront controls page and a key no other Battlefront action uses;
// step 3's orbital strike keeps column 1, row 20.
{
  const act = ACTIONS.find(a => a.id === 'SHOOTER_TARGET');
  assert(act && act.page === 5 && /^Battlefront: /.test(act.label) && act.keys.length, 'the target lock is a Battlefront key bind');
  assert(act.extra.row >= 21, 'below the rows already used');
  const taken = new Set(ACTIONS.filter(a => a.id.startsWith('SHOOTER_') && a !== act).flatMap(a => a.keys));
  assert(!keysOf('SHOOTER_TARGET').some(k => taken.has(k) || k === 'KeyU'), 'on a key no other Battlefront action uses (U is the strike)');
  assert(
    !ACTIONS.some(a => a !== act && a.page === 5 && a.extra && a.extra.col === act.extra.col && a.extra.row === act.extra.row),
    'in its own slot'
  );
  assert(
    !ACTIONS.some(a => a.page === 5 && a.extra && a.extra.col === 1 && a.extra.row === 20 && a.id !== 'SHOOTER_STRIKE'),
    'the strike slot stays free'
  );
  for (const id of ['SHOOTER_SPRINT', 'SHOOTER_DODGE', 'DIRECT_VIEW', 'SHOOTER_SETTINGS', 'SCROLL_LEFT', 'SCROLL_RIGHT'])
    assert(
      ACTIONS.some(a => a.id === id),
      `the pilot's key ${id} is bound`
    );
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
