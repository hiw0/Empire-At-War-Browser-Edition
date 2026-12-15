import * as THREE from 'three';
import { heightAt } from './terrain.js';
import { pressed, keysOf, keyName } from './keybinds.js';

// Battlefront squad orders. A player leads the nearest bot fireteam of his side (or the one he spawned with) and tells
// it to follow him, hold where he stands, or take or guard a command post: the one under the crosshair, or one picked
// on the big map. The order is pinned on the team (T.pin) and Shooter.directSide leaves the team alone until it is
// done (the post is taken), cancelled, or given up as out of reach. The host runs every squad; a client sends its
// orders to the host and gets its squad back to draw.
// Also here: teams a side sends at a strongly held post gather at a rally spot out of the defenders' reach and go in
// together, instead of walking into the post one team at a time.
export const ORDERS = {
  reach: 900, // the nearest fireteam this close becomes the player's squad
  keep: 1500, // the squad is kept while its lead is this close; farther, a nearer free team takes over
  back: 40, // a following squad keeps this far behind the player
  refollow: 30, // and moves its spot once the player has moved this far
  cone: 0.22, // radians either side of the crosshair a post may lie and still be the one pointed at
  far: 3000, // farthest post the crosshair picks
  fails: 2, // a pinned task the squad gave up on this often in a row is dropped
  progress: 150, // a squad lead this far on from where its task was last given has got going again
  pick: 26, // map units (of the deploy map's frame) a map click may miss a post by
  gap: 0.25, // seconds between a peer's orders
  tags: 900 // squadmate marks are drawn this close
};
export const GATHER = {
  threat: 3, // foes at a post that make it strongly held
  odds: 1.25, // attackers gathered per foe at the post to go in at once
  wait: 20, // seconds the first team at the rally waits for the rest
  dist: 480, // the rally spot lies this far from the post, out of its guard reach (TEAM.guard 350)
  close: 340, // a team whose lead is this close to the post is in the fight there and is never called back out
  near: 120, // a team whose lead is this close to its rally has gathered
  keep: 10, // seconds an assault is remembered with no team on it
  broke: 0.5, // a wave that went in a wait ago with fewer men than this per foe still alive has broken
  arc: 1, // radians: teams coming at the post from bearings this close share a rally spot
  turns: [0, 0.5, -0.5, 1, -1] // bearings tried off a team's own for a rally spot it can walk to
};
const KINDS = ['follow', 'hold', 'point', 'free'],
  GOLD = '#ffd76a',
  _v = new THREE.Vector3();

export class SquadOrders {
  constructor(sh) {
    this.sh = sh;
    this.own = new Map(); // who leads ('me' for the local player, else the peer) -> team
    // side -> Map(post -> { at, first, seen, go: when the teams went in or 0, rallies, of: team -> its rally, wave })
    this.assaults = new Map();
    this.sent = new Map();
    this.view = null; // a client's squad, as the host last sent it
    this.picking = false;
    this.peerAt = new Map();
  }

  // --- leading ---------------------------------------------------------------------------------------

  bodyOf(key) {
    const sh = this.sh,
      b = key === 'me' ? sh.body : sh.remotes?.get(key);
    return b && !b.dead && (key !== 'me' || sh.state === 'alive') ? b : null;
  }

  sideOf(key) {
    return key === 'me' ? this.sh.me : this.sh.peerSide(key);
  }

  // a soldier in a vehicle (or a dropship, or a bunker) is where his ride is
  where(b) {
    const v = b.inside;
    return v && !v.dead && v.x !== undefined ? v : b;
  }

  live(T) {
    return !!T && this.sh.teams.includes(T) && T.mates.length > 0 && !!T.lead && !T.lead.dead;
  }

  mine(T) {
    return !!T && (T.mine || T.cmd === 'me');
  }

  held(p, side) {
    return p.side >= 0 && this.sh.world.ally(p.side, side);
  }

  postName(p) {
    const l = p && this.sh.letterOf(p);
    return l ? 'post ' + l : 'the post';
  }

  take(key, T) {
    const old = this.own.get(key);
    if (old && old !== T) this.free(old);
    T.cmd = key;
    T.pin = null;
    this.own.set(key, T);
  }

