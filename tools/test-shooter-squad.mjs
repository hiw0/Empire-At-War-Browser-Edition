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
const { SquadOrders, ORDERS, GATHER } = await import('../public/js/game/squadorders.js');
const { ACTIONS, keysOf } = await import('../public/js/game/keybinds.js');

const trooper = db.type('Imperial_Stormtrooper') || db.type('Stormtrooper');
assert(trooper);

const world = Object.assign(Object.create(LandWorld.prototype), {
  time: 0,
  wild: 3,
  shots: [],
  units: [],
  squads: [],
  points: [],
  team: [0, 1, 2, 3],
  factions: [],
  mods: [],
  shields: [],
  fowOn: false
});
world.isOpen = () => true;
world.nearestOpen = (x, y) => ({ x, y });
world.route = () => null;
// what a lead can walk to; open everywhere unless a test says otherwise
let reach = () => true;
world.reaches = (...a) => reach(...a);

const unit = (x, y, side, o = {}) => {
  const u = {
    type: trooper,
    x,
    y,
    z: 0,
    side,
    heading: 0,
    foot: true,
    kind: 'INFANTRY',
    dead: false,
    hitRadius: 2,
    path: [],
    speed: 30,
    need: 1,
    health: 100,
    maxHealth: 100,
    range: 200,
    ...o
  };
  u.squad = { members: [u], side, native: false };
  world.units.push(u);
  world.squads.push(u.squad);
  return u;
};

const flashes = [];
const sh = Object.assign(Object.create(Shooter.prototype), {
  world,
  game: { players: [{}, { human: true }, {}], factions: ['A', 'B'] },
  me: 1,
  state: 'alive',
  body: null,
  yaw: 0,
  aim: { x: 0, y: 0, z: 0 },
  aimOf: new Map(),
  supp: new Map(),
  bots: new Map(),
  los: new Map(),
  armorKill: new Map(),
  teams: [],
  teamOf: new Map(),
  teamN: 0,
  vstate: new Map(),
  letters: new Map(),
  remotes: new Map()
});
sh.orders = new SquadOrders(sh);
sh.flash = t => flashes.push(t);
sh.home = () => null;
sh.sees = () => true;
// marches go straight to the goal here: no terrain or path grid
sh.boundTo = (L, x, y) => ({ x, y });
const sent = [];
sh.send = (sq, x, y) => (sent.push({ u: sq.members[0], x, y }), true);
world.shooter = sh;
const said = () => flashes[flashes.length - 1] || '';

// a fireteam of n bots of a side, around (x, y)
const team = (x, y, n = 4, side = 1) => {
  const mates = [];
  for (let i = 0; i < n; i++) mates.push(unit(x + i * 6, y, side));
  const T = {
    side,
    lead: mates[0],
    mates,
    post: null,
    role: '',
    prey: null,
    spot: null,
    moveAt: 0,
    swapAt: 0,
    phase: 0,
    n: ++sh.teamN,
    fails: 0,
    avoid: null,
    sx: x,
    sy: y,
    sAt: world.time,
    pushFoe: 0
  };
  sh.teams.push(T);
  for (const m of mates) sh.teamOf.set(m, T);
  return T;
};
const moveTeam = (T, x, y) => T.mates.forEach((m, i) => ((m.x = x + i * 6), (m.y = y)));
const reset = () => {
  world.units.length = 0;
  world.squads.length = 0;
  world.points.length = 0;
  sh.teams.length = 0;
  sh.teamOf.clear();
  sh.letters.clear();
  sh.orders = new SquadOrders(sh);
  flashes.length = 0;
  sent.length = 0;
  reach = () => true;
  delete sh.game.map;
};

