// Space Battlefront on the page: you fly one ship or fighter squadron of your side from a chase camera. The page
// owns input, camera and HUD and sends only intent, as a 'pilot' command; the battle thread moves and fires the craft
// (spacepilotrules.js), so lockstep, replays and the desync hash work as for any other order.
//
// Mouse-aim: the mouse turns the camera, the craft steers toward where the camera looks at its own turn rate (a ship
// to the camera's heading, a squadron to a point ahead, height included), and the guns fire at the enemy under the
// reticle (a small assist cone snaps to one), at the locked target, or at the point the reticle shows. Classic
// (settings) is the battle's own direct control: W S throttle, A D turn, the mouse only looks around.
import * as THREE from 'three';
import { db } from '../gamedata.js';
import { ChaseView } from './chaseview.js';
import { directState } from './sim.js';
import { pressed, held, keysOf, keyName } from './keybinds.js';
import { RESPAWN, DEATH_CAM, PAD, CFG_KEY, loadCfg, LOW_TICKETS, MARKERS, FEEL_SFX } from './shooter.js';
import { activeLoadScreen } from './loadscreen.js';
import { craftChoices, craftKind, pilotWanted, PILOT } from './spacepilotrules.js';
import { PilotHud } from './spacepilothud.js';

export { pilotWanted };

export const FEEL = {
  // a ship's heading error is closed in about this many seconds (a P-controller on its turn rate)
  tau: 0.35,
  // a directed fighter's goal sits at most this far off its heading (sim.js updateFighter's direct branch)
  fighterGoal: 1.2,
  // throttle change per second while W or S is held
  throttleRate: 0.6,
  // the assist cone in radians (wider on a gamepad), how long a target is kept after it leaves the cone, and how far
  // the reticle looks for one
  assist: 0.04,
  assistPad: 0.06,
  hold: 0.3,
  reach: 6000,
  // mouse look sensitivity relative to ChaseView's own
  look: 1,
  // with the craft gone and no word from the battle thread, after this long the page counts it as shot down
  lostAfter: 1.5,
  // a take the battle thread does not answer is given up after this long
  takeWait: 3,
  // mouse-aim for a squadron: its goal, and the point its free shots go to, lie this far ahead along the camera's look
  goalAhead: 1500,
  // how far a fighter's camera may look up and down (a ship keeps the chase camera's own limits)
  pitch: 1.3,
  // holding the target key this long lets go of the lock
  unlockHold: 0.5,
  // a barrel roll: seconds, sideways offset of the goal, seconds before the next
  roll: { time: 0.75, side: 260, cool: 1.4 },
  // the cockpit camera's near plane (the battle camera's is 20, too far for a nose a few units ahead)
  cockpitNear: 2,
  // the radar's reach and how often it redraws
  radar: 5000,
  radarEvery: 0.1,
  // hit marker and kill marker times (s), how long a pain arc shows (s) and how fast the red edge fades (per s)
  hitShow: 0.12,
  killShow: 0.9,
  arcLife: 1.2,
  painFade: 0.9
};

// ChaseView's look rate and its camera eye's lift (chaseview.js LOOK, LIFT).
const LOOK = 0.0025,
  LIFT = 0.2;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const gone = e => !e || e.dead || (e.isSquad && !e.fighters.some(f => !f.dead));
const leadOf = e => (e ? (e.isSquad ? e.fighters.find(f => !f.dead) || null : e) : null);
const flies = (craft, lead) => !!craft.isSquad || !!lead?.isFighter;

// Turn intent (-1..1, positive turns right as in directState) that brings the lead's heading to `yaw`.
// A fighter's goal is lead.heading - turn * 1.2, so turn = error / 1.2 lands on the camera's heading exactly.
export function steerTurn(craft, lead, yaw) {
  const err = wrap(lead.heading - yaw);
  if (flies(craft, lead)) return clamp(err / FEEL.fighterGoal, -1, 1);
  const rate = lead.turnRate > 0 ? lead.turnRate : 0.3;
  return Math.abs(err) < 0.004 ? 0 : clamp(err / (rate * FEEL.tau), -1, 1);
}

// Throttle intent from the setting (0..1): a ship takes the fraction of its top speed, a fighter the three speeds the
// direct branch knows (low, cruise, top).
export function throttleOf(craft, lead, setting) {
  if (flies(craft, lead)) return setting > 0.7 ? 1 : setting < 0.3 ? -1 : 0;
  return Math.round(clamp(setting, 0, 1) * 16) / 16;
}

// The camera's eye and forward direction, as ChaseView.frame places it once blended in (in the cockpit, the eye the
// pilot set at the craft's nose).
export function camRay(C, o = {}) {
  const cp = Math.cos(C.pitch),
    p = C.pivot;
  o.dx = Math.cos(C.yaw) * cp;
  o.dy = Math.sin(C.yaw) * cp;
  o.dz = -Math.sin(C.pitch);
  if (C.cockpit && C.eye) {
    o.x = C.eye.x;
    o.y = C.eye.y;
    o.z = C.eye.z;
    return o;
  }
  o.x = p.x - o.dx * C.dist;
  o.y = p.y - o.dy * C.dist;
  o.z = p.z + C.height - o.dz * C.dist + C.dist * LIFT;
  return o;
}

// Where the reticle points at the craft's height, or `far` along the ray when it looks level or up.
export function aimSpot(R, z, far, out = {}) {
  let t = R.dz < -1e-4 ? (z - R.z) / R.dz : far;
  if (!(t > 0) || t > far) t = far;
  out.x = R.x + R.dx * t;
  out.y = R.y + R.dy * t;
  out.z = R.z + R.dz * t;
  return out;
}

// A squadron's mouse-aim goal: `ahead` from the lead along the camera's look, pushed `side` to the right of it (a
// barrel roll), inside the height band the battle thread keeps it to.
export function goalOf(lead, R, ahead, side = 0, out = {}) {
  const h = Math.hypot(R.dx, R.dy) || 1;
  out.x = lead.x + R.dx * ahead + (R.dy / h) * side;
  out.y = lead.y + R.dy * ahead - (R.dx / h) * side;
  out.z = clamp((lead.z || 0) + R.dz * ahead, -PILOT.goalBand, PILOT.goalBand);
  return out;
}

// How far off the ray `u` is, in radians past its own hit radius (0 when the ray meets it), or Infinity when behind
// or out of reach.
export function offRay(R, u, reach) {
  const cx = u.x - R.x,
    cy = u.y - R.y,
    cz = (u.z || 0) - R.z,
    t = cx * R.dx + cy * R.dy + cz * R.dz;
  if (t <= 0 || t > reach) return Infinity;
  const d = Math.hypot(cx, cy, cz) || 1;
  return Math.max(0, Math.acos(clamp(t / d, -1, 1)) - Math.atan((u.hitRadius || 0) / d));
}

const foe = (world, me, u) =>
  !(u.dead || u.cloaked || u.hyper || u.isPad || u.targetableUnit === false || !(u.player?.id >= 0) || u.player.team === me.team) &&
  !(world.fog && !world.canSee(me, u));