  // After a load: the squad the player led, found by its lead soldier once organize() has made the teams again, with
  // the order he gave it. A lead who no longer leads a team (it fell apart) drops the order.
  reclaim() {
    const R = this.restored;
    if (!R) return;
    this.restored = null;
    const T = this.sh.teams.find(T => T.mates.includes(R.lead));
    if (!this.live(T) || !this.sh.world.ally(T.side, this.sh.me)) return;
    this.take('me', T);
    if (!R.pin) return;
    T.pin = { kind: R.pin.kind, p: R.pin.p, spot: R.pin.spot, fails: 0 };
    this.apply(T);
    this.sync();
  }

  // the team goes back to its side's director, which gives it a task on its next round
  free(T) {
    if (this.own.get(T.cmd) === T) this.own.delete(T.cmd);
    T.cmd = null;
    T.pin = null;
  }

  // The leader's squad: the one he has while it lives and is not far off, else the nearest free team of his side or a
  // teammate's (co-op players share rides, so they may lead each other's bots too).
  squadFor(key, b) {
    const sh = this.sh,
      side = this.sideOf(key),
      at = this.where(b);
    let T = this.own.get(key);
    if (T && !this.live(T)) {
      this.free(T);
      T = null;
    }
    if (T && Math.hypot(T.lead.x - at.x, T.lead.y - at.y) <= ORDERS.keep) return T;
    let best = null,
      bd = ORDERS.reach;
    for (const O of sh.teams) {
      const L = O.lead;
      if (O === T || O.cmd != null || !sh.world.ally(O.side, side) || !L || L.dead) continue;
      const d = Math.hypot(L.x - at.x, L.y - at.y);
      if (d < bd) {
        bd = d;
        best = O;
      }
    }
    if (!best) return T;
    this.take(key, best);
    return best;
  }

  // A player who spawned with a fireteam (a squad spawn spot) leads it. The spot stays picked on the deploy screen
  // when he takes a vehicle, a hero or a dropship instead, so the team has to be where his body is.
  possessed() {
    const sh = this.sh,
      T = sh.from?.squad,
      b = sh.body;
    if (!this.live(T) || !b || !sh.world.ally(T.side, sh.me) || (T.cmd != null && T.cmd !== 'me') || this.own.get('me') === T) return;
    const at = this.where(b);
    if (Math.hypot(T.lead.x - at.x, T.lead.y - at.y) <= ORDERS.reach) this.take('me', T);
  }

  // the play area (map units), or null when the map does not say
  play() {
    const g = this.sh.game,
      side = ((g.terrain?.size || 0) - 1) * 20,
      hi = g.map?.playMax || (side > 0 ? [side, side] : null);
    return hi ? { lo: g.map?.playMin || [0, 0], hi } : null;
  }

  inPlay(x, y) {
    const A = this.play();
    return !A || (x >= A.lo[0] && x <= A.hi[0] && y >= A.lo[1] && y <= A.hi[1]);
  }

  // Host: carry out an order. kind is follow, hold, point (take or guard the post p) or free; at is a spot to hold.
  order(key, kind, p = null, at = null) {
    const sh = this.sh,
      w = sh.world,
      b = this.bodyOf(key);
    if (kind === 'free') {
      const T = this.own.get(key);
      if (!this.live(T)) return this.tell(key, 'You lead no squad');
      const was = T.pin;
      T.pin = null;
      this.sync();
      return this.tell(key, was ? `Squad ${T.n}, carry on` : `Squad ${T.n} has no order to drop`);
    }
    if (!b) return this.tell(key, 'Deploy first to lead a squad');
    const T = this.squadFor(key, b);
    if (!T) return this.tell(key, 'No fireteam near you to lead');
    let pin;
    if (kind === 'point') {
      if (!p || p.locked) return this.tell(key, 'No command post there');
      pin = { kind: this.held(p, T.side) ? 'defend' : 'attack', p };
    } else if (kind === 'hold') {
      const A = at && this.play(),
        c = !at ? this.where(b) : A ? { x: Math.min(A.hi[0], Math.max(A.lo[0], at.x)), y: Math.min(A.hi[1], Math.max(A.lo[1], at.y)) } : at,
        o = w.nearestOpen(c.x, c.y, (T.lead.need & ~3) | 1) || { x: c.x, y: c.y };
      pin = { kind, p: null, spot: { x: o.x, y: o.y } };
    } else pin = { kind, p: null, spot: null };
    pin.fails = 0;
    T.pin = pin;
    this.apply(T);
    this.sync();
    const what =
      pin.kind === 'follow'
        ? 'follow me'
        : pin.kind === 'hold'
          ? at
            ? 'hold over there'
            : 'hold this position'
          : `${pin.kind === 'attack' ? 'take' : 'guard'} ${this.postName(p)}`;
    this.tell(key, `Squad ${T.n}, ${what}`, true);
  }

