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
const { LandWorld } = await import('../public/js/game/land.js');
const { Shooter } = await import('../public/js/game/shooter.js');
const { MatchHud } = await import('../public/js/game/shooterhud.js');
const { ShooterNet } = await import('../public/js/game/shooternet.js');

const trooper = db.type('Stormtrooper') || db.type('Imperial_Stormtrooper'),
  rebel = db.type('Rebel_Trooper') || trooper;
assert(trooper && rebel);

const world = Object.assign(Object.create(LandWorld.prototype), {
  time: 0,
  wild: 3,
  shots: [],
  units: [],
  team: [0, 1, 2, 3],
  beaten: new Set(),
  factions: [],
  points: [],
  transports: [],
  terrain: { size: 2, heights: new Float32Array(4), padTop: null }
});
world.hurt = function (u, amount, from, how) {
  if (u.dead || u.invulnUntil > this.time) return;
  // a Battlefront soldier-on-soldier hit arrives already fixed (fixedHit), as LandWorld.hurt takes it
  if (how !== 'fixed') amount *= this.shooter.footTaken(u);
  const soak = Math.min(u.shield, amount);
  u.shield -= soak;
  u.health -= amount - soak;
  if (u.health <= 0) u.dead = true;
};
Object.assign(world, {
  deflects: () => false,
  shotMeets: () => true,
  absorbs: () => 1,
  shotDamage: s => s.damage,
  foesNear: () => world.units,
  blastReaches: (o, side) => !world.ally(side, o.side),
  order: () => true,
  advance: () => {},
  setAnim: () => {},
  moveRate: () => {},
  show: () => {}
});
const unit = (type, x, side, hp = 48) => {
  const u = {
    type,
    x,
    y: 0,
    z: 0,
    aimZ: 6,
    side,
    heading: 0,
    foot: true,
    kind: 'INFANTRY',
    dead: false,
    health: hp,
    maxHealth: hp,
    shield: 0,
    hitRadius: 2,
    path: [],
    speed: 30,
    range: 100,
    need: 1,
    holder: { position: { set() {} }, rotation: {} }
  };
  u.squad = { members: [u], native: false };
  u.weapon = { proj: db.type(type.list('Projectile_Types')[0]), damage: 2, cooldown: 0, reach: 20 };
  world.units.push(u);
  return u;
};
const me = unit(trooper, 0, 0);

const pops = [],
  said = [],
  banners = [];
const sh = Object.assign(Object.create(Shooter.prototype), {
  world,
  game: { audio: null, factions: ['Empire', 'Rebels', 'Pirates', 'Wild'], over: false, setup: {}, players: [] },
  body: me,
  me: 0,
  role: 'trooper',
  state: 'alive',
  hooked: false,
  padsDone: true,
  // a company spawner's squads to drop once their soldiers are out (tick)
  spent: new Set(),
  pendingDummies: [],
  heroRides: new WeakSet(),
  dummyOf: new Map(),
  vstate: new Map(),
  teamOf: new Map(),
  bots: new Map(),
  heights: new Map([
    [trooper, 10],
    [rebel, 10]
  ]),
  scopedShots: new Set(),
  dealt: new Map(),
  peerDealt: new Map(),
  counted: new Set(),
  hurtMarks: [],
  losses: {},
  ledger: new Map(),
  names: new Map(),
  nameCount: {},
  feed: [],
  tickets: null,
  stats: { heads: 0, vehicles: 0 },
  kills: 0,
  assists: 0,
  matchScore: 0,
  hitUntil: 0,
  killUntil: 0,
  headUntil: 0,
  feelAt: 0,
  feelRank: 0,
  headOn: null,
  rideQ: null,
  gunQ: null,
  post: null,
  zoom: false,
  melee: false,
  cfg: { sens: 1, ads: 1, invert: false, assist: false, dmgNumbers: false },
  P: { jump: false, dodge: false },
  A: {}
});
world.shooter = sh;
sh.flow = new MatchHud(sh, { allyRGB: '95,179,255', enemyRGB: '255,80,64' });
sh.popup = t => pops.push(t);
sh.announce = (t, tone) => said.push([t, tone]);
sh.banner = t => banners.push(t);
sh.sfx = sh.hitSound = () => {};
sh.react = () => {};
sh.wrecked = () => {};
sh.nearMiss = sh.shotLanded = sh.flashAt = sh.hitFx = () => {};
// A thrown saber cuts what it passes while still flying (land.js flyShot), outside shotEnds.
world.flyShot = function (s) {
  for (const o of s.cuts) this.hurt(o, 99, s.from, '', s.w.proj);
  return true;
};
const STOP = new Error('hooked');
Object.defineProperty(sh, 'state', {
  configurable: true,
  get() {
    throw STOP;
  }
});
assert.throws(
  () => sh.tick(1 / 30),
  e => e === STOP
);
delete sh.state;
sh.state = 'alive';
assert(sh.hooked, 'the world hooks are installed');
// The host's ShooterNet wraps logKill for the kill feed it relays; whatever the hurt wrapper passes must get through.
{
  const net = Object.assign(Object.create(ShooterNet.prototype), {
    world: { spawn() {}, onDeath: null, onShot: null },
    game: { shooter: sh },
    peers: new Map(),
    events: []
  });
  net.hookHost();
}