// The visible enemy nearest the reticle within the assist cone: closest to the ray first, then nearest.
export function assistPick(world, me, R, cone = FEEL.assist, reach = FEEL.reach, skip = null) {
  let best = null,
    bs = Infinity;
  for (const u of world.units) {
    if (!foe(world, me, u) || (skip && (u === skip || (u.squad && u.squad === skip.squad)))) continue;
    const off = offRay(R, u, reach);
    if (off > cone) continue;
    const s = off * 1e6 + Math.hypot(u.x - R.x, u.y - R.y);
    if (s < bs) {
      bs = s;
      best = u;
    }
  }
  return best;
}

// The parts of a ship a pilot can single out: its live hardpoints that can be shot and destroyed.
export const subsystemsOf = t => (t && t.hpDriven ? t.hardpoints.filter(h => h.alive && h.targetable && h.destroyable) : []);

export const subsystemName = h =>
  h
    ? h.kind
        .replace(/^HARD_POINT_/, '')
        .toLowerCase()
        .replace(/_/g, ' ')
        .replace(/^./, c => c.toUpperCase())
    : '';

// The target key: lock the enemy under the reticle (or the one most nearly ahead); pressed again on the same one, step
// through its subsystems, then on to the next enemy ahead, back to the whole ship when there is no other.
export function nextLock(world, me, R, lock, hp, cone = FEEL.assist * 2, reach = FEEL.reach) {
  const under = assistPick(world, me, R, cone, reach);
  if (!lock || lock.dead || (under && under !== lock)) return { lock: under || assistPick(world, me, R, Math.PI / 3, reach), hp: null };
  const subs = subsystemsOf(lock),
    i = hp ? subs.indexOf(hp) : -1;
  if (i + 1 < subs.length) return { lock, hp: subs[i + 1] };
  return { lock: assistPick(world, me, R, Math.PI / 3, reach, lock) || lock, hp: null };
}

const q = (v, k) => Math.round(v * k) / k;

function nameOf(e) {
  return typeName(e.type);
}

function typeName(t) {
  if (!t) return 'Unknown';
  let id = t.str('Text_ID');
  if (!id || !db.text.has(id.toUpperCase())) {
    const f = db.type(t.list('Squadron_Units')[0]);
    if (f) id = f.str('Text_ID');
  }
  return db.t(id) || t.name.replace(/_/g, ' ');
}

function iconOf(e) {
  const n = e.type.str('Icon_Name') || (e.isSquad && e.fighters[0]?.type.str('Icon_Name')) || '';
  return n.trim();
}

// A squadron type's icon, from the squadron or its first fighter.
function typeIcon(t) {
  const f = db.type(t.list('Squadron_Units')[0]);
  return (t.str('Icon_Name') || f?.str('Icon_Name') || '').trim();
}

function lifeOf(e) {
  const list = e.isSquad ? e.fighters.filter(f => !f.dead) : [e];
  let h = 0,
    H = 0,
    s = 0,
    S = 0;
  for (const u of list) {
    h += u.health || 0;
    H += u.maxHealth || 0;
    s += u.shield || 0;
    S += u.maxShield || 0;
  }
  return { hull: H ? h / H : 0, shield: S ? s / S : null };
}

// The chase camera, drawing its reticle into the pilot HUD instead of ChaseView's own, with a cockpit eye at the
// craft's nose (the pilot sets `eye`), a wider pitch for fighters and the barrel roll's camera roll.
export class PilotCam extends ChaseView {
  constructor(dom, hud) {
    super(dom);
    this.hud = hud;
    this.cockpit = false;
    this.eye = { x: 0, y: 0, z: 0 };
    this.roll = 0;
    this.lo = -0.6;
    this.hi = 1.2;
    this.nearWas = 0;
    this.cam = null;
  }

  look(dx, dy) {
    if (!this.on) return;
    this.yaw -= dx * LOOK;
    this.pitch = clamp(this.pitch + dy * LOOK, this.lo, this.hi);
  }

  frame(cam, lx, ly, lz, floor = null) {
    super.frame(cam, lx, ly, lz, floor);
    this.cam = cam;
    const inside = this.cockpit && this.on && this.k >= 1;
    if (inside) {
      const E = this.eye,
        cp = Math.cos(this.pitch);
      cam.position.set(E.x, E.y, E.z);
      cam.up.set(0, 0, 1);
      cam.lookAt(E.x + Math.cos(this.yaw) * cp * 100, E.y + Math.sin(this.yaw) * cp * 100, E.z - Math.sin(this.pitch) * 100);
    }
    this.nearPlane(inside);
    if (this.roll && this.active) cam.rotateZ(this.roll);
  }

  // The near plane comes in only while the eye sits at the nose, and goes back as soon as it leaves.
  nearPlane(inside) {
    const cam = this.cam;
    if (!cam || inside === !!this.nearWas) return;
    if (inside) {
      this.nearWas = cam.near;
      cam.near = FEEL.cockpitNear;
    } else {
      cam.near = this.nearWas;
      this.nearWas = 0;
    }
    cam.updateProjectionMatrix();
  }

  destroy() {
    this.nearPlane(false);
    super.destroy();
  }

  showReticle(on) {
    this.hud?.showReticle(on);
  }

  aim(state) {
    this.hud?.aim(state);
  }
}

const quietCam = () => ({
  on: false,
  k: 0,
  yaw: 0,
  pitch: 0.18,
  dist: 100,
  height: 10,
  pivot: { x: 0, y: 0, z: 0 },
  locked: true,
  cockpit: false,
  eye: { x: 0, y: 0, z: 0 },
  roll: 0,
  lo: -0.6,
  hi: 1.2,
  enter(x, y, z, size, heading) {
    this.on = true;
    this.yaw = heading || 0;
    this.height = Math.max(4, size || 20) * 0.5;
    this.dist = Math.max(4, size || 20) * 4.5;
    this.setPivot(x, y, z);
  },
  exit() {
    this.on = false;
  },
  setPivot(x, y, z) {
    Object.assign(this.pivot, { x, y, z });
  },
  look() {},
  wheel() {},
  aim() {},
  destroy() {}
});

export class SpacePilot {
  static headless(game) {
    return new SpacePilot(game, { headless: true });
  }

  constructor(game, opts = {}) {
    this.game = game;
    this.world = game.world;
    this.me = game.human;
    this.headless = !!opts.headless;
    // the land Battlefront's settings (sensitivity, invert, aim assist) plus the flight scheme and the view
    this.cfg = { spaceAim: 'mouse', spaceView: 'chase', ...loadCfg() };
    this.state = 'deploy';
    this.craft = null;
    this.selected = null;
    this.setting = 0.5;
    this.keys = new Set();
    this.fire = false;
    this.target = null;
    this.targetAt = 0;
    this.lock = null;
    this.lockHp = null;
    this.lockKeyAt = 0;
    this.rollAt = -Infinity;
    this.rollDir = 1;
    this.energy = 1;
    this.boosting = false;
    this.pad = { on: false, was: [], lx: 0, ly: 0, fire: false, boost: false, lockAt: 0 };
    this.spot = directState().spot;
    this.goal = { x: 0, y: 0, z: 0 };
    this.ray = {};
    this.sentKey = '';
    this.sentAt = -1;
    this.sentM = null;
    this.listTimer = 0;
    this.radarAt = 0;
    this.hidden = null;
    // Battlefront rules (the battle thread's board, feed, marks): the tickets and scores as last told, the feed,
    // the hit and kill marker times, the pain arcs and the red edge
    this.board = { teams: [], pilots: [] };
    this.feed = [];
    this.hitUntil = this.killUntil = 0;
    this.hurtMarks = [];
    this.pain = 0;
    this.lowSaid = new Set();
    this.scores = false;
    this.launches = new Map();
    game.pilotEvent = (kind, pid, ...a) => this.event(kind, pid, a);
    if (this.headless) {
      this.cam = quietCam();
      return;
    }
    this.life = new AbortController();
    this.hud = new PilotHud(this);
    // the renderer drives its chase view (render.js) and the ui follows the craft with the battle camera's rig, so
    // shadows, level of detail and the audio listener stay on it
    this.cam = game.renderer.chase = new PilotCam(this.dom(), this.hud);
    this.cam.onLost = () => {};
    document.body.classList.add('shooter-on');
    this.input();
  }