// --- keys ---------------------------------------------------------------------------------------------
const ids = ['SHOOTER_SQUAD_FOLLOW', 'SHOOTER_SQUAD_HOLD', 'SHOOTER_SQUAD_POST', 'SHOOTER_SQUAD_FREE'];
for (const id of ids) {
  const a = ACTIONS.find(a => a.id === id);
  assert(a && a.page === 5 && a.extra && /^Battlefront: /.test(a.label), id + ' sits in the Battlefront controls');
  assert(keysOf(id).length === 1, id + ' has a default key');
}
// the shooter reads these while a soldier is on the field; none of them may share a default key with an order
const live = ACTIONS.filter(a => /^SHOOTER_/.test(a.id) && !ids.includes(a.id)).concat(
  ACTIONS.filter(a => /^(DIRECT_VIEW|ABILITY_\d|SCROLL_\w+)$/.test(a.id))
);
for (const id of ids) for (const a of live) assert(!a.keys.some(k => keysOf(id).includes(k)), `${id} does not clash with ${a.id}`);
const cells = ACTIONS.filter(a => a.page === 5 && a.extra).map(a => a.extra.col + ':' + a.extra.row);
assert.equal(new Set(cells).size, cells.length, 'each control has its own row and column on the Other page');

// --- leading and following -------------------------------------------------------------------------
const me = unit(0, 0, 1);
sh.body = me;
const near = team(300, 0),
  far = team(2500, 0),
  foeTeam = team(100, 0, 4, 0);
sh.orders.give('follow');
assert.equal(sh.orders.own.get('me'), near, 'the nearest fireteam of the side becomes the squad');
assert.equal(near.cmd, 'me');
assert.equal(near.role, 'follow');
assert.notEqual(foeTeam.cmd, 'me', 'an enemy team is never picked');
assert.match(said(), /Squad \d+, follow me/);
const g = sh.goalOf(near);
assert(Math.abs(g.x + ORDERS.back) < 1e-6 && Math.abs(g.y) < 1e-6, 'the squad heads for a spot behind the player');
sh.directSide(1);
assert.equal(near.role, 'follow', 'the director leaves a squad on an order alone');
assert.equal(far.role === 'follow', false);
sent.length = 0;
near.moveAt = 0;
sh.march();
assert(
  sent.some(s => s.u === near.lead && Math.hypot(s.x + ORDERS.back, s.y) < 1),
  'the march sends the lead to the player'
);
me.x = 200;
me.y = 100;
me.heading = Math.PI / 2;
const g2 = sh.goalOf(near);
assert(Math.abs(g2.x - 200) < 1e-6 && Math.abs(g2.y - (100 - ORDERS.back)) < 1e-6, 'the follow spot moves with the player');
// once there, a moving leader keeps the squad walking: it re-sends every round, not only when the old goal is far
moveTeam(near, 200, 60);
near.lead.path = [{ x: 200, y: 60 }];
me.x = 260;
near.moveAt = 0;
sent.length = 0;
sh.march();
assert(
  sent.some(s => s.u === near.lead),
  'a following lead walking to an old spot is sent on to the new one'
);
near.lead.path = [];

// the player's squad keeps its last man rather than merging him into another team
for (const m of near.mates.slice(1)) {
  m.dead = true;
  sh.teamOf.delete(m);
}
const other = team(260, 40, 2);
sh.isBot = sq => sq.members[0] !== sh.body && !sq.members[0].dead;
sh.organize();
assert.equal(sh.teamOf.get(near.lead), near, 'a lone squad leader stays in the player squad');
assert(sh.teams.includes(near) && near.mates.length === 1);
assert.equal(other.mates.length, 2);
delete sh.isBot;
reset();

// --- hold, posts, release ----------------------------------------------------------------------------
const me2 = unit(0, 0, 1);
sh.body = me2;
const S = team(150, 0),
  helper = team(-200, 0);
const B = { x: 1000, y: 0, radius: 100, side: 0, taker: -1, reinforce: true },
  C = { x: 0, y: -900, radius: 100, side: 1, taker: -1, reinforce: true },
  D = { x: 0, y: 1500, radius: 100, side: 0, taker: -1, reinforce: true };
world.points.push(B, C, D);
sh.orders.give('hold');
assert.equal(S.role, 'hold');
assert.deepEqual(sh.goalOf(S), { x: 0, y: 0 }, 'hold is where the player stood');
me2.x = 500;
assert.deepEqual(sh.goalOf(S), { x: 0, y: 0 }, 'and stays there when he walks off');
sh.directSide(1);
assert.equal(S.role, 'hold', 'the director leaves a holding squad alone');