// Bug 12: a grenade thrown just before the player dies still scores for the player when it lands.
{
  const foes = [unit(rebel, 20, 1), unit(rebel, 22, 1)];
  for (const f of foes) f.health = 1;
  const nade = { from: me, w: { proj: me.weapon.proj, blastR: 50, blastD: 1, blastTiers: 0, blastMax: 50 }, damage: 0, x: 21, y: 0, z: 0 };
  world.onShot(nade);
  assert(nade.own, 'the shot is tagged as the player’s when fired');
  // The thrower dies; the body is let go (died() clears this.body).
  me.dead = true;
  sh.body = null;
  const kills0 = sh.kills;
  world.shotEnds(nade, null);
  assert(
    foes.every(f => f.dead),
    'the blast killed both'
  );
  assert.equal(sh.kills, kills0 + 2, 'both kills are the player’s');
  assert(sh.killUntil > performance.now(), 'with the kill marker');
  const mineRow = sh.ledger.get('me');
  assert(mineRow && mineRow.kills === 2, 'the scoreboard credits "You", not a row named after the corpse');
  assert(![...sh.ledger.keys()].includes(me), 'no ledger row for the corpse');
  assert(
    sh.feed.slice(-2).every(f => f.a === 'You' && f.mine),
    'the kill feed names the player'
  );
  // A bot's grenade from the same corpse-free world is not the player's.
  const bot = unit(trooper, -40, 0),
    other = unit(rebel, 30, 1);
  other.health = 1;
  const botNade = { ...nade, from: bot, own: undefined, x: 30 };
  world.onShot(botNade);
  assert(!botNade.own, 'a bot shot is not tagged');
  world.shotEnds(botNade, null);
  assert(other.dead && sh.kills === kills0 + 2, 'and its kill is not credited to the player');
  // A thrown saber still cutting on its way back after the thrower died.
  const cut = unit(rebel, 40, 1);
  cut.health = 1;
  const saber = { from: me, w: { proj: me.weapon.proj }, damage: 0, x: 40, y: 0, z: 0, cuts: [cut] };
  me.dead = false;
  sh.body = me;
  world.onShot(saber);
  me.dead = true;
  sh.body = null;
  world.flyShot(saber, 1 / 30);
  assert(cut.dead && sh.kills === kills0 + 3, 'a saber cut in flight scores for the thrower');
  assert.equal(sh.ledger.get('me').kills, 3);
  // The new body after respawn: an assist left from the old life still counts when the old life's rocket lands.
  me.dead = false;
  sh.body = me;
}