  dom() {
    return this.game.renderer.dom;
  }

  now() {
    return performance.now() / 1000;
  }

  lead() {
    return leadOf(this.craft);
  }

  classic() {
    return this.cfg.spaceAim === 'classic';
  }

  // Shared with the land Battlefront's settings (one storage key): only the keys changed here are written over.
  setCfg(key, value) {
    this.cfg[key] = value;
    if (key === 'spaceView') this.cam.cockpit = value === 'cockpit' && this.state === 'flying';
    try {
      localStorage.setItem(CFG_KEY, JSON.stringify({ ...loadCfg(), [key]: value }));
    } catch {}
  }

  choices() {
    const out = craftChoices(this.world, this.me).map(({ e, kind }) => ({
      e,
      kind,
      name: nameOf(e),
      icon: iconOf(e),
      members: e.isSquad ? e.fighters.filter(f => !f.dead).length : 1,
      locked: kind === 'hero' && !this.heroOpen(e),
      ...lifeOf(e)
    }));
    // a new craft from a working hangar (skirmish): one card per hangar and squadron type, kept as the same object
    // while the hangar can launch it so the selection holds
    const seen = new Set();
    for (const h of this.board.hangars || []) {
      if (h.pid !== this.me.id || !h.b || h.b.dead || !h.type) continue;
      const key = h.b.id + ':' + h.type.name;
      seen.add(key);
      let e = this.launches.get(key);
      if (!e) this.launches.set(key, (e = { id: 'launch:' + key, isLaunch: true, b: h.b, type: h.type }));
      e.cost = h.cost;
      out.push({
        e,
        kind: 'launch',
        name: typeName(h.type),
        from: nameOf(h.b),
        icon: typeIcon(h.type),
        members: 0,
        cost: h.cost,
        hull: 1,
        shield: null
      });
    }
    for (const k of this.launches.keys()) if (!seen.has(k)) this.launches.delete(k);
    return out;
  }

  // My row of the battle thread's scoreboard.
  myScore() {
    return (
      this.board.pilots.find(r => r.pid === this.me?.id) || {
        pid: this.me?.id,
        kills: 0,
        assists: 0,
        deaths: 0,
        points: 0,
        heroAt: PILOT.heroPoints
      }
    );
  }

  myTickets() {
    return this.board.teams.find(r => r.team === this.me?.team.id) || null;
  }

  // The battle thread decides (spacepilotrules.js heroOpen); the page only shows it from the last scoreboard.
  heroOpen(e) {
    const S = this.myScore();
    return !!this.world.campaign || this.heroFlown === e || S.points >= S.heroAt;
  }

  select(e) {
    this.selected = e;
    this.listTimer = 0;
  }

  pickOnMap(x, y) {
    let best = null,
      bd = 0.003;
    for (const c of this.hud?.mapChoices || []) {
      const d = (c.x - x) ** 2 + (c.y - y) ** 2;
      if (d < bd) {
        bd = d;
        best = c.e;
      }
    }
    if (best) this.select(best);
  }

  deploySelected() {
    const e = this.selected;
    if (!e || this.state !== 'deploy') return;
    if (e.isLaunch) {
      if (e.b.dead) return;
      const T = this.myTickets();
      if (T && T.tickets >= 0 && T.tickets < e.cost) {
        this.game.message?.('Not enough reinforcement tickets to launch it', 'bad');
        return;
      }
      this.state = 'taking';
      this.takingSince = this.now();
      this.game.command({ c: 'pilot', op: 'spawn', b: e.b.id, type: e.type.name });
      if (!this.headless) this.grabPointer();
      return;
    }
    if (gone(e)) return;
    if (craftKind(e) === 'hero' && !this.heroOpen(e)) {
      const S = this.myScore();
      this.game.message?.(`${S.heroAt - S.points} more points to fly a hero`, 'bad');
      return;
    }
    this.take(e);
  }

  take(e) {
    this.state = 'taking';
    this.takingSince = this.now();
    this.game.command({ c: 'pilot', op: 'take', u: [e.id] });
    if (!this.headless) this.grabPointer();
  }

  leave() {
    if (this.state !== 'flying') return;
    this.game.command({ c: 'pilot', op: 'leave' });
    this.toDeploy();
  }

  event(kind, pid, a) {
    // the end screens have taken over: a battle watched on keeps stepping and telling, but the bar, banners and
    // markers stay down
    if (!this.me || this.ended) return;
    // told to every page: the tickets and scores, the kill feed, a side out of tickets
    if (kind === 'board') return this.onBoard(a[0] || [], a[1] || [], a[2] || []);
    if (kind === 'feed') return this.onFeed(a);
    if (kind === 'out') return this.onOut(a[0]);
    if (pid !== this.me.id) return;
    if (kind === 'hit') this.hitMark(false);
    else if (kind === 'kill') this.onKill(a[0], a[1], a[2]);
    else if (kind === 'hurt') this.onHurt(a[0], a[1], a[2]);
    else if (kind === 'took') {
      const e = a[0];
      if (!e || gone(e)) return;
      if (craftKind(e) === 'hero') this.heroFlown = e;
      this.craft = e;
      this.state = 'flying';
      this.lostAt = 0;
      this.leadNow = null;
      this.target = null;
      this.lock = this.lockHp = null;
      this.energy = 1;
      this.energyAt = null;
      this.boosting = false;
      this.sentKey = '';
      this.game.setSpeed?.(1);
      this.hud?.showDeploy(false);
      this.hud?.flying(true);
      const lead = this.lead();
      if (lead) {
        const C = this.cam,
          fresh = !C.on;
        // a take inside the blend-out of the last flight starts from this craft's own heading and size, not the old one's
        if (!C.on) C.k = 0;
        let spread = 0;
        if (e.isSquad) for (const f of e.fighters) if (!f.dead) spread = Math.max(spread, Math.hypot(f.x - lead.x, f.y - lead.y));
        C.enter(lead.x, lead.y, lead.z, lead.hitRadius, lead.heading, spread * 1.6, lead.obj);
        // a fighter looks up and down far enough to climb and dive, and starts looking level so it flies level
        const air = flies(e, lead);
        C.lo = air ? -FEEL.pitch : -0.6;
        C.hi = air ? FEEL.pitch : 1.2;
        if (fresh && air && !this.classic()) C.pitch = 0;
        C.cockpit = this.cfg.spaceView === 'cockpit';
      }
    } else if (kind === 'refused') {
      this.game.message?.(a[0] || 'You cannot fly that craft', 'bad');
      if (this.state === 'taking') this.toDeploy();
    } else if (kind === 'released') {
      if (a[0] === this.craft && this.state === 'flying') {
        if (a[1] === 'lost') this.game.message?.('You lost the controls of your craft', 'bad');
        this.toDeploy();
      }
    } else if (kind === 'down') {
      if (a[0] === this.craft && this.state === 'flying') this.shotDown(a[1] || null);
    }
  }