// the post under the crosshair: aim point in its ring, or the post nearest the line of sight
sh.yaw = 0;
sh.aim = { x: 520, y: 0, z: 0 };
assert.equal(sh.orders.aimedPost(), B, 'looking along the ground at B picks B');
sh.yaw = Math.PI;
assert.equal(sh.orders.aimedPost(), null, 'looking away from every post picks none');
sh.aim = { x: 30, y: -880, z: 0 };
assert.equal(sh.orders.aimedPost(), C, 'the aim point inside a ring picks that post');
sh.yaw = 0;
sh.aim = { x: 520, y: 0, z: 0 };
assert.equal(sh.orders.key({ code: 'KeyY' }), true, 'the post key is taken');
assert.equal(S.role, 'attack', 'an enemy post is to be taken');
assert.equal(S.post, B);
assert.match(said(), /take post A/);
sh.directSide(1);
assert.equal(S.post, B, 'the director leaves it to its post');
assert.equal(helper.post, D, 'and a pinned squad fills the one team the director wanted at B, so the free one goes on to D');
sh.yaw = -Math.PI / 2;
me2.x = 0;
sh.aim = { x: 0, y: -400, z: 0 };
sh.orders.key({ code: 'KeyY' });
assert.equal(S.role, 'defend', 'an own post is to be guarded');
assert.equal(S.post, C);
sh.orders.key({ code: 'KeyN' });
assert.equal(S.pin, null, 'release drops the order');
assert.equal(S.cmd, 'me', 'but the player still leads the squad');
assert.match(said(), /carry on/);
sh.directSide(1);
assert.notEqual(S.role, '', 'the director gives a released squad a task again');

// taking the post finishes the order; the director takes the squad back
sh.yaw = 0;
me2.x = 0;
sh.aim = { x: 950, y: 0, z: 0 };
sh.orders.key({ code: 'KeyY' });
assert.equal(S.pin.kind, 'attack');
B.side = 1;
B.taker = -1;
sh.orders.step();
assert.equal(S.pin, null, 'a taken post ends the attack order');
assert.match(said(), /took post A/);
B.side = 0;

// a task the march gave up on is tried again, then reported and dropped
sh.orders.give('point', B);
sh.giveUp(S);
sh.orders.step();
assert.equal(S.role, 'attack', 'the first give-up is answered by trying again');
assert.equal(S.post, B);
sh.giveUp(S);
sh.orders.step();
assert.equal(S.pin, null, 'the second drops the order');
assert.match(said(), /cannot get to post A/);
// only give-ups in a row count: a squad that got going again after the first starts over
sh.orders.give('follow');
sh.giveUp(S);
sh.orders.step();
assert.equal(S.pin.fails, 1);
moveTeam(S, S.lead.x + ORDERS.progress + 50, 0);
sh.orders.step();
assert.equal(S.pin.fails, 0, 'a squad on the move again has its give-ups forgotten');
sh.giveUp(S);
sh.orders.step();
assert.equal(S.pin?.kind, 'follow', 'so a later give-up is tried again, not the end of the order');
moveTeam(S, 150, 0);
sh.orders.order('me', 'free');

// a guarded post that falls is retaken
sh.orders.give('point', C);
assert.equal(S.pin.kind, 'defend');
C.side = 0;
sh.orders.step();
assert.equal(S.pin.kind, 'attack', 'the squad goes to take back the post it guarded');
assert.equal(S.role, 'attack');
assert.match(said(), /fell: retake it/);
C.side = 1;
sh.orders.step();
assert.equal(S.pin, null, 'and is done once it is back');

// following ends when the leader falls; the squad goes back to its side's plan
sh.orders.give('follow');
me2.dead = true;
sh.orders.step();
assert.equal(S.pin, null, 'a follow order lapses with the player');
assert.match(said(), /on its own/);
sh.orders.give('follow');
assert.match(said(), /Deploy first/, 'a dead player cannot give orders');
me2.dead = false;

// a squad wiped out is reported; the next order takes the nearest team again
sh.orders.give('hold');
for (const m of S.mates) m.dead = true;
sh.teams.splice(sh.teams.indexOf(S), 1);
sh.orders.step();
assert.equal(sh.orders.own.get('me'), undefined);
assert.match(said(), /is down/);
sh.orders.give('follow');
assert.equal(sh.orders.own.get('me'), helper, 'the next order takes the nearest free team');
// nothing near: the player is told so
reset();
sh.body = unit(0, 0, 1);
team(5000, 0);
sh.orders.give('follow');
assert.match(said(), /No fireteam/);

