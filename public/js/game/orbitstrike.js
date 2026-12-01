import * as THREE from 'three';
import { db } from '../gamedata.js';
import {
  bombardOf,
  bombRunOf,
  enableBombard,
  bombardEnabled,
  canBombard,
  canBomb,
  bombardCharge,
  bombRunCharge,
  setupBombingRuns,
  orbitalBombard,
  bombingRun,
  tickBombard,
  tickBombing
} from './landbase.js';
import { executeLand } from './landcommands.js';
import { ORBIT } from './orbitstate.js';
import { CELL } from './terrain.js';

// Battlefront: orbital strikes for the player, under the orbit rules (orbitfront.js). The land game already has
// orbital bombardment and bombing runs with their data intervals, but the land AI runs the player's own side and
// spends them. Here, on the host:
//  - gate: once, a moment after the start, the orbit decides who keeps strikes (a side under an enemy orbit has none,
//    a Combined battle's holder gets its real ships' and bombers'), and a landing straight after the space battle
//    gets its first bombardment early (the opening barrage);
//  - reserve: a ready strike is held back from the AI for a while when a human plays that side, so he can call it;
//  - the strike key calls it at the crosshair through the normal land command, a peer's call comes as sh-orb;
//  - every strike, whoever called it, goes to the clients as ['orb', kind, side, x, y, di(, bomber type)] and puts a
//    red ring and a warning up on both sides; the charge goes to them as ['orc', rows] for the HUD chip.
// A client replays the strike on its own world through the same functions: its hurt does nothing, so the replay only
// shows it. Without the "Orbit rules" setting nothing here runs and the AI spends the strikes as before.
const KINDS = {
  orbital: { flag: 'bombardmentOff', bit: 1, name: 'Orbital bombardment', short: 'BOMBARDMENT' },
  bomb: { flag: 'bombingRunOff', bit: 2, name: 'Bombing run', short: 'BOMBING RUN' }
};
// seconds: how often the charge is looked at for the clients, how often clients are told the charge anyway (late
// joiners), how long a warning ring lasts at most, how early the reserve window opens before the strike is ready (the
// land scripts and a frame's several world steps run before the shooter's tick); the bombing run ring's radius (its
// three bombers fly 70 apart); shooter.js REACH, how far the aim ray looks (an aim that far met nothing: the sky)
const STRIKE = { every: 0.25, sync: 10, ring: 20, look: 1, runR: 180, reach: 1600 };
// The AI flag's value while the reserve window holds a strike: truthy like a script's true, but told apart from it, so
// a script that disables the strike during the window keeps its say when the window ends.
export const HOLD = 'held';
const r1 = v => Math.round(v * 10) / 10;
const clock = s => {
  const c = Math.ceil(s);
  return `${Math.floor(c / 60)}:${String(c % 60).padStart(2, '0')}`;
};

export class OrbitStrikes {
  constructor(front) {
    this.front = front;
    this.sh = front.sh;
    // the host's setting; a client acts on the host's events only
    this.on = this.sh.cfg?.orbit !== false;
    this.gated = false;
    this.at = 0;
    // per side and kind: the reserve window ({ until, prev: the flag as it was }) and whether it ran out on this charge
    this.held = [];
    this.spent = [];
    this.seen = new WeakSet();
    this.rings = [];
    // client: the strikes the host says each side has ready, and whether it has heard from the host at all
    this.can = [];
    this.live = false;
    this.sig = '';
    this.syncAt = 0;
    this.el = null;
    this.chipText = null;
  }

  sides() {
    return this.sh.game?.factions?.length || 0;
  }

  // Once, on the host's first tick past 0.5 s (bases and the land game's own strike setup are in place by then).
  gate() {
    this.gated = true;
    const F = this.front,
      R = F.rec,
      w = this.sh.world;
    if (!R) return;
    const keeps = s => /^(hold|contest)$/.test(F.role(s) || ''),
      combined = R.src === 'combined';
    for (let s = 0; s < this.sides(); s++) {
      const T = R.teams[F.team(s)];
      if (!T) continue;
      // a Combined battle starts from the skirmish rule (every playable faction armed): only its real ships count
      const ship = combined && keeps(s) && T.bombard ? db.type(T.bombard) : null;
      if (ship) enableBombard(w, s, true, ship);
      else if ((combined || !keeps(s)) && w.orbitals?.[s]?.present) enableBombard(w, s, false);
    }
    if (combined)
      R.teams.forEach((T, t) => {
        const s = this.sh.game.teams?.indexOf(t) ?? -1;
        if (s >= 0 && keeps(s) && T.bombers) this.bombers(s, T);
      });
    if (R.fresh)
      for (let s = 0; s < this.sides(); s++)
        if (keeps(s) && bombardEnabled(w, s)) {
          const r = bombardOf(w, s);
          r.readyAt = Math.min(r.readyAt, w.time + ORBIT.barrage);
        }
  }