  apply(T) {
    const P = T.pin,
      sh = this.sh;
    sh.task(T, P.kind, P.p, null);
    P.ax = T.lead.x;
    P.ay = T.lead.y;
    T.spot = null;
    T.moveAt = 0;
    T.fails = 0;
    T.sAt = sh.world.time;
  }

  tell(key, text, ok = false) {
    const sh = this.sh;
    if (key === 'me') {
      sh.flash(text);
      if (ok) sh.sfx?.('tick');
    } else if (sh.game.shooterNet?.peers?.has(key)) sh.game.shooterNet.session.send(key, { k: 'sh-why', t: text });
  }

  // Host, every director round: finish, drop or renew pinned tasks.
  step() {
    const sh = this.sh,
      w = sh.world,
      net = sh.game.shooterNet;
    this.reclaim();
    for (const [key, T] of [...this.own]) {
      if (key !== 'me' && !net?.peers?.has(key)) {
        this.free(T);
        continue;
      }
      if (!this.live(T)) {
        this.free(T);
        this.tell(key, `Squad ${T.n} is down`);
        continue;
      }
      const P = T.pin;
      if (!P) continue;
      let done = '';
      if (P.kind === 'follow' && !this.bodyOf(key)) done = 'is on its own again';
      else if (P.p && P.p.locked) done = `cannot take ${this.postName(P.p)} now`;
      else if (P.kind === 'attack' && this.held(P.p, T.side) && !(P.p.taker >= 0 && !w.ally(P.p.taker, T.side)))
        done = `took ${this.postName(P.p)}`;
      else if (P.kind === 'defend' && !this.held(P.p, T.side)) {
        // the post it guarded fell: take it back
        P.kind = 'attack';
        P.fails = 0;
        this.apply(T);
        this.tell(key, `Squad ${T.n}, ${this.postName(P.p)} fell: retake it`);
      } else if (T.role !== P.kind || T.post !== P.p) {
        // the march gave the task up as stalled or out of reach: try once more, then report it
        if (++P.fails >= ORDERS.fails)
          done = P.p ? `cannot get to ${this.postName(P.p)}` : P.kind === 'follow' ? 'cannot keep up with you' : 'cannot get there';
        else this.apply(T);
      } else if (P.fails) {
        // only give-ups in a row count: a squad that got going again, or got there, starts over
        const g = P.p || P.spot,
          L = T.lead;
        if (
          Math.hypot(L.x - P.ax, L.y - P.ay) > ORDERS.progress ||
          (g && Math.hypot(L.x - g.x, L.y - g.y) <= (P.p ? P.p.radius || 100 : ORDERS.back * 2))
        )
          P.fails = 0;
      }
      if (done) {
        T.pin = null;
        this.tell(key, `Squad ${T.n} ${done}`);
      }
    }
    this.sync();
  }

