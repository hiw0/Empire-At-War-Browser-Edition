import { db } from '../gamedata.js';
import { putInside } from './landbase.js';

// Battlefront's own part of a land battle save. The land save already holds every squad, so this keeps only what the
// mode adds on top: tickets and their history, the conquest record, the played soldier, vehicle crews, the sky fleet
// and the scores. Things the mode works out again within a few seconds are left out: bot fireteams and roles
// (organize), crew claims (claimCrews), the respawn queues (respawnBots) and dropships still in the air, whose bots
// simply respawn again and whose player gets the deploy screen. Units are named by the land save's own references
// (ref out, thing back in), so this file knows nothing of how squads are numbered.

const r1 = v => Math.round(v * 10) / 10;
const LEDGER_KEEP = 40;

// The unit the player is in now: his body, or the one waiting in a landed dropship's bay to walk out.
function playerUnit(sh) {
  if (sh.state === 'alive' && sh.body && !sh.body.dead) return sh.body;
  const F = sh.waves?.room?.F;
  if (F && F.inside) for (const [e, u] of F.inside) if (e.who === 'me' && u && !u.dead) return u;
  return null;
}

// The fireteam the player leads and his order to it: intent the director cannot work out again. Named by its lead
// soldier, since the teams themselves are made again by organize() after a load.
function squadSnapshot(sh, ref) {
  const T = sh.orders?.own.get('me'),
    L = T && T.lead && !T.lead.dead ? ref(T.lead) : null;
  if (!L) return null;
  const P = T.pin,
    pts = sh.world.points || [];
  return {
    lead: L,
    pin: P ? { kind: P.kind, p: P.p ? pts.indexOf(P.p) : -1, spot: P.spot ? [r1(P.spot.x), r1(P.spot.y)] : null } : null
  };
}