// a squad spawn spot makes that team the player's squad
reset();
sh.body = unit(0, 0, 1);
const spawnT = team(40, 0);
sh.from = { squad: spawnT };
sh.orders.possessed();
assert.equal(sh.orders.own.get('me'), spawnT, 'spawning with a fireteam leads it');
// a squad spot left picked while the player takes a tank or a hero far off does not hand him that team
const farT = team(1400, 0);
sh.from = { squad: farT };
sh.orders.possessed();
assert.equal(sh.orders.own.get('me'), spawnT, 'a body away from the picked squad does not lead it');
assert.equal(farT.cmd, undefined);
sh.from = null;

// HUD line and its order hint
const V = sh.orders.viewOf();
assert.match(sh.orders.line(V), new RegExp(`^Squad ${spawnT.n} \\(4\\): own plan`));
sh.orders.give('hold');
assert.match(sh.orders.line(sh.orders.viewOf()), /holding position/);

// --- multiplayer: a client's orders go to the host, which runs the squad and sends it back --------------
reset();
const msgs = [];
const host = { role: 'host', peers: new Set([7]), session: { send: (to, m) => msgs.push({ to, m }) }, ids: new Map(), next: 1 };
host.idOf = u => host.ids.get(u) || (host.ids.set(u, host.next++), host.ids.get(u));
sh.game.shooterNet = host;
sh.game.players = [{}, { human: true, peer: 7 }, {}];
const peerBody = unit(0, 0, 1);
sh.remotes.set(7, peerBody);
sh.body = null;
const PT = team(100, 0);
world.points.push(B);
B.side = 0;
sh.orders.remote(7, { k: 'sh-sq', o: 'follow', p: -1 });
assert.equal(PT.cmd, 7, "the peer's order takes the team nearest the peer's soldier");
assert.equal(PT.role, 'follow');
const rec = msgs.find(x => x.to === 7 && x.m.k === 'sh-sq')?.m;
assert(rec && rec.n === PT.n && rec.o === 'follow' && rec.m.length === 4, 'the host tells the peer its squad');
assert.equal(rec.m[0], host.idOf(PT.lead), 'lead first');
assert(
  msgs.some(x => x.to === 7 && x.m.k === 'sh-why' && /follow me/.test(x.m.t)),
  'and confirms the order on the peer screen'
);
const g3 = sh.goalOf(PT);
assert(Math.abs(g3.x + ORDERS.back) < 1e-6, 'the squad follows the peer soldier');
msgs.length = 0;
sh.orders.remote(7, { k: 'sh-sq', o: 'point', p: 0 });
assert.equal(PT.role, 'follow', 'orders closer together than the spam gap are dropped');
world.time += 1;
sh.orders.remote(7, { k: 'sh-sq', o: 'nonsense', p: 0 });
assert.equal(PT.role, 'follow', 'an unknown order is ignored');
sh.orders.remote(7, { k: 'sh-sq', o: 'point', p: 99 });
assert.equal(PT.role, 'follow', 'a post that does not exist is refused');
world.time += 1;
sh.orders.remote(7, { k: 'sh-sq', o: 'hold', h: 1, x: 300, y: 40 });
assert.deepEqual(sh.goalOf(PT), { x: 300, y: 40 }, 'a spot picked on the map is held');
sh.game.map = { playMin: [-1000, -1000], playMax: [1000, 1000] };
world.time += 1;
sh.orders.remote(7, { k: 'sh-sq', o: 'hold', h: 1, x: 1e9, y: -1e9 });
assert.deepEqual(sh.goalOf(PT), { x: 1000, y: -1000 }, 'a spot off the play area is held at its edge');
delete sh.game.map;
world.time += 1;
sh.orders.remote(7, { k: 'sh-sq', o: 'point', p: 0 });
assert.equal(PT.post, B);
sh.orders.step();
const n0 = msgs.length;
sh.orders.step();
assert.equal(msgs.length, n0, 'an unchanged squad is not sent again');
host.peers.delete(7);
sh.orders.step();
assert.equal(PT.cmd, null, 'a peer who left frees his squad');
assert.equal(PT.pin, null);