  // A Combined holder's bombers. setupBombingRuns finds the side by faction name, the first one in a mirror match:
  // its record moves to the holder's side, and the other side keeps what it had.
  bombers(side, T) {
    const w = this.sh.world,
      key = String(T.faction).toUpperCase(),
      found = (w.factions || []).findIndex(f => String(f).toUpperCase() === key);
    if (found < 0) return;
    const was = w.bombRuns?.[found];
    if (found !== side && w.bombRuns) w.bombRuns[found] = undefined;
    setupBombingRuns(w, { bombingRun: { owner: T.faction, type: T.bombers.type, count: T.bombers.count } });
    if (found === side || !w.bombRuns?.[found]) return;
    w.bombRuns[side] = w.bombRuns[found];
    w.bombRuns[found] = was;
  }

  // A side's AI flag for this kind as a script set it, the reserve window aside.
  scripted(s, kind) {
    const p = this.sh.world.sidePlayers?.[s],
      v = p?.[KINDS[kind].flag];
    return v === HOLD ? this.held[s]?.[kind]?.prev : v;
  }

  // Run fn with a side's AI flag for this kind as a script set it.
  bare(s, kind, fn) {
    const p = this.sh.world.sidePlayers?.[s],
      flag = KINDS[kind].flag;
    if (!p || p[flag] !== HOLD) return fn();
    const was = p[flag];
    p[flag] = this.scripted(s, kind);
    try {
      return fn();
    } finally {
      p[flag] = was;
    }
  }

  // Host: whether a side could call this strike now, the reserve window aside.
  ready(s, kind) {
    const w = this.sh.world;
    if (kind === 'orbital') return this.bare(s, kind, () => canBombard(w, s));
    return !!w.bombing && !!w.owned?.[s] && this.bare(s, kind, () => canBomb(w, s));
  }

  // Host: whether a strike comes ready within STRIKE.look seconds (a bombing ticket is ready at once).
  soon(s, kind) {
    const w = this.sh.world,
      t = w.time + STRIKE.look;
    if (this.scripted(s, kind)) return false;
    if (kind === 'orbital') {
      const r = w.orbitals?.[s];
      return !!r && bombardEnabled(w, s) && !r.run && r.readyAt <= t;
    }
    const R = w.bombRuns?.[s];
    return !!w.bombing && !!w.owned?.[s] && !!R?.present && !R.running && R.readyAt <= t && !w.bombing.some(b => b.side === s && !b.flown);
  }

  // The strike the key calls: bombardment first.
  pick(s) {
    if (this.sh.netClient) {
      const c = this.can[s] || 0;
      return c & 1 ? 'orbital' : c & 2 ? 'bomb' : null;
    }
    return this.ready(s, 'orbital') ? 'orbital' : this.ready(s, 'bomb') ? 'bomb' : null;
  }

  // Whether a human plays a side here: the host's player or a connected peer's.
  human(s) {
    const sh = this.sh;
    if (s === sh.me) return true;
    for (const p of sh.game.shooterNet?.peers || []) if (sh.peerSide?.(p) === s) return true;
    return false;
  }

  // The host's player in the tactical view (overlord.js) works the strikes from the land HUD, whose buttons read the
  // same flags: no window for him there.
  commanding(s) {
    return s === this.sh.me && this.sh.state === 'command';
  }