export function shooterSnapshot(sh, ref) {
  const w = sh.world,
    C = sh.conquest,
    body = playerUnit(sh),
    g = sh.gun;
  const crews = [];
  for (const q of sh.crewed) {
    if (!q.members.length || !q.crew) continue;
    const at = ref(q),
      inn = q.crew.in && q.crew.in !== sh.body && !q.crew.in.dead ? ref(q.crew.in) : null,
      gun = q.crew.gunner && q.crew.gunner !== sh.body && !q.crew.gunner.dead ? ref(q.crew.gunner) : null;
    if (at && (inn || gun)) crews.push([at, inn, gun]);
  }
  let conquest = null;
  if (C) {
    const units = [];
    for (const u of w.units) {
      const gid = !u.dead && !u.gone ? C.byUnit.get(u) : undefined;
      const r = gid !== undefined && ref(u);
      if (r) units.push([r, gid]);
    }
    conquest = {
      ready: !!C.ready,
      pools: C.ready ? [...C.pools.values()].map(P => [P.gid, P.lives]) : [],
      start: C.start ? [...C.start] : [],
      crewed: [...sh.crewed]
        .filter(q => C.crewed.has(q))
        .map(ref)
        .filter(Boolean),
      units
    };
  }
  // the best bots' lines, and always the player's own, which the end of battle table and its awards go on adding to
  const ledger = [...sh.ledger]
    .filter(([k]) => k !== 'me')
    .map(([k, r]) => ({ ...r, key: (k && !k.dead && ref(k)) || null }))
    .sort((p, q) => q.kills + q.vkills * 2 + q.caps - (p.kills + p.vkills * 2 + p.caps))
    .slice(0, LEDGER_KEEP);
  if (sh.ledger.has('me')) ledger.push({ ...sh.ledger.get('me'), key: 'me' });
  const names = [];
  for (const [u, n] of sh.names) {
    const r = u && !u.dead && ref(u);
    if (r) names.push([r, n]);
  }
  const dummies = [...sh.dummyOf].map(([t, L]) => [t.name, [...L].map(([k, n]) => [k.name, n])]);
  return {
    v: 1,
    tickets: sh.tickets ? sh.tickets.slice() : null,
    start: sh.ticketStart,
    cap: sh.fieldCap(),
    history: sh.history.map(h => h.map((v, i) => (i ? v : r1(v)))),
    historyAt: r1(sh.historyAt),
    bleedAt: r1(sh.bleedAt),
    low: Object.keys(sh.lowWarned),
    score: {
      kills: sh.kills,
      deaths: sh.deaths,
      assists: sh.assists,
      caps: sh.caps,
      match: sh.matchScore,
      heads: sh.stats.heads,
      vehicles: sh.stats.vehicles,
      heroAt: sh.heroAt,
      heroSaid: !!sh.heroSaid
    },
    losses: sh.losses.slice(),
    ledger,
    names,
    nameCount: sh.nameCount.slice(),
    dummies,
    player: {
      state: body ? 'alive' : 'deploy',
      ...(sh.state === 'command' ? { command: true } : {}),
      body: body ? ref(body) : null,
      ride: body && sh.rideQ ? ref(sh.rideQ) : null,
      gun: body && sh.gunQ ? ref(sh.gunQ) : null,
      post: body && sh.post && !sh.post.dead ? ref(sh.post) : null,
      role: sh.role,
      yaw: +(sh.yaw || 0).toFixed(3),
      pitch: +(sh.pitch || 0).toFixed(3),
      third: !!sh.third,
      // the gun and grenades of a soldier still in a dropship's bay are fresh, not those of the one before
      nades: body && body === sh.body ? sh.nades : null,
      weapon:
        body && body === sh.body
          ? {
              kind: g.kind,
              heat: +g.heat.toFixed(3),
              hot: !!g.hot,
              ammo: g.ammo,
              ...(g.reloadAt ? { reload: r1(Math.max(0, g.reloadAt - w.time)) } : {})
            }
          : null,
      readyIn: r1(Math.max(0, (sh.readyAt || 0) - w.time)),
      // a reserve hero he called in to play, whose dropship the land save brings down again
      hero:
        !body && sh.heroLanding && sh.heroLanding.until > w.time
          ? { unit: sh.heroLanding.unit.name, left: r1(sh.heroLanding.until - w.time) }
          : null
    },
    crews,
    conquest,
    squad: squadSnapshot(sh, ref),
    safe: w.units
      .filter(u => !u.dead && u.spawnSafe && u.spawnSafe.until > w.time && ref(u))
      .map(u => [ref(u), r1(u.spawnSafe.until - w.time), u.spawnSafe.was > w.time ? r1(u.spawnSafe.was - w.time) : 0]),
    // the hulls a low detail level keeps off screen (spare) too, so a load at another level shows the whole fleet
    sky: sh.sky?.planned ? [...sh.sky.ships.map(S => [S.side, (S.type || S.list[0]).name, S.x, S.y, S.z, S.heading]), ...(sh.sky.spare || [])] : null,
    // which sides have sent a wave already: raiders under an enemy orbit drop only their first (orbitfront.js)
    sent: (sh.waves?.sent || []).map(n => (n > 0 ? 1 : 0))
  };
}