  onBoard(T, P, H) {
    const teams = [],
      pilots = [],
      hangars = [];
    for (let i = 0; i + 4 < T.length; i += 5)
      teams.push({ team: T[i], tickets: T[i + 1], start: T[i + 2], ships: T[i + 3], fighters: T[i + 4] });
    for (let i = 0; i + 5 < P.length; i += 6)
      pilots.push({ pid: P[i], kills: P[i + 1], assists: P[i + 2], deaths: P[i + 3], points: P[i + 4], heroAt: P[i + 5] });
    // the hangar arrives as the mirror's unit, the type as a name
    for (let i = 0; i + 3 < H.length; i += 4) hangars.push({ pid: H[i], b: H[i + 1], type: db.type(H[i + 2]), cost: H[i + 3] });
    this.board = { teams, pilots, hangars };
    // the low-ticket call, once a side, as the land Battlefront's warnLow
    for (const r of teams) {
      if (r.tickets < 0 || r.tickets === 0 || r.tickets > r.start * LOW_TICKETS || this.lowSaid.has(r.team)) continue;
      this.lowSaid.add(r.team);
      const ours = r.team === this.me.team.id;
      if (ours) this.hud?.banner('REINFORCEMENTS LOW');
      this.game.message?.(
        ours ? 'Our reinforcements are running low' : `${this.sideName(r.team)} reinforcements are running low`,
        ours ? 'bad' : 'good'
      );
    }
    this.hud?.tickets(this.ticketRows());
  }

  ticketRows() {
    return this.board.teams
      .filter(r => r.tickets >= 0)
      .map(r => ({
        label: this.sideName(r.team),
        t: r.tickets,
        mine: r.team === this.me.team.id,
        frac: r.start > 0 ? Math.min(1, r.tickets / r.start) : 0,
        low: r.tickets > 0 && r.tickets <= r.start * LOW_TICKETS,
        stand: r.tickets <= 0
      }));
  }

  sideName(teamId) {
    const p = this.world.players.find(p => p.team.id === teamId && p.id >= 0);
    return p ? p.factionName || 'Side ' + teamId : 'Side ' + teamId;
  }

  onOut(teamId) {
    const ours = teamId === this.me.team.id;
    if (ours) this.hud?.banner('NO REINFORCEMENTS LEFT');
    this.game.message?.(
      ours ? 'Our side is out of reinforcement tickets' : `${this.sideName(teamId)} is out of reinforcement tickets`,
      ours ? 'bad' : 'good'
    );
  }

  // [killer type, killer player, killer pilot, victim type, victim player, victim pilot]; pilots are -1 for the AI.
  onFeed(a) {
    const me = this.me.id,
      [kt, kp, kpid, vt, vp, vpid] = a,
      team = id => this.world.players.find(p => p.id === id)?.team,
      ally = id => team(id) === this.me.team;
    this.feed.push({
      a: kpid === me ? 'You' : kt ? typeName(db.type(kt)) : '',
      ally: kp >= 0 ? ally(kp) : null,
      v: vpid === me ? 'You' : typeName(db.type(vt)),
      vAlly: ally(vp),
      mine: kpid === me || vpid === me,
      at: this.now()
    });
    if (this.feed.length > MARKERS.maxFeed) this.feed.shift();
    this.feedDirty = true;
  }

  onKill(what, pts, how) {
    if (how === 'subsystem') this.hud?.popup(`SUBSYSTEM +${pts}`, 'kill');
    else if (how === 'assist') this.hud?.popup(`ASSIST +${pts}`, 'assist');
    else {
      this.hud?.popup(`KILL +${pts}`, 'kill');
      this.hitMark(true);
    }
    const S = this.myScore();
    // the scoreboard catches up within a fifth of a second; the hero call comes as soon as the points do
    const next = S.points + pts;
    if (S.points < S.heroAt && next >= S.heroAt && !this.world.campaign) this.hud?.flash('Hero unlocked: pick one on the deploy screen');
    S.points = next;
  }

  // The hit marker (white) or the kill marker (red), with the land Battlefront's sounds.
  hitMark(kill) {
    const t = this.now();
    if (kill) this.killUntil = t + FEEL.killShow;
    else this.hitUntil = t + FEEL.hitShow;
    this.sound(kill ? 'kill' : 'hit');
  }

  sound(kind) {
    const A = this.game.audio;
    if (this.headless || !A || !A.ctx || !db.sfx) return;
    const ev = (this.feelEv ||= {}),
      t = this.now();
    if (t < (this.soundAt || 0) && kind === 'hit') return;
    this.soundAt = t + FEEL_SFX.beat / 1000;
    ev[kind] ??= FEEL_SFX[kind].find(n => db.sfx.has(n)) || '';
    if (!ev[kind]) return;
    A.boostNext = FEEL_SFX.boost[kind];
    A.play(ev[kind]);
    A.boostNext = 0;
  }

  // A hit on the flown craft: an arc toward where it came from and the red edge, by the real share of hull and shield
  // lost (the battle thread measures it), as the land Battlefront's pain.
  onHurt(x, y, frac) {
    const t = this.now(),
      list = this.hurtMarks,
      old = list.find(m => Math.hypot(m.x - x, m.y - y) < 50);
    if (old) old.at = t;
    else {
      list.push({ x, y, at: t });
      if (list.length > 4) list.shift();
    }
    this.pain = Math.min(1, this.pain + Math.min(0.15, frac * 4) + frac * 0.8);
  }

  toDeploy() {
    this.state = 'deploy';
    this.craft = null;
    this.fire = false;
    this.target = null;
    this.lock = this.lockHp = null;
    this.listTimer = 0;
    this.cam.roll = 0;
    this.hideOwn(null);
    this.cam.exit();
    // a take the battle thread refused or never answered locked the pointer before the camera came on
    if (!this.headless && document.pointerLockElement === this.dom()) document.exitPointerLock?.();
    this.hud?.flying(false);
    this.hud?.shotDown(null);
    if (this.game.ui && !this.headless) this.game.ui.following = null;
  }

  shotDown(killer) {
    const t = this.now();
    this.state = 'down';
    this.downAt = t;
    this.killer = killer;
    this.downTitle = killer ? `Shot down by ${nameOf(killer.squad || killer)}` : 'Your craft was destroyed';
    this.fire = false;
    this.target = null;
    this.lock = this.lockHp = null;
    this.cam.roll = 0;
    // the kill cam looks at the killer from outside; the cockpit eye stays where the craft died ('took' sets it again)
    this.cam.cockpit = false;
    this.hideOwn(null);
    this.game.setSpeed?.(1);
    this.hud?.flying(false);
    this.hud?.shotDown(this.downTitle, '');
  }

  frame(real) {
    const g = this.game;
    if (this.disposed) return;
    if (g.over) {
      this.end();
      return;
    }
    if (!this.headless) this.gamepad(real);
    this.pain = Math.max(0, this.pain - real * FEEL.painFade);
    this.rulesHud();
    if (this.state === 'deploy') {
      if (!this.waiting()) this.deployFrame(real);
      else if (this.hud?.deployShown()) this.hud.showDeploy(false);
    } else if (this.state === 'taking') {
      if (this.now() - this.takingSince > FEEL.takeWait) this.toDeploy();
    } else if (this.state === 'flying') this.fly(real);
    else if (this.state === 'down') this.downFrame();
  }