  // The reserve window. When a strike comes ready on a side a human plays, the side's AI is kept off it for
  // ORBIT.reserve seconds (the flags the original's Disable_Bombing_Run / Disable_Orbital_Bombardment set; the land
  // brain's IsBombingRunAvailable also asks held(), as a bombing ticket ignores the flag), then let have it. The window
  // opens just before the strike is ready, so no AI step sees it ready first. The flag goes back to what a script set.
  reserve() {
    const w = this.sh.world;
    for (let s = 0; s < this.sides(); s++) {
      const p = w.sidePlayers?.[s];
      if (!p) continue;
      const H = (this.held[s] ||= {}),
        done = (this.spent[s] ||= {}),
        keep = this.human(s) && !this.commanding(s);
      for (const kind in KINDS) {
        const ready = this.ready(s, kind),
          want = ready || this.soon(s, kind),
          h = H[kind];
        if (!want) done[kind] = false;
        if (h) {
          if (ready && h.until === Infinity) h.until = w.time + ORBIT.reserve;
          if (want && keep && w.time < h.until) continue;
          // run out on this charge: the AI may have it now
          if (ready && w.time >= h.until) done[kind] = true;
          this.release(s, kind);
        } else if (want && keep && !done[kind]) {
          H[kind] = { until: ready ? w.time + ORBIT.reserve : Infinity, prev: p[KINDS[kind].flag] };
          p[KINDS[kind].flag] = HOLD;
        }
      }
    }
  }

  release(s, kind) {
    const H = this.held[s],
      h = H?.[kind],
      p = this.sh.world.sidePlayers?.[s],
      flag = KINDS[kind].flag;
    if (!h) return;
    H[kind] = null;
    // a script that set the flag meanwhile, on or off, is left as it said
    if (p && p[flag] === HOLD) p[flag] = h.prev;
  }

  heldBack(s, kind) {
    return kind ? !!this.held[s]?.[kind] : !!(this.held[s]?.orbital || this.held[s]?.bomb);
  }

  // Host: a side calls its ready strike at a spot, through the land command as the RTS would. A why when it cannot.
  fire(s, x, y, want = '') {
    if (!this.on) return 'Orbital strikes are off (Orbit rules)';
    const kind = KINDS[want] && this.ready(s, want) ? want : this.pick(s);
    if (!kind) return this.notReady(s);
    const res = this.bare(s, kind, () => executeLand(this.sh.game, s, { c: kind, x, y })) || {};
    if (res.why) return res.why;
    this.release(s, kind);
    this.scan();
    return null;
  }

  notReady(s) {
    const list = this.status(s);
    if (!list.length) {
      const role = this.front.role(s);
      return role === 'lost' || role === 'home' ? 'The enemy holds the orbit: no strikes from there' : 'No ship in orbit to strike from';
    }
    const e = list.slice().sort((a, b) => a.left - b.left)[0],
      K = KINDS[e.kind];
    return e.running
      ? `${K.name} already under way`
      : e.left > 0
        ? `${K.name} ready in ${clock(e.left)}`
        : `${K.name} is not available now`;
  }

  // The player's strike key: at the crosshair, kept on the map as a peer's is. A client asks the host.
  call() {
    const sh = this.sh;
    if (sh.state !== 'alive' || !sh.aim) return this.say('Deploy first to call a strike');
    if (this.sky()) return this.say('Aim at the ground to call a strike');
    const [x, y] = this.clamp(+sh.aim.x || 0, +sh.aim.y || 0);
    if (sh.netClient) {
      sh.game.shooterNet?.session?.send(0, { k: 'sh-orb', kind: this.pick(sh.me) || '', x: r1(x), y: r1(y) });
      return null;
    }
    const why = this.fire(sh.me, x, y);
    // a strike is an attack: it ends spawn protection, as a shot or an ability does (spawnfront.js)
    if (!why) sh.front?.fired(sh.body);
    return this.say(why);
  }

  // Whether the crosshair's ray met nothing: the aim is then a point in the air as far as the ray looks.
  sky() {
    const e = this.sh.eyeAt,
      a = this.sh.aim;
    return !!e && Math.hypot(a.x - e.x, a.y - e.y, (a.z || 0) - (e.z || 0)) >= STRIKE.reach - 1;
  }

  say(why) {
    if (why) this.sh.flash?.(why);
    return why || null;
  }

  // Host: a peer's sh-orb. The side is the one his soldier fights for, the spot is kept on the map.
  remoteCall(peer, m) {
    const sh = this.sh,
      u = sh.remotes?.get(peer);
    if (!m || !Number.isFinite(+m.x) || !Number.isFinite(+m.y)) return null;
    const why = !u || u.dead ? 'Deploy first to call a strike' : this.fire(u.side, ...this.clamp(+m.x, +m.y), String(m.kind || ''));
    if (why) sh.game.shooterNet?.session?.send(peer, { k: 'sh-why', t: why.slice(0, 80) });
    else sh.front?.fired(u);
    return why;
  }