  // Shooter.goalOf asks here first: undefined leaves the goal to it.
  goal(T) {
    const P = T.pin;
    if (P) {
      if (P.kind === 'hold') return P.spot;
      if (P.kind !== 'follow') return undefined;
      const b = this.bodyOf(T.cmd);
      if (!b) return null;
      const c = this.where(b);
      if (!P.spot || Math.hypot(c.x - P.cx, c.y - P.cy) > ORDERS.refollow) {
        const h = c.heading || 0;
        P.cx = c.x;
        P.cy = c.y;
        P.spot = this.sh.world.nearestOpen(c.x - Math.cos(h) * ORDERS.back, c.y - Math.sin(h) * ORDERS.back, (T.lead.need & ~3) | 1) || {
          x: c.x,
          y: c.y
        };
      }
      return P.spot;
    }
    if (T.role === 'attack' && T.post) {
      // a team already in the fight at the post is never called back out
      const R = this.assaults.get(T.side)?.get(T.post),
        r = R && !R.go && !this.closeIn(T) ? R.of.get(T) : null;
      if (r) return r;
    }
    return undefined;
  }

  // A pinned squad at a post fills part of what the director wants there.
  claim(side, asks) {
    for (const T of this.sh.teams) {
      if (!T.pin || T.side !== side || !T.post) continue;
      const A = asks.find(a => a.p === T.post && a.role === T.role);
      if (A && A.want > 0) A.want--;
    }
  }

  // --- gathering before an assault -------------------------------------------------------------------

  // After the director's round: teams sent at a strongly held post wait at a rally spot out of its reach until enough
  // of them are there to outnumber the defenders, or the first one there has waited long enough, then all go in.
  // Teams come at it from their own side: each waits on that side, sharing a rally with teams on much the same
  // bearing. A team already close in when the post turns strong keeps fighting, and the rest go in to it. A wave
  // that has broken (too few of the men who went in still alive) gathers again rather than feeding teams in.
  gather(side, asks) {
    const sh = this.sh,
      now = sh.world.time;
    let M = this.assaults.get(side);
    if (!M) this.assaults.set(side, (M = new Map()));
    const men = T => T.mates.filter(m => !m.dead).length;
    for (const A of asks) {
      if (A.role !== 'attack') continue;
      const on = sh.teams.filter(T => T.side === side && !T.pin && T.role === 'attack' && T.post === A.p && T.lead && !T.lead.dead),
        threat = A.threat || 0;
      let R = M.get(A.p);
      if (!on.length) {
        if (R && now - R.seen > GATHER.keep) M.delete(A.p);
        continue;
      }
      if (R) R.seen = now;
      else if (threat >= GATHER.threat) {
        const fighting = on.some(T => this.closeIn(T));
        M.set(
          A.p,
          (R = {
            at: now,
            first: 0,
            seen: now,
            go: fighting ? now || 1e-6 : 0,
            rallies: [],
            of: new Map(),
            wave: new Set(fighting ? on : [])
          })
        );
      }
      if (!R) continue;
      // teams merged away or sent elsewhere
      for (const T of R.of.keys()) if (!on.includes(T)) R.of.delete(T);
      for (const T of R.wave) if (!on.includes(T)) R.wave.delete(T);
      if (R.go) {
        for (const T of on) if (this.closeIn(T)) R.wave.add(T);
        if (now - R.go < GATHER.wait) continue;
        // the men who went in, wherever the fight holds them, and any that reached the post since
        let left = 0;
        for (const T of on) if (R.wave.has(T) || this.closeIn(T)) left += men(T);
        if (left >= threat * GATHER.broke) continue;
        Object.assign(R, { at: now, first: 0, go: 0, rallies: [], wave: new Set() });
        R.of.clear();
      }
      let n = 0,
        waits = false;
      for (const T of on) {
        if (this.closeIn(T)) continue;
        if (!R.of.has(T)) R.of.set(T, this.rallyFor(A.p, T, R.rallies));
        const r = R.of.get(T);
        if (!r) continue;
        waits = true;
        if (Math.hypot(T.lead.x - r.x, T.lead.y - r.y) <= GATHER.near) n += men(T);
      }
      if (n && !R.first) R.first = now;
      // go holds the time the teams went in; with no team able to walk to a rally there is nothing to wait for
      if (threat < GATHER.threat || !waits || n >= threat * GATHER.odds || (R.first && now - R.first >= GATHER.wait)) {
        R.go = now || 1e-6;
        R.wave = new Set(on);
      }
    }
    // a post that was taken (or locked) is no longer an attack
    for (const p of [...M.keys()]) if (!asks.some(A => A.p === p && A.role === 'attack')) M.delete(p);
  }