  // The tickets, the feed and the scoreboard (held key) show in every state; the marks only while flying.
  rulesHud() {
    const H = this.hud;
    if (!H) return;
    const t = this.now(),
      live = this.feed.filter(f => t - f.at < MARKERS.feedLife);
    if (live.length !== this.feed.length || this.feedDirty) {
      this.feed = live;
      this.feedDirty = false;
      H.drawFeed(live);
    }
    const on = this.scores || this.pad.scores;
    H.showBoard(on);
    if (on) H.drawBoard(this.boardRows());
  }

  // The scoreboard: one row a side (craft in the field from the battle, losses and tickets from the battle thread),
  // and one a pilot.
  boardRows() {
    const w = this.world,
      sides = this.board.teams.map(r => {
        let ships = 0,
          fighters = 0;
        for (const u of w.units)
          if (!u.dead && !u.hyper && !u.isPad && u.player?.team.id === r.team && !u.isStation)
            if (u.isFighter) fighters++;
            else if (u.isMobile) ships++;
        return {
          name: this.sideName(r.team),
          mine: r.team === this.me.team.id,
          cells: [ships, fighters, r.ships, r.fighters, r.tickets < 0 ? '-' : r.tickets]
        };
      }),
      pilots = this.board.pilots.map(r => ({
        name: r.pid === this.me.id ? 'You' : w.players.find(p => p.id === r.pid)?.name || 'Player ' + (r.pid + 1),
        mine: r.pid === this.me.id,
        cells: [r.kills, r.assists, r.deaths, r.points]
      })),
      S = this.myScore();
    return {
      sides,
      pilots,
      line: w.campaign ? '' : S.points >= S.heroAt ? 'A hero is unlocked' : `Hero unlocks in ${S.heroAt - S.points} points`
    };
  }

  // The skirmish load screen still waits for its Begin, or a cinematic (the Instant Battle fleet intro) owns the
  // camera and Enter: the deploy screen waits for both, as the land shooter's intro does.
  waiting() {
    const g = this.game;
    return !!(activeLoadScreen() || g.cine?.on || g.tacticalCinematics?.on);
  }

  deployFrame(real) {
    if (!this.hud) return;
    if (!this.hud.deployShown()) this.hud.showDeploy(true);
    if ((this.listTimer -= real) > 0) return;
    this.listTimer = 0.5;
    const list = this.choices();
    if (!list.some(c => c.e === this.selected)) this.selected = list[0]?.e || null;
    this.hud.drawDeploy(
      list,
      this.selected,
      list.length
        ? `${keyName('Enter')} or double click to fly - ${keyName(keysOf('SHOOTER_SETTINGS')[0] || null)} settings - ${keyName(keysOf('SHOOTER_SCORES')[0] || null)} scores`
        : 'Waiting for your side to field a craft'
    );
  }

  downFrame() {
    const t = this.now() - this.downAt,
      k = this.killer;
    if (t < DEATH_CAM && k && !k.dead) {
      const l = k.isSquad ? leadOf(k) : k;
      if (l) this.cam.setPivot(l.x, l.y, l.z);
    } else if (this.cam.on) this.cam.exit();
    const left = Math.max(RESPAWN, DEATH_CAM) - t;
    this.hud?.shotDown(this.downTitle, left > 0 ? `Back in the fight in ${Math.ceil(left)}` : '');
    if (left <= 0) this.toDeploy();
  }

  fly(real) {
    const g = this.game,
      w = this.world,
      craft = this.craft,
      lead = this.lead();
    if (gone(craft) || !lead) {
      // the battle thread says 'down' with the killer; without it in a moment, the craft is lost all the same
      this.lostAt ||= this.now();
      if (this.now() - this.lostAt > FEEL.lostAfter) this.shotDown(null);
      return;
    }
    if (this.leadNow && lead !== this.leadNow && this.craft.isSquad) this.hud?.flash('Your wingman takes the lead');
    this.leadNow = lead;
    if (g.ui && !this.headless) g.ui.following = lead;
    const C = this.cam,
      k = this.keys,
      P = this.pad,
      air = flies(craft, lead),
      classic = this.classic();
    C.setPivot(lead.x, lead.y, lead.z);
    this.eyeAt(lead, C.eye);
    if (!this.headless) this.hideOwn(C.cockpit && C.k >= 1 ? lead : null);
    const up = (held(k, 'SCROLL_UP') ? 1 : 0) - (held(k, 'SCROLL_DOWN') ? 1 : 0);
    if (!classic && (up || P.ly)) this.setting = clamp(this.setting + (up - P.ly) * FEEL.throttleRate * real, 0, 1);
    if (this.lockKeyAt && (held(k, 'SHOOTER_TARGET') || P.lockAt) && this.now() - this.lockKeyAt > FEEL.unlockHold) {
      this.lockKeyAt = P.lockAt = 0;
      if (this.lock) this.hud?.flash('Target lock off');
      this.lock = this.lockHp = null;
    } else if (!held(k, 'SHOOTER_TARGET') && !P.lockAt) this.lockKeyAt = 0;
    const R = camRay(C, this.ray);
    this.pickTarget(R);
    this.keepLock(lead);
    // the guns go at the enemy under the reticle; the lock (with its subsystem) only when nothing is, and only while
    // the craft's weapons bear on it, so a far lock never keeps them quiet in a dogfight
    const L = this.lock,
      t = this.target || (L && w.directBears(craft, L) ? L : null),
      hpOf = u => (u && u === L && this.lockHp?.alive ? this.lockHp : null),
      hp = hpOf(t),
      roll = this.rollNow(air),
      boost = this.boost(held(k, 'SHOOTER_SPRINT') || P.boost),
      fire = this.fire || P.fire ? 1 : 0,
      F = PILOT.flag;
    C.roll = roll.angle;
    let m;
    if (classic) {
      // the battle's own direct control (ui.js steerDirect): A D turn, W S throttle, all or nothing
      const turn = clamp((held(k, 'SCROLL_RIGHT') ? 1 : 0) - (held(k, 'SCROLL_LEFT') ? 1 : 0) + P.lx, -1, 1),
        thr = clamp(up - Math.sign(Math.round(P.ly * 2) / 2), -1, 1);
      this.setting = thr > 0 ? 1 : thr < 0 ? 0 : 0.5;
      aimSpot(R, lead.z, C.dist + 3000, this.spot);
      m = [
        q(turn, 1e3),
        thr,
        fire,
        boost,
        0,
        Math.round(this.spot.x),
        Math.round(this.spot.y),
        Math.round(this.spot.z),
        t ? 0 : F.spot,
        -1
      ];
    } else if (air) {
      // a squadron flies to a point ahead along the camera's look, climbing and diving with it, and loops over when
      // the camera looks back; its free shots go where the reticle points
      const G = goalOf(lead, R, FEEL.goalAhead, roll.side, this.goal);
      Object.assign(this.spot, { x: G.x, y: G.y, z: G.z });
      const flags = (t ? 0 : F.spot) | F.goal | F.pace | F.loops;
      m = [0, q(this.setting, 16), fire, boost, 0, Math.round(this.goal.x), Math.round(this.goal.y), Math.round(this.goal.z), flags, -1];
    } else {
      // a ship turns to the camera's heading; turrets that cannot bear on the target pick their own
      aimSpot(R, lead.z, C.dist + 3000, this.spot);
      const flags = (t ? 0 : F.spot) | F.face | F.auto;
      m = [
        0,
        q(this.setting, 16),
        fire,
        boost,
        q(wrap(C.yaw), 1e3),
        Math.round(this.spot.x),
        Math.round(this.spot.y),
        Math.round(this.spot.z),
        flags,
        -1
      ];
    }
    if (hp) m[9] = t.hardpoints.indexOf(hp);
    C.aim(w.directBears(craft, t || this.spot) ? 'in' : 'out');
    this.send(craft, t, m);
    if (this.hud) {
      this.hud.update(this.hudInfo(craft, lead, t || L, hpOf(t || L)));
      if ((this.radarAt -= real) <= 0) {
        this.radarAt = FEEL.radarEvery;
        this.hud.radar(lead, C.yaw, this.lock, FEEL.radar);
      }
    }
  }