// A peer's rocket fired from a vehicle he has since left still credits him.
{
  const credits = [];
  sh.game.shooterNet = { credit: (p, m) => credits.push([p, m.c]) };
  const car = unit(trooper, -60, 0, 400);
  car.remote = { peer: 5 };
  const target = unit(rebel, 60, 1);
  target.health = 1;
  const rocket = { from: car, w: { proj: me.weapon.proj }, damage: 2, x: 60, y: 0, z: 2 };
  world.onShot(rocket);
  car.remote = null;
  world.shotEnds(rocket, target);
  assert(target.dead, 'the rocket killed');
  assert.deepEqual(credits, [[5, 'kill']], 'the peer who fired it gets the kill');
  // The seat changes hands while the rocket flies: the peer fired, got out, and the player took the vehicle. One kill,
  // the peer's; none for the player.
  credits.length = 0;
  const kills0 = sh.kills,
    target2 = unit(rebel, 70, 1);
  target2.health = 1;
  car.remote = { peer: 5 };
  const rocket2 = { ...rocket, own: undefined, peer: undefined, x: 70 };
  world.onShot(rocket2);
  car.remote = null;
  sh.rideQ = car.squad;
  world.shotEnds(rocket2, target2);
  assert(target2.dead && sh.kills === kills0, 'the player who climbed in later is not credited');
  assert.deepEqual(credits, [[5, 'kill']], 'the peer is, once');
  // And the other way round: the player fired, got out, and a peer climbed in.
  credits.length = 0;
  const target3 = unit(rebel, 80, 1);
  target3.health = 1;
  const rocket3 = { ...rocket, own: undefined, peer: undefined, x: 80 };
  world.onShot(rocket3);
  assert(rocket3.own, 'fired from the player’s seat');
  sh.rideQ = null;
  car.remote = { peer: 6 };
  world.shotEnds(rocket3, target3);
  assert(target3.dead && sh.kills === kills0 + 1, 'the player gets the kill');
  assert.deepEqual(credits, [], 'and the peer now in the seat does not');
  car.remote = null;
  sh.game.shooterNet = null;
}

// Bugs 28, 29, 31: the settings overlay owns the keyboard and the pad; a lightsaber guard is no aim.
{
  const handlers = {},
    canvas = { requestPointerLock() {} },
    doc = { pointerLockElement: null, addEventListener() {}, exitPointerLock() {} };
  globalThis.document = doc;
  Object.assign(sh.game, {
    listen: (ev, fn) => (handlers[ev] = fn),
    renderer: { domElement: canvas },
    life: { signal: null },
    menus: { open: false }
  });
  Object.assign(sh, {
    keys: new Set(),
    padWas: [],
    padMove: { f: 0, s: 0, run: false },
    padOn: true,
    introUntil: 0,
    yaw: 0,
    pitch: 0,
    kickDebt: 0,
    scoreEl: { style: { display: 'none' } },
    bigMap: { style: { display: 'none' } },
    panel: { style: { display: 'none' } },
    setEl: { style: { display: 'none' } },
    waves: { inRoom: () => false }
  });
  sh.input();
  const key = (code, target = canvas, repeat = false) => {
    const e = {
      type: 'keydown',
      code,
      target,
      repeat,
      stopped: false,
      stopImmediatePropagation() {
        this.stopped = true;
      },
      preventDefault() {}
    };
    handlers.keydown(e);
    return e;
  };
  // Escape with the overlay open closes it, and the game menu (a later listener) never sees it.
  sh.keys.add('KeyW');
  sh.openSettings();
  assert(!sh.keys.size, 'opening the settings lets go of held keys');
  let e = key('Escape');
  assert(sh.setEl.style.display === 'none' && e.stopped, 'Escape closes the settings and stops there');
  // The settings key closes it even when a slider has focus.
  sh.openSettings();
  e = key('KeyO', { tagName: 'INPUT' });
  assert(sh.setEl.style.display === 'none' && e.stopped, 'O closes the settings from a focused slider');
  // Holding O: the first press opens it, the key's auto-repeat does not shut it again.
  key('KeyO');
  assert.equal(sh.setEl.style.display, 'flex', 'O opens the settings');
  e = key('KeyO', canvas, true);
  assert.equal(sh.setEl.style.display, 'flex', 'a held O does not close them again');
  sh.closeSettings();
  // Any other key stays with the overlay.
  sh.openSettings();
  e = key('KeyW');
  assert(sh.setEl.style.display === 'flex' && e.stopped && !sh.keys.has('KeyW'), 'other keys do not reach the soldier');
  sh.closeSettings();
  // Closed: Escape is the game's again (the menu).
  e = key('Escape');
  assert(!e.stopped, 'with the settings closed Escape goes on to the game menu');

  // The pad: stick forward walks; with the overlay open the stick lets go, A does not deploy, B closes.
  let pad = {
    connected: true,
    mapping: 'standard',
    axes: [0, -1, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }))
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => [pad] } });
  const press = (i, on = true) => (pad.buttons[i] = { pressed: on, value: on ? 1 : 0 });
  sh.gamepad(1 / 60);
  assert.equal(sh.padMove.f, 1, 'the stick walks');
  sh.openSettings();
  sh.gamepad(1 / 60);
  assert.equal(sh.padMove.f, 0, 'the overlay stops the walk (no frozen stick)');
  press(1);
  sh.gamepad(1 / 60);
  assert.equal(sh.setEl.style.display, 'none', 'B closes the settings');
  assert(!sh.crouched, 'and does not crouch on the same press');
  press(1, false);
  let deployed = 0;
  sh.deploy = () => deployed++;
  sh.state = 'deploy';
  sh.openSettings();
  press(0);
  sh.gamepad(1 / 60);
  assert.equal(deployed, 0, 'A does not deploy behind the overlay');
  press(0, false);
  press(9);
  sh.gamepad(1 / 60);
  assert.equal(sh.setEl.style.display, 'none', 'Menu closes the settings');
  press(9, false);
  sh.gamepad(1 / 60);
  press(0);
  sh.gamepad(1 / 60);
  assert.equal(deployed, 1, 'and A deploys again once it is closed');
  press(0, false);
  sh.state = 'alive';

  // Look speed: a lightsaber guard keeps full speed and no focus blur; the scope slows pad and mouse alike.
  Object.assign(sh, { zoom: true, melee: true, role: 'trooper' });
  assert(!sh.aiming() && sh.aimSens() === 1 && sh.aimSens(true) === 1, 'a lightsaber guard is not aiming');
  doc.pointerLockElement = canvas;
  handlers.mousemove({ movementX: 100, movementY: 0, stopImmediatePropagation() {} });
  const guardYaw = -sh.yaw;
  sh.melee = false;
  sh.yaw = 0;
  handlers.mousemove({ movementX: 100, movementY: 0, stopImmediatePropagation() {} });
  const adsYaw = -sh.yaw;
  assert(Math.abs(adsYaw / guardYaw - 0.45) < 1e-9, 'aiming a gun slows the mouse, the guard does not: ' + adsYaw / guardYaw);
  sh.yaw = 0;
  const ads = [sh.aimSens(), sh.aimSens(true)];
  sh.role = 'scout';
  const scope = [sh.aimSens(), sh.aimSens(true)];
  assert(Math.abs(scope[0] - 0.18) < 1e-9, 'the mouse scope keeps its speed: ' + scope[0]);
  assert(
    Math.abs(scope[1] / scope[0] - ads[1] / ads[0]) < 1e-9,
    'the pad scope is as slow, relative to its aim, as the mouse scope: ' + scope
  );
  Object.assign(sh, { zoom: false, role: 'trooper' });
  doc.pointerLockElement = null;
}

