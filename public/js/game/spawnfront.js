// Battlefront: where a side's soldiers come back into the fight, and a moment of spawn protection once they are there.
// A spawn point scores by how far it is from where its side is fighting (its soldiers with a foe in reach), plus a
// cost for every foe standing close to it. Bots and the player's default spawn take the best point, so reinforcements
// neither trickle in far behind the line nor land in the enemy's sights; the deploy map marks the contested ones.
export const FRONT = {
  every: 1, // seconds a side's picture of the fight is kept
  fight: 600, // a soldier with a foe this close is fighting
  hot: 260, // foes this close to a spawn point contest it
  close: 130, // a foe this close would shoot the soldier as he lands
  foe: 450, // score cost of each foe near the point (a vehicle counts as three)
  pinned: 4000, // score cost of a foe at close range
  spread: 350, // bots choose among the points scored within this of the best
  keep: 250, // the player's default only moves to a point better by this much
  safe: 2.5 // seconds of spawn protection
};

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export class SpawnFront {
  constructor(sh) {
    this.sh = sh;
    this.seen = new Map();
  }

  // Who is where for one side, kept for a second: the foes it faces, and where it should land. That is its soldiers
  // in a fight; with no fight anywhere, the posts it does not hold, then simply the foes. Enemy turrets and armed
  // buildings do not move or make a front, but they shoot whoever lands beside them, so they count against a point.
  picture(side) {
    const sh = this.sh,
      w = sh.world;
    let P = this.seen.get(side);
    if (P && w.time < P.until) return P;
    const friends = [],
      foes = [],
      guns = [];
    for (const u of w.units) {
      if (u.dead || u.gone || u.inside || !(u.side >= 0) || u.side === w.wild || u.squad?.native) continue;
      if (u.structure || !(u.speed > 0)) {
        if ((u.weapon || u.guns?.length) && !w.ally(u.side, side)) guns.push(u);
        continue;
      }
      if (sh.isDummy?.(u.type)) continue;
      (w.ally(u.side, side) ? friends : foes).push(u);
    }
    const R2 = FRONT.fight * FRONT.fight;
    let aim = friends.filter(f => foes.some(e => (e.x - f.x) ** 2 + (e.y - f.y) ** 2 < R2));
    if (!aim.length) aim = (w.points || []).filter(p => !(p.side >= 0 && w.ally(p.side, side)) && !p.home);
    if (!aim.length) aim = foes;
    P = { until: w.time + FRONT.every, foes, aim, guns };
    this.seen.set(side, P);
    return P;
  }

  // Foes close to a spawn point, a vehicle or a gun emplacement counting as three; above zero the point is contested.
  // `shown` limits it to foes the player may know about (the maps), where bots weigh every foe.
  threat(side, p, shown = null) {
    let n = 0;
    if (!p) return n;
    const P = this.picture(side);
    for (const e of P.foes) if (dist(e, p) < FRONT.hot && (!shown || shown(e))) n += e.foot ? 1 : 3;
    for (const g of P.guns) if (dist(g, p) < FRONT.hot) n += 3;
    return n;
  }

  contested(side, p, shown = null) {
    return this.threat(side, p, shown) > 0;
  }

  // Lower is better: the way to the nearest fight, and the foes waiting there.
  score(side, p) {
    const P = this.picture(side);
    let s = 0,
      far = Infinity;
    for (const e of P.foes) {
      const d = dist(e, p);
      if (d < FRONT.hot) s += (e.foot ? 1 : 3) * FRONT.foe;
      if (d < FRONT.close) s += FRONT.pinned;
    }
    for (const g of P.guns) if (dist(g, p) < FRONT.hot) s += 3 * FRONT.foe;
    for (const a of P.aim) far = Math.min(far, dist(a, p));
    return s + (far < Infinity ? far : 0);
  }

  ranked(side, spots) {
    return spots.map((p, i) => ({ p, i, s: this.score(side, p) })).sort((a, b) => a.s - b.s || a.i - b.i);
  }

  // The player's default spawn point: the best one, though the one already shown stays unless another is clearly
  // better, so the highlight does not hop between two posts while the player reads the screen.
  choose(side, spots, keep = null) {
    if (!spots.length) return null;
    const rows = this.ranked(side, spots),
      k = keep && rows.find(r => r.p === keep);
    return k && k.s <= rows[0].s + FRONT.keep ? keep : rows[0].p;
  }

  // A bot's spawn point: one of those close to the best, the better ones more often, so a side's respawns do not
  // all pile onto one post.
  pick(side, spots) {
    if (!spots.length) return null;
    const rows = this.ranked(side, spots),
      near = rows.filter(r => r.s <= rows[0].s + FRONT.spread),
      wt = near.map((_, i) => 1 / (i + 1));
    let r = Math.random() * wt.reduce((a, b) => a + b, 0);
    for (let i = 0; i < near.length; i++) if ((r -= wt[i]) <= 0) return near[i].p;
    return near[0].p;
  }

  // Spawn protection: no damage for a moment after landing, so a soldier is not shot before he can see where he is.
  // It rides on the world's own invulnerability, so every kind of damage respects it; firing, casting an ability
  // or getting into a vehicle ends it early, so it cannot be used to win a fight or to outlive a wrecked ride. Kept apart from any longer invulnerability the unit has from elsewhere.
  protect(u, secs = FRONT.safe) {
    if (!u || u.dead) return;
    const S = u.spawnSafe,
      until = this.sh.world.time + secs,
      was = S && u.invulnUntil === S.until ? S.was : u.invulnUntil;
    u.spawnSafe = { until, was };
    if (!(u.invulnUntil > until)) u.invulnUntil = until;
  }

  safe(u) {
    return !!u && !!u.spawnSafe && u.spawnSafe.until > this.sh.world.time;
  }

  fired(u) {
    const S = u && u.spawnSafe;
    if (!S) return;
    u.spawnSafe = null;
    if (u.invulnUntil === S.until) u.invulnUntil = S.was;
  }

  // Deploy map: a pulsing red ring round every spawn point with foes close to it.
  drawContested(x, F, spots, t) {
    const side = this.sh.me,
      flow = this.sh.flow,
      // a cloaked or unseen foe must not light a ring the radar keeps dark
      shown = e => (flow ? flow.shows(e) : !e.cloaked);
    x.lineWidth = 2;
    for (const p of spots) {
      if (!this.contested(side, p, shown)) continue;
      x.strokeStyle = `rgba(255,74,50,${0.55 + 0.35 * Math.sin(t * 6)})`;
      x.setLineDash([4, 3]);
      x.beginPath();
      x.arc(F.X(p.x), F.Y(p.y), 19, 0, Math.PI * 2);
      x.stroke();
      x.setLineDash([]);
    }
  }

  // HUD: a draining bar while the player's soldier is protected.
  drawHud(u) {
    const sh = this.sh;
    let el = this.el;
    const on = this.safe(u);
    if (!el) {
      if (!on || !sh.hud) return;
      el = this.el = document.createElement('div');
      el.style.cssText =
        'position:absolute;left:50%;top:62%;transform:translateX(-50%);font:700 12px "EmpireAtWar-Bold","Segoe UI",sans-serif;letter-spacing:2px;color:#9fe0ff;text-align:center;pointer-events:none;text-shadow:0 1px 2px #000';
      el.innerHTML =
        'SPAWN PROTECTION<div style="height:3px;margin-top:4px;background:rgba(159,224,255,0.25)"><i style="display:block;height:100%;background:#9fe0ff"></i></div>';
      sh.hud.appendChild(el);
    }
    el.style.display = on ? 'block' : 'none';
    if (on) el.querySelector('i').style.width = `${Math.max(0, Math.min(1, (u.spawnSafe.until - sh.world.time) / FRONT.safe)) * 100}%`;
  }
}
