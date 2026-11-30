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
  fails: 2, // a pinned task the squad gave up on this often is dropped
  pick: 26, // map units (of the deploy map's frame) a map click may miss a post by
  gap: 0.25, // seconds between a peer's orders
  tags: 900 // squadmate marks are drawn this close
};
export const GATHER = {
  threat: 3, // foes at a post that make it strongly held
  odds: 1.25, // attackers gathered per foe at the post to go in at once
  wait: 20, // seconds the first team at the rally waits for the rest
  dist: 480, // the rally spot lies this far from the post, out of its guard reach (TEAM.guard 350)
  near: 120, // a team whose lead is this close to the rally has gathered
  keep: 10, // seconds an assault is remembered with no team on it
  broke: 0.5 // a wave that went in a wait ago with fewer men than this per foe left near the post has broken
};
const KINDS = ['follow', 'hold', 'point', 'free'],
  GOLD = '#ffd76a',
  _v = new THREE.Vector3();

export class SquadOrders {
  constructor(sh) {
    this.sh = sh;
    this.own = new Map(); // who leads ('me' for the local player, else the peer) -> team
    this.assaults = new Map(); // side -> Map(post -> { rally, at, first, seen, go: when the teams went in, or 0 })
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

  // the team goes back to its side's director, which gives it a task on its next round
  free(T) {
    if (this.own.get(T.cmd) === T) this.own.delete(T.cmd);
    T.cmd = null;
    T.pin = null;
  }

  // The leader's squad: the one he has while it lives and is not far off, else the nearest free team of his side.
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
      if (O === T || O.cmd != null || O.side !== side || !L || L.dead) continue;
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

  // A player who spawned with a fireteam (a squad spawn spot) leads it.
  possessed() {
    const T = this.sh.from?.squad;
    if (this.live(T) && T.side === this.sh.me && (T.cmd == null || T.cmd === 'me') && this.own.get('me') !== T) this.take('me', T);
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
      const c = at || this.where(b),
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
      else if (T.role !== P.kind || T.post !== P.p) {
        // the march gave the task up as stalled or out of reach: try once more, then report it
        if (++P.fails >= ORDERS.fails)
          done = P.p ? `cannot get to ${this.postName(P.p)}` : P.kind === 'follow' ? 'cannot keep up with you' : 'cannot get there';
        else this.apply(T);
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
      const R = this.assaults.get(T.side)?.get(T.post);
      if (R && !R.go) return R.rally;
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
  // An assault that has broken (too few attackers left at the post) gathers again rather than feeding teams in.
  gather(side, asks) {
    const sh = this.sh,
      now = sh.world.time;
    let M = this.assaults.get(side);
    if (!M) this.assaults.set(side, (M = new Map()));
    for (const A of asks) {
      if (A.role !== 'attack') continue;
      const on = sh.teams.filter(T => T.side === side && !T.pin && T.role === 'attack' && T.post === A.p && T.lead && !T.lead.dead);
      let R = M.get(A.p);
      if (!on.length) {
        if (R && now - R.seen > GATHER.keep) M.delete(A.p);
        continue;
      }
      if (R) R.seen = now;
      else if ((A.threat || 0) >= GATHER.threat) M.set(A.p, (R = { rally: this.rallyFor(A.p, on), at: now, first: 0, seen: now, go: 0 }));
      if (!R) continue;
      const men = T => T.mates.filter(m => !m.dead).length;
      if (R.go) {
        if (now - R.go < GATHER.wait) continue;
        let close = 0;
        for (const T of on) if (Math.hypot(T.lead.x - A.p.x, T.lead.y - A.p.y) < GATHER.dist * 0.75) close += men(T);
        if (close >= (A.threat || 0) * GATHER.broke) continue;
        Object.assign(R, { rally: this.rallyFor(A.p, on), first: 0, go: 0 });
      }
      let n = 0;
      for (const T of on) if (Math.hypot(T.lead.x - R.rally.x, T.lead.y - R.rally.y) <= GATHER.near) n += men(T);
      if (n && !R.first) R.first = now;
      // go holds the time the teams went in
      if ((A.threat || 0) < GATHER.threat || n >= A.threat * GATHER.odds || (R.first && now - R.first >= GATHER.wait)) R.go = now || 1e-6;
    }
    // a post that was taken (or locked) is no longer an attack
    for (const p of [...M.keys()]) if (!asks.some(A => A.p === p && A.role === 'attack')) M.delete(p);
  }

  // out of the post's reach, on the side the teams come from
  rallyFor(p, teams) {
    const w = this.sh.world;
    let cx = 0,
      cy = 0;
    for (const T of teams) {
      cx += T.lead.x / teams.length;
      cy += T.lead.y / teams.length;
    }
    const d = Math.hypot(cx - p.x, cy - p.y) || 1,
      x = p.x + ((cx - p.x) / d) * GATHER.dist,
      y = p.y + ((cy - p.y) / d) * GATHER.dist,
      L = teams[0].lead;
    return w.nearestOpen(x, y, (L.need & ~3) | 1) || { x, y };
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
    return { p: best, x: F.lo[0] + (sx - F.ox) / F.k, y: F.lo[1] + (F.W - F.oy - sy) / F.k };
  }

  mapPick(e) {
    if (!this.picking) return;
    e.stopPropagation();
    e.preventDefault();
    const s = this.mapSpot(e);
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

  dispose() {
    this.endPick();
    this.el?.remove();
    this.el = null;
  }
}