  closeIn(T) {
    return !!T.post && Math.hypot(T.lead.x - T.post.x, T.lead.y - T.post.y) < GATHER.close;
  }

  // A rally spot out of the post's reach on the side the team comes from, inside the play area and one its lead can
  // walk to; one a team on much the same bearing already has is shared. Null when there is none: the team goes in.
  rallyFor(p, T, rallies) {
    const w = this.sh.world,
      L = T.lead,
      need = (L.need & ~3) | 1,
      walks = r => !w.reaches || w.reaches(L.x, L.y, r.x, r.y, need),
      a0 = Math.atan2(L.y - p.y, L.x - p.x),
      off = a => Math.abs(Math.atan2(Math.sin(a - a0), Math.cos(a - a0)));
    for (const r of rallies) if (off(r.a) <= GATHER.arc && walks(r)) return r;
    for (const t of GATHER.turns) {
      const a = a0 + t,
        x = p.x + Math.cos(a) * GATHER.dist,
        y = p.y + Math.sin(a) * GATHER.dist,
        o = this.inPlay(x, y) && w.nearestOpen(x, y, need);
      // the open cell nearest may lie back in the post's reach, off the play area, or where the team cannot get
      if (!o || Math.hypot(o.x - p.x, o.y - p.y) < GATHER.close + GATHER.near || !this.inPlay(o.x, o.y) || !walks(o)) continue;
      const r = { x: o.x, y: o.y, a };
      rallies.push(r);
      return r;
    }
    return null;
  }

  // --- net ---------------------------------------------------------------------------------------------

  rec(T) {
    const net = this.sh.game.shooterNet,
      w = this.sh.world,
      P = T.pin,
      mates = [T.lead, ...T.mates.filter(m => m !== T.lead && !m.dead)];
    return {
      k: 'sh-sq',
      n: T.n,
      o: P ? P.kind : '',
      r: T.role || '',
      p: T.post ? w.points.indexOf(T.post) : -1,
      x: P && P.kind === 'hold' ? Math.round(P.spot.x) : 0,
      y: P && P.kind === 'hold' ? Math.round(P.spot.y) : 0,
      m: mates.map(m => net.idOf(m))
    };
  }

  // Host: tell each peer about its squad when it changes.
  sync() {
    const net = this.sh.game.shooterNet;
    if (!net || net.role !== 'host' || !net.session) return;
    for (const p of this.sent.keys()) if (!net.peers.has(p)) this.sent.delete(p);
    for (const p of net.peers) {
      const T = this.own.get(p),
        m = this.live(T) ? this.rec(T) : { k: 'sh-sq', n: 0 },
        s = JSON.stringify(m);
      if (this.sent.get(p) === s) continue;
      this.sent.set(p, s);
      net.session.send(p, m);
    }
  }

  // Host: an order from a peer.
  remote(peer, m) {
    const sh = this.sh,
      w = sh.world,
      now = w.time;
    if (!m || !KINDS.includes(m.o) || now < (this.peerAt.get(peer) ?? -1)) return;
    this.peerAt.set(peer, now + ORDERS.gap);
    const i = Math.floor(+m.p),
      p = Number.isInteger(i) && i >= 0 && i < w.points.length ? w.points[i] : null,
      at = m.h && Number.isFinite(+m.x) && Number.isFinite(+m.y) ? { x: +m.x, y: +m.y } : null;
    this.order(peer, m.o, p, at);
  }

  // Client: the squad the host says it leads.
  net(m) {
    this.view = m && +m.n > 0 ? m : null;
  }

  // Both: an order from this player's keys or map.
  give(kind, p = null, at = null) {
    const sh = this.sh;
    if (!sh.netClient) return this.order('me', kind, p, at);
    sh.game.shooterNet?.session?.send(0, {
      k: 'sh-sq',
      o: kind,
      p: p ? sh.world.points.indexOf(p) : -1,
      h: at ? 1 : 0,
      x: at ? Math.round(at.x) : 0,
      y: at ? Math.round(at.y) : 0
    });
    sh.sfx?.('tick');
  }