// Bug 19 and the ticket HUD: each side measured against its own start, the bleed shown, the last stand called.
{
  const fake = () => ({
    style: {},
    className: '',
    textContent: '',
    title: '',
    kids: [],
    append(...k) {
      this.kids.push(...k);
    },
    appendChild(k) {
      this.kids.push(k);
    },
    replaceChildren(...k) {
      this.kids = k;
    }
  });
  globalThis.document.createElement = fake;
  sh.ticketEl = fake();
  sh.lowWarned = [];
  sh.ticketStart = 160;
  // Conquest: the attacker brought 30 lives, the defender 160 (conquestSetup records each side's own start).
  sh.tickets = [30, 160];
  sh.ticketStarts = [30, 160];
  said.length = 0;
  sh.warnLow();
  assert.deepEqual(said, [], 'a small attacker at its own full strength is not "running low"');
  sh.tickets[0] = 6;
  sh.warnLow();
  assert.deepEqual(said, [['Our reinforcements are running low', 'bad']], 'it warns at 20% of its own start');
  sh.tickets[1] = 32;
  sh.warnLow();
  assert.equal(said.length, 2, 'and the defender at 20% of its 160');
  sh.tickets[1] = 33;
  sh.lowWarned = [];
  said.length = 0;
  sh.warnLow();
  assert.deepEqual(said, [['Our reinforcements are running low', 'bad']], 'the defender above its own 20% is quiet');
  // Without conquest every side starts from ticketStart.
  sh.ticketStarts = null;
  assert.equal(sh.startOf(0), 160);

  // The drain indicator follows the bleed rule: side 1 holds two of three open posts, so side 0 bleeds.
  sh.tickets = [100, 100];
  sh.ticketStarts = [100, 100];
  world.points = [
    { x: 0, y: 0, side: 1, taker: -1, progress: 0, reinforce: true, sight: 250 },
    { x: 500, y: 0, side: 1, taker: -1, progress: 0, reinforce: true, sight: 250 },
    { x: 900, y: 0, side: 0, taker: -1, progress: 0, reinforce: true, sight: 250 },
    { x: 2000, y: 0, side: 0, taker: -1, progress: 0, locked: true }
  ];
  let rows = sh.flow.ticketRows();
  assert.deepEqual(
    rows.map(r => [r.label, r.drain, r.mine]),
    [
      ['Empire', true, true],
      ['Rebels', false, false]
    ],
    'the side losing the posts is shown draining'
  );
  const before = sh.tickets.slice();
  sh.bleed();
  assert.deepEqual(
    sh.tickets.map((t, i) => t < before[i]),
    rows.map(r => r.drain),
    'exactly the sides the bleed takes from'
  );
  world.points[0].side = -1;
  assert(!sh.flow.ticketRows().some(r => r.drain), 'one post each and one neutral drains no one');
  // Bars, low and last stand.
  sh.tickets = [15, 0];
  rows = sh.flow.ticketRows();
  assert(Math.abs(rows[0].frac - 0.15) < 1e-9 && rows[0].low && !rows[0].stand, 'bar fill and low mark against the own start');
  assert(rows[1].stand && rows[1].frac === 0 && !rows[1].low && !rows[1].drain, 'out of tickets is a last stand');
  said.length = banners.length = 0;
  sh.flow.tickets();
  sh.flow.tickets();
  assert.deepEqual(said, [['Rebels has no reinforcements left - finish them', 'good']], 'the enemy last stand is called once');
  const tk = sh.ticketEl.kids;
  assert(
    tk.length === 2 && /\bstand\b/.test(tk[1].className) && /\blow\b/.test(tk[0].className) && /\bmine\b/.test(tk[0].className),
    'the bar shows it'
  );
  assert.equal(tk[1].kids[0].kids[1].textContent, 'LAST STAND');
  assert.equal(tk[0].kids[1].kids[0].style.width, '15.0%');
  // A ticket spent changes the row in place, so the bar's width slides and the blink keeps its beat.
  const fill0 = tk[0].kids[1].kids[0];
  sh.tickets[0] = 14;
  sh.flow.tickets();
  assert(sh.ticketEl.kids[0] === tk[0] && tk[0].kids[1].kids[0] === fill0, 'the same row and bar, not new ones');
  assert.equal(fill0.style.width, '14.0%');
  assert.equal(tk[0].kids[0].kids[1].textContent, '14');
  sh.tickets[0] = 0;
  sh.flow.tickets();
  assert.deepEqual(banners, ['LAST STAND'], 'our own last stand gets the banner');
  assert.equal(said.at(-1)[1], 'bad');
  world.points = [];
  sh.tickets = null;
  sh.ticketEl = null;
}