  // The cockpit eye: a little ahead of the craft's middle and above it, along its nose.
  eyeAt(lead, E) {
    const r = Math.max(2, lead.hitRadius || 10),
      p = lead.pitch || 0,
      cp = Math.cos(p);
    E.x = lead.x + Math.cos(lead.heading) * cp * r * 0.35;
    E.y = lead.y + Math.sin(lead.heading) * cp * r * 0.35;
    E.z = (lead.z || 0) + Math.sin(p) * r * 0.35 + r * 0.15;
    return E;
  }

  // The flown craft's own model is not drawn while the eye sits inside it. The instancer draws a ship's hull from
  // its pools, whatever its parts' layers say, so it is the instancer that leaves the craft out of the camera's draw
  // (instances.js collect, as for a craft off screen); its shadow, beams and effects stay. With ?instancing=0 the
  // model shows.
  hideOwn(u) {
    if (this.hidden === (u || null)) return;
    if (this.hidden) this.hidden.pilotHidden = false;
    this.hidden = u || null;
    if (u) u.pilotHidden = true;
  }

  // The barrel roll now: the camera's roll and the goal's sideways push, both easing in and out over the roll.
  rollNow(air) {
    const t = (this.now() - this.rollAt) / FEEL.roll.time;
    if (!air || !(t >= 0 && t < 1)) return { angle: 0, side: 0 };
    const s = t * t * (3 - 2 * t);
    return { angle: -this.rollDir * Math.PI * 2 * s, side: this.rollDir * FEEL.roll.side * Math.sin(Math.PI * t) };
  }

  barrelRoll() {
    const lead = this.lead();
    if (!lead || !flies(this.craft, lead)) return;
    const now = this.now();
    if (now - this.rollAt < FEEL.roll.time + FEEL.roll.cool) return;
    this.rollAt = now;
    this.rollDir = held(this.keys, 'SCROLL_LEFT') || this.pad.lx < -0.3 ? -1 : 1;
  }

  // A craft with a Boost engines (or Sprint) ability boosts with it; any other spends the energy boost the battle
  // thread grants (spacepilotrules.js), which the page follows with the same numbers for its meter.
  boostAbility() {
    const list = this.craft?.abilities || [];
    return list.findIndex(st => PILOT.boostKinds.includes(st.def.kind));
  }

  // The meter runs on battle time (world.time), as the battle thread's energy does, so a pause or a slow battle
  // does not drain it on the page alone.
  boost(want) {
    const now = this.world.time,
      dt = Math.max(0, now - (this.energyAt ?? now));
    this.energyAt = now;
    if (this.boostAbility() >= 0) {
      if (want && !this.boostWas) {
        const st = this.craft.abilities[this.boostAbility()];
        if (!st.active) this.ability(this.boostAbility());
      }
      this.boostWas = want;
      this.boosting = false;
      return 0;
    }
    this.boostWas = want;
    const B = PILOT.boost,
      on = want && this.energy > 0 && (this.boosting || this.energy >= B.restart);
    this.boosting = on;
    this.energy = on ? Math.max(0, this.energy - dt / B.drain) : Math.min(1, this.energy + dt / B.refill);
    return want ? 1 : 0;
  }

  // At most one 'fly' per battle step, and only when the quantized intent changed.
  send(craft, t, m) {
    const key = craft.id + '|' + (t ? t.id : 0) + '|' + m.join(',');
    if (key === this.sentKey || this.world.time === this.sentAt) return;
    this.sentKey = key;
    this.sentAt = this.world.time;
    this.sentM = m;
    this.game.command({ c: 'pilot', op: 'fly', u: [craft.id], t: t ? t.id : 0, m });
  }

  cone() {
    return this.cfg.assist === false ? 0 : this.pad.on ? FEEL.assistPad : FEEL.assist;
  }

  pickTarget(R) {
    const now = this.now(),
      cur = this.target,
      ok = cur && !cur.dead && !cur.hyper && !cur.cloaked,
      cone = this.cone();
    if (ok && offRay(R, cur, FEEL.reach) <= cone * 1.5) {
      this.targetAt = now;
      return cur;
    }
    const t = assistPick(this.world, this.me, R, cone);
    if (t) {
      this.target = t;
      this.targetAt = now;
    } else if (!ok || now - this.targetAt > FEEL.hold) this.target = null;
    return this.target;
  }

  lockNext() {
    const lead = this.lead();
    if (!lead) return;
    const was = this.lock,
      n = nextLock(this.world, this.me, camRay(this.cam, this.ray), this.lock, this.lockHp, Math.max(this.cone(), FEEL.assist) * 2);
    this.lock = n.lock;
    this.lockHp = n.hp;
    if (!n.lock) this.hud?.flash('No enemy ahead to lock');
    else if (n.hp) this.hud?.flash(`Subsystem: ${subsystemName(n.hp)}`);
    else if (n.lock !== was) this.hud?.flash(`Locked: ${nameOf(n.lock.squad || n.lock)}`);
  }

  // A lock lasts while its enemy can be seen and is in reach; one fighter of a squadron shot down hands it to the next.
  keepLock(lead) {
    const L = this.lock;
    if (!L) return;
    if (this.lockHp && !this.lockHp.alive) this.lockHp = null;
    if (L.dead && L.squad) {
      let best = null,
        bd = Infinity;
      for (const f of L.squad.fighters) {
        const d = (f.x - lead.x) ** 2 + (f.y - lead.y) ** 2;
        if (!f.dead && d < bd) {
          bd = d;
          best = f;
        }
      }
      this.lock = best;
    }
    const T = this.lock;
    if (!T || !foe(this.world, this.me, T) || Math.hypot(T.x - lead.x, T.y - lead.y) > FEEL.reach * 1.5) this.lock = this.lockHp = null;
  }