  clamp(x, y) {
    const g = this.sh.game,
      size = (this.sh.world.n || 0) * CELL,
      lo = g.map?.playMin || [0, 0],
      hi = g.map?.playMax || [size, size];
    return [Math.max(lo[0], Math.min(hi[0] || x, x)), Math.max(lo[1], Math.min(hi[1] || y, y))];
  }

  // Host: strikes that started since the last look, whoever called them.
  scan() {
    const w = this.sh.world;
    (w.orbitals || []).forEach((r, s) => {
      const run = r?.run;
      if (!run || this.seen.has(run)) return;
      this.seen.add(run);
      this.told('orbital', s, run.x, run.y, run.di, run);
    });
    for (const run of w.bombing || []) {
      if (this.seen.has(run)) continue;
      this.seen.add(run);
      this.told('bomb', run.side, run.x, run.y, 0, run, run.type?.name || '');
    }
  }

  told(kind, s, x, y, di, run, type = '') {
    const N = this.sh.game.shooterNet;
    if (N?.peers?.size) N.events.push(['orb', kind, s, Math.round(x), Math.round(y), di | 0, ...(type ? [type] : [])]);
    this.warn(kind, s, x, y, run);
  }

  // Host: each side's strike charge for the clients' chips, relative to now (a client's clock is its own). Sent when
  // it changes and every STRIKE.sync seconds for peers that joined since.
  rows() {
    const w = this.sh.world,
      out = [],
      sig = [];
    for (let s = 0; s < this.sides(); s++) {
      const b = w.orbitals?.[s],
        R = w.bombRuns?.[s],
        on = bombardEnabled(w, s) ? 1 : 0,
        can = (this.ready(s, 'orbital') ? 1 : 0) | (this.ready(s, 'bomb') ? 2 : 0);
      out.push([
        on,
        b ? r1(b.countdownStart - w.time) : 0,
        b ? r1(b.readyAt - w.time) : 0,
        b?.run ? 1 : 0,
        R?.present ? 1 : 0,
        R ? r1(R.countdownStart - w.time) : 0,
        R ? r1(R.readyAt - w.time) : 0,
        R?.running ? 1 : 0,
        R ? r1(R.interval) : 0,
        can
      ]);
      sig.push(on, b?.countdownStart, b?.readyAt, !!b?.run, !!R?.present, R?.countdownStart, R?.readyAt, !!R?.running, can);
    }
    return { out, sig: sig.join() };
  }

  sync() {
    const N = this.sh.game.shooterNet,
      w = this.sh.world;
    if (!N?.peers?.size) return;
    const { out, sig } = this.rows();
    if (sig === this.sig && w.time < this.syncAt) return;
    this.sig = sig;
    this.syncAt = w.time + STRIKE.sync;
    N.events.push(['orc', out]);
  }

  // Host, every tick.
  tick() {
    if (!this.on || this.sh.netClient) return;
    const w = this.sh.world;
    if (!this.gated) {
      if (!(w.time >= 0.5)) return;
      this.gate();
    }
    this.scan();
    // every tick: the shooter ticks before the AI, so a strike that just came ready is held before the AI sees it
    this.reserve();
    if (w.time >= this.at) {
      this.at = w.time + STRIKE.every;
      this.sync();
    }
    this.rings = this.rings.filter(R => this.ringStep(R));
  }

  // Client, every tick: the world does not run its strikes on a client (they are the host's), so the replayed ones
  // are stepped here.
  clientTick(dt) {
    if (!this.live) return;
    const w = this.sh.world;
    if (w.orbitals) tickBombard(w);
    if (w.bombing?.length) tickBombing(w, dt);
    this.rings = this.rings.filter(R => this.ringStep(R));
  }