// the client side: keys send to the host, the host's word draws the squad
const client = Object.assign(Object.create(Shooter.prototype), {
  world,
  game: { shooterNet: null, players: [] },
  me: 1,
  netClient: true,
  teams: [],
  letters: new Map(),
  body: unit(0, 0, 1),
  yaw: 0,
  aim: { x: 950, y: 0 }
});
client.orders = new SquadOrders(client);
client.flash = t => flashes.push(t);
const out = [],
  byId = new Map();
client.game.shooterNet = { role: 'client', session: { send: (to, m) => out.push({ to, m }) }, byId };
client.orders.key({ code: 'KeyZ' });
assert.deepEqual(
  out.pop(),
  { to: 0, m: { k: 'sh-sq', o: 'follow', p: -1, h: 0, x: 0, y: 0 } },
  'a client sends its follow order to the host'
);
client.orders.key({ code: 'KeyY' });
assert.deepEqual(out.pop().m, { k: 'sh-sq', o: 'point', p: 0, h: 0, x: 0, y: 0 }, 'and the post it aims at by its index');
const mates = [unit(10, 0, 1), unit(20, 0, 1)];
mates.forEach((u, i) => byId.set(i + 1, u));
client.orders.net({ k: 'sh-sq', n: 5, o: 'attack', r: 'attack', p: 0, x: 0, y: 0, m: [1, 2] });
const CV = client.orders.viewOf();
assert.equal(CV.lead, mates[0]);
assert.equal(CV.post, B);
assert.equal(client.orders.line(CV), 'Squad 5 (2): taking post A');
client.orders.net({ k: 'sh-sq', n: 0 });
assert.equal(client.orders.viewOf(), null, 'a squad the host says is gone is no longer drawn');

// a click on the big map: on a post it sends the squad there, elsewhere it holds that spot
client.mapCv = { width: 460 };
client.bigCv = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 920, height: 920 }), style: {} };
client.bigMap = { style: { display: 'flex' }, querySelector: () => null };
client.game.map = { playMin: [0, -1000], playMax: [2000, 1000] };
client.game.terrain = { size: 101 };
client.lock = () => {};
client.orders.picking = true;
const F = client.mapFrame(client.mapCv),
  click = (x, y) => ({ clientX: F.X(x) * 2, clientY: F.Y(y) * 2, stopPropagation() {}, preventDefault() {} });
client.orders.mapPick(click(1005, 8));
assert.equal(out.pop().m.p, 0, 'a click by a post picks it');
client.orders.picking = true;
client.orders.mapPick(click(600, -300));
const hm = out.pop().m;
assert.equal(hm.o, 'hold');
assert(
  hm.h === 1 && Math.abs(hm.x - 600) <= 1 && Math.abs(hm.y + 300) <= 1,
  'a click on open ground holds that spot: ' + JSON.stringify(hm)
);
// the dark margin beside a map that is not square is no spot to hold
client.game.map = { playMin: [0, -500], playMax: [2000, 500] };
client.orders.picking = true;
const nOut = out.length;
client.orders.mapPick({ clientX: 460, clientY: 4, stopPropagation() {}, preventDefault() {} });
assert.equal(out.length, nOut, 'a click in the margin of the map sends no order');
assert(client.orders.picking, 'and leaves the pick open');
client.orders.picking = false;
// the big map rings the squad and marks where it was sent
const drawn = [];
const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : (...a) => drawn.push([k, ...a])), set: (o, k, v) => ((o[k] = v), true) });
client.orders.net({ k: 'sh-sq', n: 5, o: 'attack', r: 'attack', p: 0, x: 0, y: 0, m: [1, 2] });
client.orders.drawMap(ctx, client.mapFrame(client.mapCv));
assert.equal(drawn.filter(d => d[0] === 'arc').length, 3, 'two squadmates and the post they were sent to');
client.orders.net({ k: 'sh-sq', n: 0 });
sh.game.shooterNet = null;
sh.game.players = [{}, { human: true }, {}];

// --- gathering before an assault on a strongly held post ------------------------------------------------
reset();
sh.body = null;
const P = { x: 0, y: 0, radius: 100, side: 0, taker: -1, reinforce: true };
world.points.push(P);
for (let i = 0; i < 6; i++) unit(-20 + i * 8, 10, 0);
const A1 = team(1500, 0),
  A2 = team(1500, 400);
