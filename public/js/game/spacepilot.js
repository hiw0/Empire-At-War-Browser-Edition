// Space Battlefront on the page: you fly one ship or fighter squadron of your side from a chase camera. The page
// owns input, camera and HUD and sends only intent, as a 'pilot' command; the battle thread moves and fires the craft
// (spacepilotrules.js), so lockstep, replays and the desync hash work as for any other order.
//
// Mouse-aim: the mouse turns the camera, the craft steers toward where the camera looks at its own turn rate, and
// the guns fire at the enemy under the reticle (a small assist cone snaps to one) or at the point the reticle shows.
import * as THREE from 'three';
import { db } from '../gamedata.js';
import { ChaseView } from './chaseview.js';
import { directState } from './sim.js';
import { pressed, held, keysOf, keyName } from './keybinds.js';
import { RESPAWN, DEATH_CAM } from './shooter.js';
import { activeLoadScreen } from './loadscreen.js';
import { craftChoices, pilotWanted } from './spacepilotrules.js';
import { PilotHud } from './spacepilothud.js';

export { pilotWanted };

export const FEEL = {
  // a ship's heading error is closed in about this many seconds (a P-controller on its turn rate)
  tau: 0.35,
  // a directed fighter's goal sits at most this far off its heading (sim.js updateFighter's direct branch)
  fighterGoal: 1.2,
  // throttle change per second while W or S is held
  throttleRate: 0.6,
  // the assist cone in radians (0.06 on a gamepad, milestone 2), how long a target is kept after it leaves the cone,
  // and how far the reticle looks for one
  assist: 0.04,
  hold: 0.3,
  reach: 6000,
  // mouse look sensitivity relative to ChaseView's own
  look: 1,
  // with the craft gone and no word from the battle thread, after this long the page counts it as shot down
  lostAfter: 1.5,
  // a take the battle thread does not answer is given up after this long
  takeWait: 3
};

// The eye rises a fifth of its distance above the pivot (chaseview.js LIFT).
const LIFT = 0.2;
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