// Bug 32 and the radar's spotting rule: an enemy shows only when the side sees it or it just fired, never cloaked.
{
  const { SPOT } = await import('../public/js/game/shooterhud.js');
  for (const u of world.units) u.dead = true;
  world.units = [];
  world.time = 100;
  const at = unit(trooper, 0, 0),
    buddy = unit(trooper, 1000, 0),
    nearMe = unit(rebel, 100, 1),
    nearBuddy = unit(rebel, 1150, 1),
    far = unit(rebel, 600, 1),
    cloaked = unit(rebel, 50, 1),
    fogged = unit(rebel, 60, 1),
    loud = unit(rebel, -700, 1),
    byPost = unit(rebel, 5100, 1);
  sh.body = at;
  at.sight = buddy.sight = 150;
  far.y = 300;
  loud.y = 300;
  cloaked.cloaked = true;
  fogged.seen = false;
  world.points = [{ x: 5000, y: 0, side: 0, taker: -1, progress: 0, reinforce: true, sight: 250 }];
  world.onShot({ from: loud, w: { proj: loud.weapon.proj }, damage: 0, x: 0, y: 0, z: 0 });
  const F = sh.flow;
  assert(F.shows(at) && F.shows(buddy), 'allies always show');
  assert(F.shows(nearMe), 'an enemy within the player’s sight shows');
  assert(F.shows(nearBuddy), 'and one a team-mate sees');
  assert(F.shows(byPost), 'and one next to a post the side holds');
  assert(!F.shows(far), 'an enemy no one on the side sees does not');
  assert(!F.shows(cloaked), 'a cloaked enemy never shows, even close by');
  assert(!F.shows(fogged), 'one the fog hides does not');
  assert(F.shows(loud), 'one that just fired does, wherever it is');
  world.time += SPOT.loud + 0.01;
  assert(!F.shows(loud), 'until a few seconds after its last shot');
  // Sight is worked out a few times a second, not per call.
  far.y = 0;
  far.x = 120;
  assert(!F.shows(far), 'within the same beat the old picture holds');
  world.time += SPOT.every;
  assert(F.shows(far), 'and the next beat sees it come close');
  buddy.dead = true;
  world.time += SPOT.every;
  assert(!F.shows(nearBuddy), 'a dead team-mate sees nothing');

  // The radar draws exactly what shows (drawRadar, with a recording canvas).
  const dots = [];
  const ctx = new Proxy(
    {},
    {
      get: (t, k) => (k in t ? t[k] : (...a) => k === 'arc' && dots.push([t.fillStyle, a[0], a[1]])),
      set: (t, k, v) => ((t[k] = v), true)
    }
  );
  Object.assign(sh, { radar: { getContext: () => ctx }, teams: [], yaw: 0, groundImage: () => null });
  sh.drawRadar(at);
  const red = dots.filter(d => d[0] === '#ff5040').length;
  assert.equal(red, 2, 'two red dots: the enemy near the player and the one that came close (' + red + ')');
  world.onShot({ from: loud, w: { proj: loud.weapon.proj }, damage: 0, x: 0, y: 0, z: 0 });
  dots.length = 0;
  sh.drawRadar(at);
  assert.equal(dots.filter(d => d[0] === '#ff5040').length, 3, 'a shot puts the shooter on the radar');

  // Fog off: an enemy building shows wherever it is, like the open map; cloaked ones still do not.
  const base = unit(rebel, 4000, 1);
  base.structure = true;
  base.y = 3000;
  assert(F.shows(base), 'an enemy building shows with the fog off');
  base.cloaked = true;
  assert(!F.shows(base), 'unless it is cloaked');
  base.cloaked = false;
  // Fog on: the game's own answer for the player's side stands (reveals, pings, buildings once seen, the linger),
  // whatever the circles say; a recent shot still puts a unit on the radar.
  world.viewSide = 0;
  far.x = 3000;
  far.seen = true;
  nearMe.seen = false;
  base.seen = true;
  world.time += SPOT.every;
  assert(F.shows(far), 'an enemy the fog shows (a reveal) shows, though no one is near');
  assert(!F.shows(nearMe), 'one the fog hides does not, though it is close');
  assert(F.shows(base), 'a building seen once stays');
  base.seen = false;
  assert(!F.shows(base), 'a building never seen is not shown');
  far.cloaked = true;
  assert(!F.shows(far), 'cloaked is never shown');
  far.cloaked = false;
  loud.seen = false;
  world.onShot({ from: loud, w: { proj: loud.weapon.proj }, damage: 0, x: 0, y: 0, z: 0 });
  assert(F.shows(loud), 'a shot in the fog still shows the shooter');
  world.viewSide = undefined;
  world.points = [];
}