  // --- input ----------------------------------------------------------------------------------------------

  key(e) {
    const kind = pressed(e, 'SHOOTER_SQUAD_FOLLOW')
      ? 'follow'
      : pressed(e, 'SHOOTER_SQUAD_HOLD')
        ? 'hold'
        : pressed(e, 'SHOOTER_SQUAD_POST')
          ? 'point'
          : pressed(e, 'SHOOTER_SQUAD_FREE')
            ? 'free'
            : '';
    if (!kind) return false;
    if (kind === 'point' && this.sh.bigMap && this.sh.bigMap.style.display !== 'none') {
      this.startPick();
      return true;
    }
    if (kind !== 'point') {
      this.give(kind);
      return true;
    }
    const p = this.aimedPost();
    if (p) this.give('point', p);
    else this.sh.flash('Aim at a command post to send your squad there');
    return true;
  }

  // The post under the crosshair: one whose ring the aim point is in, else the one nearest the line of sight.
  aimedPost() {
    const sh = this.sh,
      w = sh.world,
      b = sh.body;
    if (!b) return null;
    const o = this.where(b),
      a = sh.aim,
      yaw = sh.yaw;
    let best = null,
      bs = Infinity;
    for (const p of w.points) {
      if (p.locked) continue;
      const r = p.radius || 100,
        inRing = a && Math.hypot(a.x - p.x, a.y - p.y) <= r * 1.2,
        d = Math.hypot(p.x - o.x, p.y - o.y),
        off = Math.abs(Math.atan2(Math.sin(Math.atan2(p.y - o.y, p.x - o.x) - yaw), Math.cos(Math.atan2(p.y - o.y, p.x - o.x) - yaw))),
        // a near post's ring covers a wider angle
        cone = Math.max(ORDERS.cone, Math.atan2(r, Math.max(1, d))),
        s = inRing ? -1 / (1 + d) : off <= cone && d <= ORDERS.far ? off : Infinity;
      if (s < bs) {
        bs = s;
        best = p;
      }
    }
    return best;
  }

  startPick() {
    const sh = this.sh,
      cv = sh.bigCv;
    if (!cv) return;
    if (!this.pickHooked) {
      this.pickHooked = true;
      cv.addEventListener('mousedown', e => this.mapPick(e));
    }
    this.picking = true;
    const hint = sh.bigMap.querySelector('.sh-maphint');
    if (hint) {
      this.hintWas ??= hint.textContent;
      hint.textContent = 'Click a command post, or a spot to hold, for your squad';
    }
    cv.style.pointerEvents = 'auto';
    cv.style.cursor = 'crosshair';
    if (document.pointerLockElement) document.exitPointerLock?.();
  }

  endPick() {
    const sh = this.sh,
      cv = sh.bigCv;
    this.picking = false;
    if (!cv) return;
    cv.style.pointerEvents = '';
    cv.style.cursor = '';
    const hint = sh.bigMap.querySelector('.sh-maphint');
    if (hint && this.hintWas != null) hint.textContent = this.hintWas;
  }