// The camera's eye and forward direction, as ChaseView.frame places it once blended in.
export function camRay(C, o = {}) {
  const cp = Math.cos(C.pitch),
    p = C.pivot;
  o.dx = Math.cos(C.yaw) * cp;
  o.dy = Math.sin(C.yaw) * cp;
  o.dz = -Math.sin(C.pitch);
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

// The visible enemy nearest the reticle within the assist cone: closest to the ray first, then nearest.
export function assistPick(world, me, R, cone = FEEL.assist, reach = FEEL.reach) {
  let best = null,
    bs = Infinity;
  for (const u of world.units) {
    if (u.dead || u.cloaked || u.hyper || u.isPad || u.targetableUnit === false || !(u.player?.id >= 0) || u.player.team === me.team)
      continue;
    if (world.fog && !world.canSee(me, u)) continue;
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

const q = (v, k) => Math.round(v * k) / k;

function nameOf(e) {
  const t = e.type;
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

// The chase camera, drawing its reticle into the pilot HUD instead of ChaseView's own.
export class PilotCam extends ChaseView {
  constructor(dom, hud) {
    super(dom);
    this.hud = hud;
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
  yaw: 0,
  pitch: 0.18,
  dist: 100,
  height: 10,
  pivot: { x: 0, y: 0, z: 0 },
  locked: true,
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
    this.state = 'deploy';
    this.craft = null;
    this.selected = null;
    this.setting = 0.5;
    this.keys = new Set();
    this.fire = false;
    this.target = null;
    this.targetAt = 0;
    this.spot = directState().spot;
    this.ray = {};
    this.sentKey = '';
    this.sentAt = -1;
    this.listTimer = 0;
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

  choices() {
    return craftChoices(this.world, this.me).map(({ e, kind }) => ({
      e,
      kind,
      name: nameOf(e),
      icon: iconOf(e),
      members: e.isSquad ? e.fighters.filter(f => !f.dead).length : 1,
      ...lifeOf(e)
    }));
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
    if (!e || gone(e) || this.state !== 'deploy') return;
    this.take(e);
  }

  take(e) {
    this.state = 'taking';
    this.takingSince = this.now();
    this.game.command({ c: 'pilot', op: 'take', u: [e.id] });
    if (!this.headless) this.lock();
  }

  leave() {
    if (this.state !== 'flying') return;
    this.game.command({ c: 'pilot', op: 'leave' });
    this.toDeploy();
  }

  event(kind, pid, a) {
    if (!this.me || pid !== this.me.id) return;
    if (kind === 'took') {
      const e = a[0];
      if (!e || gone(e)) return;
      this.craft = e;
      this.state = 'flying';
      this.lostAt = 0;
      this.leadNow = null;
      this.target = null;
      this.sentKey = '';
      this.game.setSpeed?.(1);
      this.hud?.showDeploy(false);
      this.hud?.flying(true);
      const lead = this.lead();
      if (lead) {
        // a take inside the blend-out of the last flight starts from this craft's own heading and size, not the old one's
        if (!this.cam.on) this.cam.k = 0;
        let spread = 0;
        if (e.isSquad) for (const f of e.fighters) if (!f.dead) spread = Math.max(spread, Math.hypot(f.x - lead.x, f.y - lead.y));
        this.cam.enter(lead.x, lead.y, lead.z, lead.hitRadius, lead.heading, spread * 1.6, lead.obj);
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

  toDeploy() {
    this.state = 'deploy';
    this.craft = null;
    this.fire = false;
    this.target = null;
    this.listTimer = 0;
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
    if (this.state === 'deploy') {
      if (!this.waiting()) this.deployFrame(real);
      else if (this.hud?.deployShown()) this.hud.showDeploy(false);
    } else if (this.state === 'taking') {
      if (this.now() - this.takingSince > FEEL.takeWait) this.toDeploy();
    } else if (this.state === 'flying') this.fly(real);
    else if (this.state === 'down') this.downFrame();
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
      list.length ? `${keyName('Enter')} or double click to fly` : 'Waiting for your side to field a craft'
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
    const C = this.cam;
    C.setPivot(lead.x, lead.y, lead.z);
    const up = held(this.keys, 'SCROLL_UP') ? 1 : 0,
      down = held(this.keys, 'SCROLL_DOWN') ? 1 : 0;
    if (up || down) this.setting = clamp(this.setting + (up - down) * FEEL.throttleRate * real, 0, 1);
    const R = camRay(C, this.ray);
    this.pickTarget(R);
    aimSpot(R, lead.z, C.dist + 3000, this.spot);
    const t = this.target,
      turn = steerTurn(craft, lead, C.yaw),
      thr = throttleOf(craft, lead, this.setting);
    C.aim(w.directBears(craft, t || this.spot) ? 'in' : 'out');
    this.send(craft, t, [
      q(turn, 1e3),
      thr,
      this.fire ? 1 : 0,
      0,
      0,
      Math.round(this.spot.x),
      Math.round(this.spot.y),
      Math.round(this.spot.z),
      t ? 0 : 1,
      -1
    ]);
    if (this.hud) this.hud.update(this.hudInfo(craft, lead, t));
  }

  // At most one 'fly' per battle step, and only when the quantized intent changed.
  send(craft, t, m) {
    const key = craft.id + '|' + (t ? t.id : 0) + '|' + m.join(',');
    if (key === this.sentKey || this.world.time === this.sentAt) return;
    this.sentKey = key;
    this.sentAt = this.world.time;
    this.game.command({ c: 'pilot', op: 'fly', u: [craft.id], t: t ? t.id : 0, m });
  }

  pickTarget(R) {
    const now = this.now(),
      cur = this.target,
      ok = cur && !cur.dead && !cur.hyper;
    if (ok && offRay(R, cur, FEEL.reach) <= FEEL.assist * 1.5) {
      this.targetAt = now;
      return cur;
    }
    const t = assistPick(this.world, this.me, R);
    if (t) {
      this.target = t;
      this.targetAt = now;
    } else if (!ok || now - this.targetAt > FEEL.hold) this.target = null;
    return this.target;
  }

  hudInfo(craft, lead, t) {
    const own = lifeOf(craft),
      members = craft.isSquad ? craft.fighters.filter(f => !f.dead).length : 0,
      speed = flies(craft, lead)
        ? ['Low speed', 'Cruise', 'Full speed'][throttleOf(craft, lead, this.setting) + 1]
        : `Throttle ${Math.round(this.setting * 100)}%`;
    const info = {
      name: nameOf(craft),
      hull: own.hull,
      shield: own.shield,
      info: speed + (members ? ` - ${members} in the squadron` : ''),
      target: null,
      nose: this.screen(lead.x + Math.cos(lead.heading) * 2000, lead.y + Math.sin(lead.heading) * 2000, lead.z),
      abilities: this.abilityRow(craft, lead),
      locked: document.pointerLockElement === this.dom(),
      hint: `Mouse aims - ${keyName(keysOf('SCROLL_UP')[0])} / ${keyName(keysOf('SCROLL_DOWN')[0])} throttle - left button fires - ${keyName(keysOf('SHOOTER_ENTER')[0])} leaves the craft`
    };
    if (t) {
      const l = lifeOf(t.squad || t),
        s = this.screen(t.x, t.y, t.z),
        d = Math.hypot(t.x - lead.x, t.y - lead.y, (t.z || 0) - (lead.z || 0));
      info.target = {
        name: nameOf(t.squad || t),
        hull: l.hull,
        shield: l.shield,
        info: `${Math.round(d)} away`,
        screen: s && { x: s.x, y: s.y, size: s.r * 2.4 }
      };
    }
    return info;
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
      cmd = { c: 'ability', u: [craft.id], kind: def.kind, on };
    if (on && def.target === 'unit') {
      if (!this.target) {
        this.hud?.flash('Put the reticle on an enemy first');
        return;
      }
      cmd.t = this.target.id;
    } else if (on && def.target && def.target !== 'none') {
      const p = this.target || this.spot;
      cmd.x = p.x;
      cmd.y = p.y;
      cmd.z = p.z || 0;
    }
    this.game.command(cmd);
  }

  screen(x, y, z) {
    const r = this.game.renderer;
    if (this.headless || !r?.camera) return null;
    const v = (this.v3 ||= new THREE.Vector3()).set(x, y, z || 0).project(r.camera);
    if (v.z > 1 || v.z < -1) return null;
    const W = r.width,
      H = r.height,
      e = (this.v4 ||= new THREE.Vector3()).set(x, y, z || 0),
      d = e.distanceTo(r.camera.position) || 1,
      t = this.target,
      rad = t ? t.hitRadius || 10 : 10,
      f = H / 2 / Math.tan(((r.camera.fov || 50) * Math.PI) / 360);
    return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H, r: (rad / d) * f };
  }

  owns(e) {
    if (this.game.menus?.open || this.game.over) return false;
    if (e && e.type && e.type.startsWith('key') && (e.code === 'Escape' || /^F\d+$/.test(e.code))) return false;
    return true;
  }

  lock() {
    const c = this.dom();
    try {
      if (c && document.pointerLockElement !== c) c.requestPointerLock?.()?.catch?.(() => {});
    } catch {}
  }

  input() {
    const on = (ev, fn, opts = {}) => addEventListener(ev, fn, { capture: true, signal: this.life.signal, ...opts });
    on('keydown', e => {
      if (!this.owns(e) || (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName))) return;
      if (this.state === 'deploy') {
        if ((e.code === 'Enter' || e.code === 'NumpadEnter') && this.hud?.deployShown()) {
          e.stopImmediatePropagation();
          e.preventDefault();
          this.deploySelected();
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
    });
    // a key let go reaches the battle ui too, so nothing it saw pressed before the flight stays held there
    on('keyup', e => this.keys.delete(e.code));
    on('mousemove', e => {
      if (this.state !== 'flying' || !this.owns(e)) return;
      e.stopImmediatePropagation();
      if (document.pointerLockElement === this.dom()) this.cam.look((e.movementX || 0) * FEEL.look, (e.movementY || 0) * FEEL.look);
    });
    on('mousedown', e => {
      if (this.state !== 'flying' || !this.owns(e) || e.target !== this.dom()) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (document.pointerLockElement !== this.dom()) {
        this.lock();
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
        if (this.state !== 'flying' || !this.owns(e)) return;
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
    this.cam.exit();
    this.hud?.flying(false);
    this.hud?.showDeploy(false);
    this.hud?.shotDown(null);
    if (!this.headless) document.body.classList.remove('shooter-on');
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.life?.abort();
    this.cam?.destroy?.();
    if (!this.headless && this.game.renderer?.chase === this.cam) this.game.renderer.chase = null;
    this.hud?.dispose();
    if (!this.headless) document.body.classList.remove('shooter-on');
    if (this.game.pilotEvent) delete this.game.pilotEvent;
  }
}