  hudInfo(craft, lead, t, hp) {
    const own = lifeOf(craft),
      members = craft.isSquad ? craft.fighters.filter(f => !f.dead).length : 0,
      classic = this.classic(),
      speed =
        classic && flies(craft, lead)
          ? ['Low speed', 'Cruise', 'Full speed'][throttleOf(craft, lead, this.setting) + 1]
          : `Throttle ${Math.round(this.setting * 100)}%`,
      K = id => keyName(keysOf(id)[0] || null);
    const ab = this.boostAbility(),
      boost =
        ab >= 0
          ? {
              share: craft.abilities[ab].active ? 1 : 0,
              on: !!craft.abilities[ab].active,
              text: `${K('SHOOTER_SPRINT')} ${craft.abilities[ab].def.label || 'Boost'}`
            }
          : { share: this.energy, on: this.boosting, text: `${K('SHOOTER_SPRINT')} boost` };
    const info = {
      name: nameOf(craft),
      hull: own.hull,
      shield: own.shield,
      info: speed + (members ? ` - ${members} in the squadron` : ''),
      boost,
      target: null,
      nose: this.nose(lead),
      abilities: this.abilityRow(craft, lead),
      locked: document.pointerLockElement === this.dom(),
      score: this.scoreLine(),
      marks: this.marks(lead),
      hint: classic
        ? `${K('SCROLL_UP')} ${K('SCROLL_DOWN')} throttle - ${K('SCROLL_LEFT')} ${K('SCROLL_RIGHT')} turn - mouse looks - ${K('SHOOTER_TARGET')} lock - ${K('DIRECT_VIEW')} cockpit - ${K('SHOOTER_SETTINGS')} settings - ${K('SHOOTER_ENTER')} leave`
        : `Mouse steers - ${K('SCROLL_UP')} ${K('SCROLL_DOWN')} throttle - ${K('SHOOTER_SPRINT')} boost - ${K('SHOOTER_TARGET')} lock and subsystems (hold to let go) - ${K('SHOOTER_DODGE')} roll - ${K('DIRECT_VIEW')} cockpit - ${K('SHOOTER_SETTINGS')} settings - ${K('SHOOTER_ENTER')} leave`
    };
    if (t) {
      const l = lifeOf(t.squad || t),
        s = this.screen(t.x, t.y, t.z, t.hitRadius),
        d = Math.hypot(t.x - lead.x, t.y - lead.y, (t.z || 0) - (lead.z || 0));
      let sub = null;
      if (hp) {
        const p = hp.worldPos((this.hpAt ||= { x: 0, y: 0, z: 0 }));
        sub = { name: subsystemName(hp), health: hp.maxHealth ? hp.health / hp.maxHealth : 0, screen: this.screen(p.x, p.y, p.z, 8) };
      }
      info.target = {
        name: nameOf(t.squad || t),
        hull: l.hull,
        shield: l.shield,
        info: `${Math.round(d)} away${t === this.lock ? ' - locked' : ''}`,
        locked: t === this.lock,
        sub,
        screen: s && { x: s.x, y: s.y, size: s.r * 2.4 }
      };
    }
    return info;
  }

  scoreLine() {
    const S = this.myScore();
    return (
      `${S.points} points - ${S.kills} kills` +
      (this.world.campaign ? '' : S.points >= S.heroAt ? ' - hero unlocked' : ` - hero in ${S.heroAt - S.points}`)
    );
  }

  // The hit and kill marker, the pain arcs (turned with the camera: straight up is ahead) and the red edge.
  marks(lead) {
    const t = this.now(),
      yaw = this.cam.yaw,
      arcs = [];
    for (const m of this.hurtMarks) {
      const age = t - m.at;
      if (age > FEEL.arcLife) continue;
      arcs.push({ angle: -(Math.atan2(m.y - lead.y, m.x - lead.x) - yaw), alpha: Math.max(0, 1 - age / FEEL.arcLife) });
    }
    const low = 1 - lifeOf(this.craft).hull;
    return {
      hit: t < this.hitUntil || t < this.killUntil,
      kill: t < this.killUntil,
      arcs,
      edge: Math.min(1, this.pain + Math.max(0, low - 0.6) * 1.2)
    };
  }

  nose(lead) {
    const p = lead.pitch || 0,
      cp = Math.cos(p);
    return this.screen(
      lead.x + Math.cos(lead.heading) * cp * 2000,
      lead.y + Math.sin(lead.heading) * cp * 2000,
      (lead.z || 0) + Math.sin(p) * 2000,
      10
    );
  }

  abilityRow(craft, lead) {
    const out = [],
      list = craft.abilities || [];
    for (let n = 0; n < Math.min(3, list.length); n++) {
      const st = list[n],
        wait = Math.max(st.cooldown || 0, (lead.abilityLock || 0) - this.world.time);
      out.push({
        key: keyName(keysOf('SHOOTER_ABILITY_' + (n + 1))[0] || null),
        label: st.def.label || st.def.kind,
        on: !!st.active,
        ready: !st.active && !(wait > 0),
        wait
      });
    }
    return out;
  }

  ability(n) {
    const craft = this.craft,
      st = craft?.abilities?.[n];
    if (!st) return;
    const def = st.def,
      lead = this.lead(),
      ready = !st.active && !(st.cooldown > 0) && !((lead?.abilityLock || 0) > this.world.time);
    if (!st.active && !ready) {
      this.hud?.flash(`${def.label || def.kind} is not ready`);
      return;
    }
    const on = !st.active,
      t = this.lock || this.target,
      cmd = { c: 'ability', u: [craft.id], kind: def.kind, on };
    if (on && def.target === 'unit') {
      if (!t) {
        this.hud?.flash('Put the reticle on an enemy first');
        return;
      }
      cmd.t = t.id;
    } else if (on && def.target && def.target !== 'none') {
      const p = t || this.spot;
      cmd.x = p.x;
      cmd.y = p.y;
      cmd.z = p.z || 0;
    }
    this.game.command(cmd);
  }