// Improvement 13: command post markers pinned to the screen edge, with distance and an under-attack state.
{
  const THREE = await import('three');
  const { pinToEdge, POSTS } = await import('../public/js/game/shooterhud.js');
  // Edge pinning: along the direction from the centre, on the rectangle inset by the pad.
  let e = pinToEdge(1, 0, 1000, 600, 40);
  assert.deepEqual([e.x, e.y, e.a + 0], [960, 300, 0], 'straight right sits on the right edge');
  e = pinToEdge(0, -5, 1000, 600, 40);
  assert(e.x === 500 && e.y === 560 && Math.abs(e.a - Math.PI / 2) < 1e-9, 'straight down sits on the bottom edge, pointing down');
  e = pinToEdge(-3, 3, 1000, 600, 40);
  assert(Math.abs(e.y - 40) < 1e-9 && Math.abs(e.x - 240) < 1e-9, 'up-left meets the top edge first: ' + e.x + ',' + e.y);
  e = pinToEdge(0, 0, 1000, 600, 40);
  assert(e.y === 560, 'no direction at all (straight behind) goes to the bottom');

  // The markers themselves, drawn by a real camera at the origin looking along +x.
  const cam = new THREE.PerspectiveCamera(70, 1000 / 600, 1, 20000);
  cam.up.set(0, 0, 1);
  cam.position.set(0, 0, 70);
  cam.lookAt(1000, 0, 70);
  cam.updateMatrixWorld();
  world.terrain = { size: 2, heights: new Float32Array(4), padTop: null };
  world.points = [
    { x: 800, y: 0, z: 0, side: 0, taker: -1, progress: 0, reinforce: true },
    { x: -800, y: 0, z: 0, side: 0, taker: 1, progress: 0.4, reinforce: true },
    { x: 0, y: 800, z: 0, side: 1, taker: -1, progress: 0, reinforce: true },
    { x: 60, y: 0, z: 0, side: 0, taker: -1, progress: 0, reinforce: true }
  ];
  sh.letters = new Map();
  const texts = [];
  const ctx = new Proxy(
    {},
    {
      get: (t, k) => (k in t ? t[k] : (...a) => k === 'fillText' && texts.push({ s: a[0], x: a[1], y: a[2], col: t.fillStyle })),
      set: (t, k, v) => ((t[k] = v), true)
    }
  );
  said.length = 0;
  sh.flow.posts(ctx, cam, 1000, 600, 1);
  const at = L => texts.find(t => t.s === L);
  const A = at('A'),
    B = at('B'),
    C = at('C');
  assert(A && Math.abs(A.x - 500) < 1 && Math.abs(A.y - 300) < 2, 'a post ahead is drawn where it is, at eye height: ' + JSON.stringify(A));
  assert(B && Math.abs(B.y - (600 - POSTS.edge)) < 2, 'a post behind is pinned to the bottom edge: ' + JSON.stringify(B));
  assert(
    C && Math.abs(C.x - POSTS.edge) < 2 && Math.abs(C.y - 300) < 30,
    'a post to the left is pinned to the left edge: ' + JSON.stringify(C)
  );
  assert(!at('D'), 'the post the player stands on is left to the capture panel');
  assert(
    texts.some(t => t.s === '100 m') && texts.some(t => t.s === '100 m' && Math.abs(t.x - B.x) < 1),
    'distances are shown, pinned ones too'
  );
  const warn = texts.filter(t => t.s === 'UNDER ATTACK');
  assert(warn.length === 1 && Math.abs(warn[0].x - B.x) < 1, 'our post being taken reads UNDER ATTACK');
  assert.deepEqual(said, [['Command post B is under attack', 'bad']], 'and is called out');
  sh.flow.posts(ctx, cam, 1000, 600, 1);
  assert.equal(said.length, 1, 'once, not every frame');
  world.points[1].taker = -1;
  sh.flow.posts(ctx, cam, 1000, 600, 1);
  world.points[1].taker = -2;
  sh.flow.posts(ctx, cam, 1000, 600, 1);
  assert.equal(said.length, 1, 'a fight for the same post moments later is not called again');
  world.points[2].taker = 0;
  texts.length = 0;
  sh.flow.posts(ctx, cam, 1000, 600, 1);
  assert.equal(texts.filter(t => t.s === 'UNDER ATTACK').length, 1, 'taking an enemy post is no alarm');

  // Bug 33: flash tips move under the capture panel while it shows.
  sh.tip = { style: { top: '86px' } };
  sh.cap = { offsetTop: 92, offsetHeight: 40 };
  sh.flow.tipBelow(true);
  assert.equal(sh.tip.style.top, '138px', 'the tip sits under the capture panel');
  sh.flow.tipBelow(false);
  assert.equal(sh.tip.style.top, '86px', 'and goes back when it hides');
  world.points = [];
}

console.log(
  'PASS: shooter hud - owner-tagged grenades, rockets and thrown sabers through seat changes and the host relay, settings keys and pad, aim look speed, ticket starts per side, drain and last stand, radar spotting with and without fog and cloaks, edge-pinned posts under attack, tips under the capture panel'
);
process.exit(0);