  // the world spot under a click on the big map, in the deploy map's frame it is drawn in
  mapSpot(e) {
    const sh = this.sh,
      r = sh.bigCv.getBoundingClientRect(),
      F = sh.mapFrame(sh.mapCv),
      sx = ((e.clientX - r.left) / r.width) * F.W,
      sy = ((e.clientY - r.top) / r.height) * F.W;
    let best = null,
      bd = ORDERS.pick;
    for (const p of sh.world.points) {
      if (p.locked) continue;
      const d = Math.hypot(F.X(p.x) - sx, F.Y(p.y) - sy);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    const x = F.lo[0] + (sx - F.ox) / F.k,
      y = F.lo[1] + (F.W - F.oy - sy) / F.k;
    // the margin around a map that is not square is no ground to hold
    return { p: best, x, y, off: x < F.lo[0] || x > F.hi[0] || y < F.lo[1] || y > F.hi[1] };
  }

  mapPick(e) {
    if (!this.picking) return;
    e.stopPropagation();
    e.preventDefault();
    const s = this.mapSpot(e);
    if (!s.p && s.off) return this.sh.flash('Click a command post, or open ground on the map');
    this.endPick();
    if (s.p) this.give('point', s.p);
    else this.give('hold', null, { x: s.x, y: s.y });
    this.sh.lock?.();
  }

  // --- HUD -------------------------------------------------------------------------------------------------

  // What to draw of this player's squad, from the team on the host or from the host's word on a client.
  viewOf() {
    const sh = this.sh;
    if (!sh.netClient) {
      const T = this.own.get('me');
      if (!this.live(T)) return null;
      const P = T.pin;
      return {
        n: T.n,
        kind: P ? P.kind : '',
        role: T.role,
        post: T.post,
        spot: P && P.kind === 'hold' ? P.spot : null,
        lead: T.lead,
        mates: T.mates.filter(m => !m.dead),
        T
      };
    }
    const V = this.view,
      net = sh.game.shooterNet;
    if (!V || !net) return null;
    const mates = (Array.isArray(V.m) ? V.m : []).map(id => net.byId.get(+id)).filter(u => u && !u.dead),
      w = sh.world;
    if (!mates.length) return null;
    return {
      n: +V.n,
      kind: String(V.o || ''),
      role: String(V.r || ''),
      post: w.points[+V.p] || null,
      spot: V.o === 'hold' ? { x: +V.x, y: +V.y } : null,
      lead: mates[0],
      mates,
      T: null
    };
  }

  line(V) {
    const name = this.postName(V.post),
      plan = { attack: `attacking ${name}`, defend: `defending ${name}`, hunt: 'hunting armour', push: 'pushing the front' },
      what =
        V.kind === 'follow'
          ? 'following you'
          : V.kind === 'hold'
            ? 'holding position'
            : V.kind === 'attack'
              ? `taking ${name}`
              : V.kind === 'defend'
                ? `guarding ${name}`
                : 'own plan, ' + (plan[V.role] || 'regrouping');
    return `Squad ${V.n} (${V.mates.length}): ${what}`;
  }

  keyText(id) {
    return keyName(keysOf(id)[0] || null);
  }

  drawHud() {
    const sh = this.sh;
    if (this.picking && (!sh.bigMap || sh.bigMap.style.display === 'none')) this.endPick();
    if (!sh.hud) return;
    if (!this.el) {
      const e = (this.el = document.createElement('div'));
      e.className = 'sh-hudtext';
      e.style.cssText = 'position:absolute;right:20px;bottom:228px;text-align:right;line-height:1.35;white-space:nowrap';
      e.innerHTML = '<div></div><div style="opacity:.7;font-size:.9em"></div>';
      sh.hud.appendChild(e);
    }
    const V = this.viewOf(),
      text = V ? this.line(V) : '',
      K = id => this.keyText(id),
      tip = !V
        ? ''
        : V.kind
          ? `${K('SHOOTER_SQUAD_FREE')}: release`
          : `${K('SHOOTER_SQUAD_FOLLOW')} follow, ${K('SHOOTER_SQUAD_HOLD')} hold, ${K('SHOOTER_SQUAD_POST')} post`,
      key = text + '|' + tip;
    if (key === this.shown) return;
    this.shown = key;
    this.el.style.display = text ? '' : 'none';
    this.el.firstChild.textContent = text;
    this.el.lastChild.textContent = tip;
    this.el.firstChild.style.color = V && V.kind ? GOLD : '';
  }

  // Gold marks over the player's squadmates and at the spot or post they were sent to; on a client, which has no
  // teams, also the badge over the squad's lead.
  drawTags(x, cam, at, W, H, dpr) {
    const V = this.viewOf();
    if (!V) return;
    const sh = this.sh,
      w = sh.world,
      put = (px, py, pz) => {
        _v.set(px, py, pz).project(cam);
        return _v.z > 1 || _v.z < -1 || Math.abs(_v.x) > 1 || Math.abs(_v.y) > 1 ? null : [(_v.x * 0.5 + 0.5) * W, (-_v.y * 0.5 + 0.5) * H];
      };
    x.save();
    x.fillStyle = GOLD;
    x.strokeStyle = 'rgba(0,0,0,0.8)';
    x.lineWidth = 1.5 * dpr;
    for (const m of V.mates) {
      if (m.inside || m === sh.body) continue;
      const d = Math.hypot(m.x - at.x, m.y - at.y);
      if (d > ORDERS.tags) continue;
      const s = put(m.x, m.y, m.z + (sh.heightOf ? sh.heightOf(m) : 12) * 1.3 + 2);
      if (!s) continue;
      const r = 4 * dpr;
      x.globalAlpha = Math.max(0.45, 1 - d / ORDERS.tags);
      x.beginPath();
      x.moveTo(s[0] - r, s[1] - r);
      x.lineTo(s[0] + r, s[1] - r);
      x.lineTo(s[0], s[1] + r * 0.6);
      x.closePath();
      x.fill();
      x.stroke();
    }
    if (!V.T && !V.lead.inside) {
      const d = Math.hypot(V.lead.x - at.x, V.lead.y - at.y),
        s = d >= 30 && d <= ORDERS.tags ? put(V.lead.x, V.lead.y, V.lead.z + (sh.heightOf ? sh.heightOf(V.lead) : 12) * 1.5 + 4) : null;
      if (s) {
        x.globalAlpha = Math.min(1, Math.max(0.35, 1.2 - d / ORDERS.tags));
        sh.squadBadge(x, s[0], s[1], { mates: V.mates, role: V.kind || V.role, mine: true }, 9 * dpr, dpr);
      }
    }
    const goal = V.kind === 'hold' ? V.spot : (V.kind === 'attack' || V.kind === 'defend') && V.post ? V.post : null;
    if (goal) {
      const z = (goal.z || heightAt(w.terrain, goal.x, goal.y)) + (V.spot ? 30 : 105),
        s = put(goal.x, goal.y, z);
      if (s) {
        const label = V.kind === 'hold' ? 'HOLD' : V.kind === 'attack' ? 'TAKE' : 'GUARD';
        x.globalAlpha = 0.95;
        x.font = `700 ${11 * dpr}px Arial,sans-serif`;
        x.textAlign = 'center';
        x.textBaseline = 'bottom';
        x.lineWidth = 3 * dpr;
        x.strokeText(label, s[0], s[1] - 7 * dpr);
        x.fillStyle = GOLD;
        x.fillText(label, s[0], s[1] - 7 * dpr);
        x.lineWidth = 1.5 * dpr;
        x.beginPath();
        x.moveTo(s[0] - 6 * dpr, s[1] - 5 * dpr);
        x.lineTo(s[0] + 6 * dpr, s[1] - 5 * dpr);
        x.lineTo(s[0], s[1] + 3 * dpr);
        x.closePath();
        x.fill();
        x.stroke();
      }
    }
    x.restore();
  }

  // On the big map: the squad's men ringed in gold, and the spot or post it was sent to.
  drawMap(x, F) {
    const V = this.viewOf();
    if (!V) return;
    x.save();
    x.strokeStyle = GOLD;
    x.lineWidth = 1.5;
    for (const m of V.mates) {
      x.beginPath();
      x.arc(F.X(m.x), F.Y(m.y), m === V.lead ? 5 : 3.5, 0, Math.PI * 2);
      x.stroke();
    }
    const goal = V.kind === 'hold' ? V.spot : (V.kind === 'attack' || V.kind === 'defend') && V.post ? V.post : null;
    if (goal) {
      const gx = F.X(goal.x),
        gy = F.Y(goal.y);
      x.setLineDash([4, 3]);
      x.beginPath();
      x.moveTo(F.X(V.lead.x), F.Y(V.lead.y));
      x.lineTo(gx, gy);
      x.stroke();
      x.setLineDash([]);
      x.lineWidth = 2;
      x.beginPath();
      x.arc(gx, gy, 11, 0, Math.PI * 2);
      x.stroke();
    }
    x.restore();
  }

  dispose() {
    this.endPick();
    this.el?.remove();
    this.el = null;
  }
}