  screen(x, y, z, rad = 10) {
    const r = this.game.renderer;
    if (this.headless || !r?.camera) return null;
    const v = (this.v3 ||= new THREE.Vector3()).set(x, y, z || 0).project(r.camera);
    if (v.z > 1 || v.z < -1) return null;
    const W = r.width,
      H = r.height,
      e = (this.v4 ||= new THREE.Vector3()).set(x, y, z || 0),
      d = e.distanceTo(r.camera.position) || 1,
      f = H / 2 / Math.tan(((r.camera.fov || 50) * Math.PI) / 360);
    return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H, r: ((rad || 10) / d) * f };
  }

  owns(e) {
    if (this.game.menus?.open || this.game.over) return false;
    if (e && e.type && e.type.startsWith('key') && (e.code === 'Escape' || /^F\d+$/.test(e.code))) return false;
    return true;
  }

  grabPointer() {
    const c = this.dom();
    try {
      if (c && document.pointerLockElement !== c) c.requestPointerLock?.()?.catch?.(() => {});
    } catch {}
  }

  settingsOpen() {
    return !!this.hud?.settingsShown();
  }

  openSettings() {
    this.hud?.showSettings(true);
    if (document.pointerLockElement) document.exitPointerLock?.();
    this.fire = false;
    this.keys.clear();
  }

  closeSettings() {
    this.hud?.showSettings(false);
    if (this.state === 'flying') this.grabPointer();
  }

  toggleCockpit() {
    const on = this.cfg.spaceView !== 'cockpit';
    this.setCfg('spaceView', on ? 'cockpit' : 'chase');
    this.hud?.flash(on ? 'Cockpit view' : 'Chase view');
  }

  // A standard gamepad: right stick looks (and so steers), left stick throttle (and turns in classic), right trigger
  // fires, left trigger or L3 boosts, LB locks (hold to let go), RB rolls, Y cockpit, X leaves, the d-pad abilities,
  // View the scoreboard.
  gamepad(real) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [],
      gp = [...pads].find(p => p && p.connected && p.mapping === 'standard') || [...pads].find(p => p && p.connected),
      P = this.pad;
    if (!gp) {
      P.lx = P.ly = 0;
      P.fire = P.boost = P.scores = false;
      P.lockAt = 0;
      return;
    }
    const B = i => !!gp.buttons[i] && (gp.buttons[i].pressed || gp.buttons[i].value > PAD.trigger),
      was = P.was,
      down = i => B(i) && !was[i],
      dz = v => (Math.abs(v) < PAD.dead ? 0 : Math.sign(v) * ((Math.abs(v) - PAD.dead) / (1 - PAD.dead)) ** 1.6),
      ax = i => dz(gp.axes[i] || 0);
    const lx = ax(0),
      ly = ax(1),
      rx = ax(2),
      ry = ax(3);
    if (!P.on && (lx || ly || rx || ry || gp.buttons.some(b => b && b.pressed))) {
      P.on = true;
      this.hud?.flash('Gamepad: right stick steers, left stick throttle, right trigger fires');
    }
    P.lx = P.ly = 0;
    P.fire = P.boost = false;
    // View holds the scoreboard, as on land
    P.scores = B(8);
    if (this.settingsOpen()) {
      if (down(9) || down(1)) this.closeSettings();
    } else if (this.state === 'deploy') {
      if (down(0) && this.hud?.deployShown()) this.deploySelected();
      if (down(14) || down(15)) {
        const list = this.choices(),
          i = Math.max(
            0,
            list.findIndex(c => c.e === this.selected)
          );
        if (list.length) this.select(list[(i + (down(15) ? 1 : list.length - 1)) % list.length].e);
      }
      if (down(9)) this.openSettings();
    } else if (this.state === 'flying') {
      P.lx = lx;
      P.ly = ly;
      P.fire = B(7);
      P.boost = B(6) || B(10);
      const C = this.cfg,
        rate = (PAD.look * (C.sens || 1) * real * (C.assist !== false && (rx || ry) && this.target ? PAD.assist : 1)) / LOOK;
      if (rx || ry) this.cam.look(rx * rate, ry * rate * (C.invert ? -1 : 1));
      if (down(4)) {
        this.lockNext();
        this.lockKeyAt = this.now();
      }
      P.lockAt = B(4) ? this.lockKeyAt : 0;
      if (down(5)) this.barrelRoll();
      if (down(3)) this.toggleCockpit();
      if (down(2)) this.leave();
      if (down(12)) this.ability(0);
      if (down(14)) this.ability(1);
      if (down(15)) this.ability(2);
      if (down(9)) this.openSettings();
    }
    for (let i = 0; i < gp.buttons.length; i++) was[i] = B(i);
  }

  input() {
    const on = (ev, fn, opts = {}) => addEventListener(ev, fn, { capture: true, signal: this.life.signal, ...opts });
    on('keydown', e => {
      // the scoreboard, held, in every state (Tab is also the battle ui's holocron, which a pilot has no use for)
      if (pressed(e, 'SHOOTER_SCORES') && this.owns(e) && !this.settingsOpen() && !/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName)) {
        e.stopImmediatePropagation();
        e.preventDefault();
        this.scores = true;
        return;
      }
      if (this.settingsOpen()) {
        if (e.code === 'Escape' || pressed(e, 'SHOOTER_SETTINGS')) {
          e.stopImmediatePropagation();
          e.preventDefault();
          this.closeSettings();
        } else if (this.state === 'flying' && this.owns(e) && !pressed(e, 'PAUSE') && !/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName))
          // the battle ui would act on its own selection (B would take the flown craft into its direct control)
          e.stopImmediatePropagation();
        return;
      }
      if (!this.owns(e) || (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName))) return;
      if (this.state === 'deploy') {
        if ((e.code === 'Enter' || e.code === 'NumpadEnter') && this.hud?.deployShown()) {
          e.stopImmediatePropagation();
          e.preventDefault();
          this.deploySelected();
        } else if (pressed(e, 'SHOOTER_SETTINGS') && this.hud?.deployShown()) {
          e.stopImmediatePropagation();
          this.openSettings();
        }
        return;
      }
      if (this.state !== 'flying' || pressed(e, 'PAUSE')) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      this.keys.add(e.code);
      if (e.repeat) return;
      if (pressed(e, 'SHOOTER_ENTER')) this.leave();
      for (let n = 1; n <= 3; n++) if (pressed(e, 'SHOOTER_ABILITY_' + n)) this.ability(n - 1);
      if (pressed(e, 'SHOOTER_TARGET')) {
        this.lockNext();
        this.lockKeyAt = this.now();
      }
      if (pressed(e, 'SHOOTER_DODGE')) this.barrelRoll();
      if (pressed(e, 'DIRECT_VIEW')) this.toggleCockpit();
      if (pressed(e, 'SHOOTER_SETTINGS')) this.openSettings();
    });
    // a key let go reaches the battle ui too, so nothing it saw pressed before the flight stays held there
    on('keyup', e => {
      this.keys.delete(e.code);
      if (pressed(e, 'SHOOTER_SCORES')) this.scores = false;
    });
    on('mousemove', e => {
      if (this.state !== 'flying' || !this.owns(e) || this.settingsOpen()) return;
      e.stopImmediatePropagation();
      const s = FEEL.look * (this.cfg.sens || 1);
      if (document.pointerLockElement === this.dom())
        this.cam.look((e.movementX || 0) * s, (e.movementY || 0) * s * (this.cfg.invert ? -1 : 1));
    });
    on('mousedown', e => {
      if (this.state !== 'flying' || !this.owns(e) || e.target !== this.dom()) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (document.pointerLockElement !== this.dom()) {
        this.grabPointer();
        return;
      }
      if (e.button === 0) this.fire = true;
    });
    on('mouseup', e => {
      if (e.button === 0) this.fire = false;
      if (this.state === 'flying' && this.owns(e)) e.stopImmediatePropagation();
    });
    on(
      'wheel',
      e => {
        if (this.state !== 'flying' || !this.owns(e) || this.settingsOpen()) return;
        e.stopImmediatePropagation();
        e.preventDefault();
        this.cam.wheel(e.deltaY / 100);
      },
      { passive: false }
    );
    on('contextmenu', e => {
      if (this.state === 'flying') e.preventDefault();
    });
    on('blur', () => {
      this.keys.clear();
      this.fire = false;
      this.scores = false;
    });
    document.addEventListener(
      'pointerlockchange',
      () => {
        if (document.pointerLockElement !== this.dom()) {
          this.fire = false;
          this.keys.clear();
        }
      },
      { signal: this.life.signal }
    );
  }

  // The battle is over: the normal end screens take over.
  end() {
    if (this.ended) return;
    this.ended = true;
    this.hideOwn(null);
    this.cam.roll = 0;
    this.cam.exit();
    this.hud?.flying(false);
    this.hud?.showDeploy(false);
    this.hud?.showSettings(false);
    this.hud?.shotDown(null);
    this.hud?.rulesOff();
    if (!this.headless) document.body.classList.remove('shooter-on');
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.life?.abort();
    this.hideOwn(null);
    this.cam?.destroy?.();
    if (!this.headless && this.game.renderer?.chase === this.cam) this.game.renderer.chase = null;
    this.hud?.dispose();
    if (!this.headless) document.body.classList.remove('shooter-on');
    if (this.game.pilotEvent) delete this.game.pilotEvent;
  }
}