sh.directSide(1);
assert.equal(A1.post, P);
assert.equal(A2.post, P, 'two teams are sent at a post six foes hold');
const R = sh.orders.assaults.get(1).get(P);
assert(R && !R.go, 'a strongly held post is gathered for');
const rally = sh.goalOf(A1);
assert(Math.abs(Math.hypot(rally.x, rally.y) - GATHER.dist) < 1, 'the teams meet out of its reach');
assert(rally.x > 0, 'on the side they come from');
assert.deepEqual(sh.goalOf(A2), rally, 'both at one rally spot');
moveTeam(A1, rally.x, rally.y);
world.time += 2;
sh.directSide(1);
assert(!R.go, 'the first team there waits for the second');
world.time += 5;
moveTeam(A2, rally.x, rally.y + 20);
sh.directSide(1);
assert(R.go, 'with both there they outnumber the defenders and go in');
const inPost = sh.goalOf(A1);
assert(Math.hypot(inPost.x, inPost.y) <= 100, 'now for the post itself');
moveTeam(A1, 60, 0);
moveTeam(A2, 60, 30);
world.time += GATHER.wait + 1;
sh.directSide(1);
assert(R.go, 'a wave fighting at the post in strength keeps going');
// the wave is cut down: one man of the first team is left at the post, the second team is still on its way
A1.mates.slice(1).forEach(m => (m.dead = true));
A2.mates.forEach(m => (m.dead = true));
const A3 = team(1500, -300);
world.time += 2;
sh.directSide(1);
assert.equal(A3.post, P);
assert(!R.go, 'a broken assault gathers again');
assert(Math.hypot(sh.goalOf(A3).x, sh.goalOf(A3).y) > 300, 'so the next team waits out of reach instead of walking in alone');
// the regathered wave leaves the man still at the post where he is
assert(Math.hypot(sh.goalOf(A1).x, sh.goalOf(A1).y) <= 100, 'a team already in the fight at the post is not called back out');
// teams coming from opposite sides each wait on their own side, out of reach, rather than one walking through the post
reset();
const O = { x: 0, y: 0, radius: 100, side: 0, taker: -1, reinforce: true };
world.points.push(O);
for (let i = 0; i < 6; i++) unit(-20 + i * 8, 10, 0);
const east = team(1500, 0),
  west = team(-1450, 0);
sh.directSide(1);
assert.equal(east.post, O);
assert.equal(west.post, O);
const ge = sh.goalOf(east),
  gw = sh.goalOf(west);