  // Client: the host's orb and orc events.
  netEvent(ev) {
    if (!Array.isArray(ev)) return;
    this.live = true;
    if (ev[0] === 'orc') return this.netCharge(ev[1]);
    const kind = String(ev[1]),
      s = ev[2] | 0,
      x = +ev[3],
      y = +ev[4];
    if (!KINDS[kind] || s < 0 || s >= this.sides() || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const run = this.replay(kind, s, x, y, ev[5] | 0, String(ev[6] || ''));
    this.warn(kind, s, x, y, run);
  }

  netCharge(rows) {
    if (!Array.isArray(rows)) return;
    const w = this.sh.world;
    rows.forEach((row, s) => {
      if (!Array.isArray(row) || s >= this.sides()) return;
      const [bp, bs, br, bx, rp, rs, rr, rx, ri, can] = row.map(v => +v || 0),
        b = bombardOf(w, s),
        R = bombRunOf(w, s);
      Object.assign(b, { present: !!bp, countdownStart: w.time + bs, readyAt: w.time + br });
      Object.assign(R, { present: !!rp, countdownStart: w.time + rs, readyAt: w.time + rr, running: !!rx, interval: ri });
      // the host's bombardment may be falling before its orb event replays it here
      this.can[s] = (can & 3) | (bx ? 4 : 0);
    });
  }

  // Client: the host's strike again on this world, for its shells, lights and bombers. Ready is forced and the checks
  // the host already made (sight, shields, the AI flags) are lifted for the call; the scatter starts where the host's did.
  replay(kind, s, x, y, di, type) {
    const w = this.sh.world;
    if (kind === 'orbital') {
      const r = bombardOf(w, s),
        p = w.sidePlayers?.[s] || {},
        keep = [r.present, w.fowOn, w.shields, p.bombardmentOff, p.bombardmentRemoved];
      Object.assign(r, { present: true, run: null, readyAt: w.time });
      w.fowOn = false;
      w.shields = [];
      p.bombardmentOff = false;
      p.bombardmentRemoved = undefined;
      let why;
      try {
        why = orbitalBombard(w, s, x, y);
      } finally {
        [r.present, w.fowOn, w.shields, p.bombardmentOff, p.bombardmentRemoved] = keep;
      }
      if (why || !r.run) return null;
      r.run.di = di;
      return r.run;
    }
    if (!w.bombing) return null;
    const R = bombRunOf(w, s),
      keep = { ...R },
      T = db.type(type) || R.type;
    if (!T) return null;
    Object.assign(R, { present: true, running: false, readyAt: -Infinity, type: T });
    const why = bombingRun(w, s, x, y);
    if (why) {
      Object.assign(R, keep);
      return null;
    }
    R.present = keep.present;
    return w.bombing[w.bombing.length - 1] || null;
  }

  // Both sides: the warning. Our own strike is news, the enemy's a reason to run.
  warn(kind, s, x, y, run) {
    const sh = this.sh,
      w = sh.world,
      ours = w.ally ? w.ally(s, sh.me) : s === sh.me,
      what = kind === 'orbital' ? 'orbital bombardment' : 'bombing run',
      F = kind === 'orbital' ? db.faction(w.factions?.[s] || sh.game.factions?.[s]) : null,
      r = F ? F.num('Bombardment_Blob_Size', 200) : STRIKE.runR;
    sh.announce?.(
      ours ? `Strike inbound: our ${what} - stay clear of the red ring` : `Strike inbound: enemy ${what} - get out of the red ring!`,
      ours ? 'good' : 'bad'
    );
    this.ring(kind, s, x, y, r, run);
  }

  // A red ring on the ground around the strike, pulsing until the strike is over.
  ring(kind, s, x, y, r, run) {
    const w = this.sh.world,
      R = { kind, s, run, end: (w.time || 0) + STRIKE.ring, mesh: null };
    this.rings.push(R);
    if (!w.scene) return R;
    const N = 48,
      pos = new Float32Array((N + 1) * 6),
      idx = [];
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      [r - 12, r].forEach((d, k) => {
        const px = x + Math.cos(a) * d,
          py = y + Math.sin(a) * d,
          j = (i * 2 + k) * 3;
        pos[j] = px;
        pos[j + 1] = py;
        pos[j + 2] = (w.groundZ ? w.groundZ(px, py) : 0) + 4;
      });
      if (i < N) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const G = new THREE.BufferGeometry();
    G.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    G.setIndex(idx);
    const M = new THREE.MeshBasicMaterial({
      color: 0xeb3c28,
      transparent: true,
      opacity: 0.8,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false
    });
    R.mesh = new THREE.Mesh(G, M);
    R.mesh.renderOrder = 999;
    R.mesh.frustumCulled = false;
    w.scene.add(R.mesh);
    return R;
  }

  ringStep(R) {
    const w = this.sh.world,
      run = R.run,
      over = w.time >= R.end || (run && (R.kind === 'orbital' ? bombardOf(w, R.s).run !== run : run.flown && !run.bombs.length));
    if (over) {
      this.dropRing(R);
      return false;
    }
    if (R.mesh) R.mesh.material.opacity = 0.5 + 0.35 * Math.sin(w.time * 8);
    return true;
  }

  dropRing(R) {
    if (!R.mesh) return;
    R.mesh.parent?.remove(R.mesh);
    R.mesh.geometry.dispose();
    R.mesh.material.dispose();
    R.mesh = null;
  }

  // The strikes a side has, for the chip and the refusals: kind, ready, seconds to go, charge 0-1, under way.
  status(s) {
    const sh = this.sh,
      w = sh.world,
      out = [];
    if (sh.netClient ? !this.live : !this.on) return out;
    const can = sh.netClient ? this.can[s] || 0 : (this.ready(s, 'orbital') ? 1 : 0) | (this.ready(s, 'bomb') ? 2 : 0);
    if (bombardEnabled(w, s)) {
      const b = bombardOf(w, s);
      out.push({
        kind: 'orbital',
        ready: !!(can & 1),
        left: Math.max(0, b.readyAt - w.time),
        charge: bombardCharge(w, s),
        running: !!b.run || !!(can & 4)
      });
    }
    const R = w.bombRuns?.[s];
    if (R?.present || can & 2)
      out.push({
        kind: 'bomb',
        ready: !!(can & 2),
        left: R?.present ? Math.max(0, R.readyAt - w.time) : 0,
        charge: R?.present ? bombRunCharge(w, s) : 1,
        running: !!R?.running
      });
    return out;
  }

  // "U: BOMBARDMENT READY · BOMBING RUN 1:12", '' when the side has no strike.
  text(s, list = this.status(s)) {
    if (!list.length) return '';
    const key = this.sh.keyText?.('SHOOTER_STRIKE') || 'U',
      part = e => `${KINDS[e.kind].short} ${e.ready ? 'READY' : e.running ? 'UNDER WAY' : e.left > 0 ? clock(e.left) : 'STANDBY'}`;
    return (list.some(e => e.ready) ? `${key}: ` : '') + list.map(part).join('  ·  ');
  }

  // HUD: the strike chip under the tickets, with the first strike's charge as a bar.
  chip() {
    const sh = this.sh,
      T = sh.ticketEl;
    if (typeof document === 'undefined') return;
    const list = T && T.style.display !== 'none' ? this.status(sh.me) : [],
      text = this.text(sh.me, list);
    if (!this.el) {
      if (!text) return;
      this.el = document.createElement('div');
      this.el.className = 'sh-strike eaw-frame-s';
      Object.assign(this.el.style, {
        position: 'fixed',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 45,
        padding: '2px 12px 3px',
        pointerEvents: 'none',
        whiteSpace: 'nowrap',
        font: '400 calc(12px * var(--eaw-k, 1)) var(--eaw-bold)',
        color: 'var(--eaw-cream)'
      });
      this.label = document.createElement('div');
      const bar = document.createElement('div');
      Object.assign(bar.style, { height: '3px', marginTop: '2px', background: 'rgba(0,0,0,.6)' });
      this.fill = document.createElement('i');
      Object.assign(this.fill.style, { display: 'block', height: '100%', width: '0%', background: 'var(--sh-ally-soft, #7cc7ff)' });
      bar.appendChild(this.fill);
      this.el.append(this.label, bar);
      document.body.appendChild(this.el);
    }
    this.el.style.display = text ? '' : 'none';
    if (!text) return;
    const width = `${Math.round((list[0]?.charge ?? 0) * 100)}%`;
    if (this.fill.style.width !== width) this.fill.style.width = width;
    if (text === this.chipText) return;
    this.chipText = text;
    this.label.textContent = text;
    this.el.style.color = list.some(e => e.ready) ? 'var(--eaw-gold)' : 'var(--eaw-cream)';
    this.el.style.top = `${T.offsetTop + T.offsetHeight + 4}px`;
  }

  dispose() {
    for (const R of this.rings) this.dropRing(R);
    this.rings = [];
    for (let s = 0; s < this.held.length; s++) for (const kind in KINDS) this.release(s, kind);
    this.el?.remove();
    this.el = null;
  }
}