// Puts a saved Battlefront battle back, once the land save has made its squads again (squads: what it made, in
// save order; thing: a saved reference back to a unit or squad).
export function restoreShooter(sh, s, thing, squads) {
  if (!s || typeof s !== 'object') return;
  const w = sh.world,
    C = sh.conquest,
    K = s.conquest,
    unit = r => {
      const u = r ? thing(r) : null;
      return u && !u.dead && u.squad ? u : null;
    },
    squad = r => {
      const q = r ? thing(r) : null;
      return q && q.members && q.members.length ? q : null;
    };
  // The load makes its squads as saved, without the mode's spawn hook: crew seats and the longer range come back
  // here, and none of them is trimmed for being over the field cap.
  for (const q of squads || []) {
    if (!q || !q.members?.length) continue;
    sh.kept.add(q);
    sh.made(q);
  }
  for (const [t, L] of s.dummies || []) {
    const T = db.type(t);
    if (!T || !Array.isArray(L)) continue;
    const M = new Map();
    for (const [k, n] of L) if (db.type(k)) M.set(db.type(k), +n || 0);
    if (M.size) sh.dummyOf.set(T, M);
  }
  if (Array.isArray(s.tickets) && sh.tickets) s.tickets.forEach((t, i) => i < sh.tickets.length && (sh.tickets[i] = Math.max(0, +t || 0)));
  if (s.start > 0) sh.ticketStart = s.start;
  if (s.cap > 0) sh.savedCap = s.cap;
  if (Array.isArray(s.history)) sh.history = s.history.filter(Array.isArray).map(h => h.map(v => +v || 0));
  sh.historyAt = +s.historyAt || 0;
  sh.bleedAt = +s.bleedAt || 0;
  for (const k of s.low || []) sh.lowWarned[k] = true;
  const S = s.score || {};
  sh.kills = S.kills || 0;
  sh.deaths = S.deaths || 0;
  sh.assists = S.assists || 0;
  sh.caps = S.caps || 0;
  sh.matchScore = S.match || 0;
  sh.stats.heads = S.heads || 0;
  sh.stats.vehicles = S.vehicles || 0;
  if (S.heroAt !== undefined) sh.heroAt = S.heroAt;
  sh.heroSaid = !!S.heroSaid;
  if (Array.isArray(s.losses)) sh.losses = s.losses.map(n => +n || 0);
  // a fallen bot's line stays on the end of battle table under a key of its own
  for (const { key, ...rec } of s.ledger || []) sh.ledger.set(key === 'me' ? 'me' : unit(key) || {}, rec);
  for (const [r, n] of s.names || []) {
    const u = unit(r);
    if (u) sh.names.set(u, n);
  }
  if (Array.isArray(s.nameCount)) sh.nameCount = s.nameCount.slice();
  if (Array.isArray(s.sent) && sh.waves?.sent) s.sent.forEach((n, i) => n > 0 && (sh.waves.sent[i] = 1));
  // the strikes' state came back with the land game: the orbit's gating and opening barrage are done (orbitstrike.js)
  sh.orbit?.restored();

  // The conquest record: which company each soldier belongs to, and which vehicles already had a crewman sent.
  if (C && K) {
    for (const r of K.crewed || []) {
      const q = squad(r);
      if (q) C.crewed.add(q);
    }
    for (const [r, gid] of K.units || []) {
      const u = unit(r);
      if (u) C.byUnit.set(u, gid);
    }
  }

  // The played soldier, back in the vehicle or gun seat he had.
  const P = s.player || {},
    body = P.state === 'alive' ? unit(P.body) : null;
  if (P.role) sh.role = P.role;
  if (P.third !== undefined) sh.third = !!P.third;
  if (body) {
    // a load is no deploy: no fly-in from the sky
    sh.landingIn = true;
    sh.possess(body.squad, body, P.role === 'hero');
    const ride = squad(P.ride),
      gun = squad(P.gun);
    if (ride && ride.crew && !ride.crew.in) sh.drive(ride);
    else if (gun && gun.crew && !gun.crew.gunner && gun !== sh.rideQ) sh.takeGun(gun);
    if (Number.isFinite(P.nades)) sh.nades = Math.max(0, Math.min(sh.nades, P.nades));
    const g = sh.gun,
      was = P.weapon;
    if (was && was.kind === g.kind) {
      if (g.kind === 'heat') {
        g.heat = Math.max(0, Math.min(1, +was.heat || 0));
        g.hot = !!was.hot;
      } else {
        g.ammo = Math.max(0, Math.min(g.max, +was.ammo || 0));
        // a launcher saved mid reload goes on reloading; one saved empty starts again, as only a shot starts it
        if (was.reload > 0) g.reloadAt = w.time + Math.min(10, +was.reload);
        else if (!g.ammo) sh.reload();
      }
    }
    // back inside the bunker or turret he was firing from: one on a build site the land save put him in already
    const h = P.post && !sh.seated() ? thing(P.post) : null;
    if (h && !h.dead && h.slots && (body.inside === h || putInside(w, body.squad, h)) && body.inside === h) {
      body.gunner = false;
      sh.post = h;
    }
    if (Number.isFinite(P.yaw)) sh.yaw = sh.P.yaw = P.yaw;
    if (Number.isFinite(P.pitch)) sh.pitch = P.pitch;
  } else {
    // back to the commander's view he was in, the way its own Deploy menu leaves it (the first tick opens it), or
    // else to the deploy screen
    sh.state = P.command && sh.ov?.on ? 'dead' : 'deploy';
    sh.deadAt = -1e9;
    sh.lastCam = null;
    sh.readyAt = w.time + Math.max(0, +P.readyIn || 0);
    const H = P.hero && db.type(P.hero.unit);
    if (H && P.hero.left > 0) sh.heroLanding = { unit: H, until: w.time + Math.min(+P.hero.left, 90) };
  }
  // the opening fly-over is for the start of a battle
  sh.introAt = 1;
  sh.introUntil = 0;

  for (const [qr, cr, gr] of s.crews || []) {
    const q = squad(qr);
    if (!q || !q.crew) continue;
    const c = unit(cr),
      g = unit(gr);
    if (c && c !== sh.body && !q.crew.in && sh.rideQ !== q) sh.board(c, q);
    if (g && g !== sh.body && g !== c && !q.crew.gunner && sh.gunQ !== q) sh.seat(g, q);
  }

  // The companies' lives: the pools are built from the campaign's companies as at the start, then given what was left.
  if (C && K && K.ready) {
    sh.conquestSetup();
    if (C.ready) {
      for (const [gid, lives] of K.pools || []) {
        const pool = C.pools.get(gid);
        if (pool) pool.lives = Math.max(0, +lives || 0);
      }
      if (Array.isArray(K.start) && K.start.length) C.start = new Map(K.start);
      if (s.start > 0) sh.ticketStart = s.start;
      // conquestSetup counted the starts from the lives left now; the bars measure against the battle's real ones
      sh.ticketStarts = sh.tickets.map((_, i) => C.start.get(i) || sh.ticketStart);
      sh.conquestTally();
    }
  }

  // The ships stay where they were, rather than be placed again from homes that may have changed hands.
  // spawn protection still running: firing must still end it (the land save keeps only the invulnerability)
  for (const [r, left, was] of Array.isArray(s.safe) ? s.safe : []) {
    const u = unit(r);
    if (!u || !(+left > 0)) continue;
    u.spawnSafe = { until: w.time + +left, was: +was > 0 ? w.time + +was : 0 };
    if (!(u.invulnUntil > u.spawnSafe.until)) u.invulnUntil = u.spawnSafe.until;
  }
  // the player's squad is taken again once organize() has made the teams (SquadOrders.step)
  const Q = s.squad,
    lead = Q && unit(Q.lead);
  if (lead && sh.orders) {
    const pin = Q.pin && typeof Q.pin.kind === 'string' ? Q.pin : null,
      p = pin && pin.p >= 0 ? (w.points || [])[pin.p] || null : null;
    sh.orders.restored = {
      lead,
      pin:
        pin && (p || pin.kind === 'follow' || (pin.kind === 'hold' && Array.isArray(pin.spot)))
          ? { kind: pin.kind, p, spot: pin.spot ? { x: +pin.spot[0] || 0, y: +pin.spot[1] || 0 } : null }
          : null
    };
  }

  const F = sh.sky;
  if (F && Array.isArray(s.sky) && !F.planned && F.on()) {
    F.prepare();
    F.planned = true;
    for (const r of s.sky) if (Array.isArray(r) && r.length >= 6) F.add(r.map((v, i) => (i === 1 ? String(v) : +v || 0)));
  }
}