assert(ge.x > 300 && gw.x < -300, `each team gathers on its own side: ${ge.x}, ${gw.x}`);
moveTeam(east, ge.x, ge.y);
moveTeam(west, gw.x, gw.y);
world.time += 2;
sh.directSide(1);
assert(sh.orders.assaults.get(1).get(O).go, 'and they go in together once both are gathered');
// a wave still fighting on the way in at full strength is not broken
const RO = sh.orders.assaults.get(1).get(O);
moveTeam(east, 400, 0);
moveTeam(west, -400, 0);
world.time += GATHER.wait + 1;
sh.directSide(1);
assert(RO.go, 'eight men alive short of the post still press the assault');
assert(Math.hypot(sh.goalOf(east).x, sh.goalOf(east).y) <= 100);
// a team already inside the ring when the post turns strong keeps at it
reset();
const K = { x: 0, y: 0, radius: 100, side: 0, taker: -1, reinforce: true };
world.points.push(K);
unit(0, 30, 0);
unit(10, 30, 0);
const inT = team(1500, 0);
sh.directSide(1);
assert.equal(inT.post, K);
assert(!sh.orders.assaults.get(1)?.get(K), 'two foes are no reason to gather');
moveTeam(inT, 30, 0);
unit(220, 10, 0);
world.time += 2;
sh.directSide(1);
const RK = sh.orders.assaults.get(1).get(K);
assert(RK && RK.go, 'a third defender does not call back a team already at the post');
assert(Math.hypot(sh.goalOf(inT).x, sh.goalOf(inT).y) <= 100, 'it stays on the post');
// a rally the team cannot walk to (across a river, on a ledge) is passed over for one it can
reset();
const Rv = { x: 0, y: 0, radius: 100, side: 0, taker: -1, reinforce: true };
world.points.push(Rv);
for (let i = 0; i < 6; i++) unit(i * 8, 10, 0);
reach = (ax, ay, bx, by) => by > 100;
const cut = team(1500, 0);
sh.directSide(1);
const gc = sh.goalOf(cut);
assert(gc.y > 100 && Math.hypot(gc.x, gc.y) > 400, 'the rally moves round to ground the team can reach: ' + JSON.stringify(gc));
// and with nowhere to gather, the team goes in rather than stalling and giving the post up
reset();
const Rw = { x: 0, y: 0, radius: 100, side: 0, taker: -1, reinforce: true };
world.points.push(Rw);
for (let i = 0; i < 6; i++) unit(i * 8, 10, 0);
reach = () => false;
const stuck = team(1500, 0);
sh.directSide(1);
assert(sh.orders.assaults.get(1).get(Rw).go, 'no reachable rally: no gathering');
assert(Math.hypot(sh.goalOf(stuck).x, sh.goalOf(stuck).y) <= 100);
// a rally off the play area is not used
reset();
sh.game.map = { playMin: [-2000, -2000], playMax: [300, 2000] };
const Rm = { x: 0, y: 0, radius: 100, side: 0, taker: -1, reinforce: true };
world.points.push(Rm);
for (let i = 0; i < 6; i++) unit(i * 8, 10, 0);
const edge = team(293, 200); // straight out from the post would be off the map
sh.directSide(1);
const gm = sh.goalOf(edge);
assert(gm.x <= 300 && Math.hypot(gm.x, gm.y) > 400, 'the rally stays inside the play area: ' + JSON.stringify(gm));
delete sh.game.map;
// a lone team waits only so long
reset();
const Q = { x: 0, y: 0, radius: 100, side: 0, taker: -1, reinforce: true };
world.points.push(Q);
for (let i = 0; i < 3; i++) unit(i * 8, 10, 0);
const lone = team(1500, 0, 2);
sh.directSide(1);
const R2 = sh.orders.assaults.get(1).get(Q);
assert(R2 && !R2.go);
moveTeam(lone, sh.goalOf(lone).x, sh.goalOf(lone).y);
sh.directSide(1);
assert(!R2.go, 'two men do not go at three foes at once');
world.time += GATHER.wait + 1;
sh.directSide(1);
assert(R2.go, 'but after waiting a while they go anyway');
// a lightly held post is walked into straight away
reset();
const E = { x: 0, y: 0, radius: 100, side: 0, taker: -1, reinforce: true };
world.points.push(E);
unit(0, 10, 0);
const T3 = team(1500, 0);
sh.directSide(1);
assert.equal(T3.post, E);
assert(!sh.orders.assaults.get(1)?.get(E), 'one foe is no reason to gather');
assert(Math.hypot(sh.goalOf(T3).x, sh.goalOf(T3).y) <= 100, 'the team heads straight for the post');
// a player's squad told to take the post does not wait for anyone
reset();
const H2 = { x: 0, y: 0, radius: 100, side: 0, taker: -1, reinforce: true };
world.points.push(H2);
for (let i = 0; i < 6; i++) unit(i * 8, 10, 0);
sh.body = unit(1400, 0, 1);
const mineT = team(1500, 0),
  botT = team(1500, 300);
sh.orders.give('point', H2);
sh.directSide(1);
assert.equal(botT.post, H2);
assert.notDeepEqual(sh.goalOf(botT), sh.goalOf(mineT));
assert(Math.hypot(sh.goalOf(mineT).x, sh.goalOf(mineT).y) <= 100, 'the ordered squad goes straight in');
// the record is dropped once the post is taken
H2.side = 1;
sh.directSide(1);
assert(!sh.orders.assaults.get(1).get(H2), 'a taken post is no longer gathered for');

console.log(
  'PASS: shooter squad - order keys, nearest squad, follow / hold / take / guard / release, director leaves pinned squads, done and give-up, spawn squad, give-ups in a row, guarded post retaken, peer orders and sync, clamped hold spots, client view and map pick, gather before strong assaults from each side, committed teams stay, live waves press on, reachable rallies'
);
process.exit(0);
