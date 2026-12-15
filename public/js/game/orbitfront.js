import { db } from '../gamedata.js';
import { gfx } from '../gfx.js';
import { orbitOf, roleOf, ORBIT, bigShip, bombardShips, armed } from './orbitstate.js';
import { OrbitStrikes } from './orbitstrike.js';
import { enableBombard } from './landbase.js';

// Battlefront: what the orbit above a ground battle means for each side (see orbitstate.js). Every method answers
// undefined without a record, so its hook keeps the old behaviour: a plain skirmish, or the "Orbit rules" setting off.
export class OrbitFront {
  constructor(sh) {
    this.sh = sh;
    this.rec = sh.cfg?.orbit !== false ? orbitOf(sh.game?.setup) : null;
    this.el = null;
    this.net = false;
    this.strikes = new OrbitStrikes(this);
  }

  // Orbital strikes (orbitstrike.js): host tick, client tick, the strike key, a peer's call, the host's events.
  tick() {
    this.strikes.tick();
  }

  clientTick(dt) {
    this.strikes.clientTick(dt);
  }

  call() {
    return this.strikes.call();
  }

  remoteCall(peer, m) {
    return this.strikes.remoteCall(peer, m);
  }

  netEvent(ev) {
    this.strikes.netEvent(ev);
  }

  chip() {
    this.strikes.chip();
  }

  // whether a side's AI is kept off a ready strike ('orbital' or 'bomb', either without one) for its player just now
  held(s, kind) {
    return this.strikes.heldBack(s, kind);
  }

  // a restored battle: its strikes were saved with the land game, gating them again would hand out a second barrage.
  // s is what saved() gave: the sky battle's losses, which the load's new sky leaves out (orbitSkyPlan).
  restored(s) {
    this.strikes.gated = true;
    if (!s || typeof s !== 'object') return;
    if (Array.isArray(s.dead)) this.skyDead = s.dead.map(L => (Array.isArray(L) ? L.map(String) : []));
    if (Array.isArray(s.off)) this.bombardLost = new Set(s.off.filter(Number.isInteger));
  }

  // For the land save (shootersave.js): each side's hulls lost in the sky battle, and the sides whose bombardment
  // went with them. A load builds the sky again from the record, so without them every lost hull would fly again.
  saved() {
    const dead = this.skyDead || [],
      off = [...(this.bombardLost || [])];
    return dead.some(L => L?.length) || off.length ? { dead: Array.from(dead, L => (L || []).slice()), off } : null;
  }

  dispose() {
    this.strikes.dispose();
  }

  // Host: the record as clients get it (sh-all), with the host's word on its waves: whether it has
  // shuttles on at all, and which sides have already sent a wave (raiders walk in after their first). A client that
  // joins late was shown none of the dropships that tell it so.
  netOut() {
    const W = this.sh.waves;
    return this.rec ? { ...this.rec, wv: { on: !!W?.on(), sent: (W?.sent || []).map(n => (n > 0 ? 1 : 0)) } } : null;
  }

  // Client: the host's record (null when its "Orbit rules" are off or the battle has none). The host decides, as for
  // the shuttle and the sky, so a client's HUD always matches the hulls the host put in its sky.
  netRec(rec) {
    this.rec = rec && typeof rec === 'object' && Array.isArray(rec.teams) ? rec : null;
    this.net = true;
    const wv = this.rec?.wv,
      W = this.sh.waves;
    this.hostOn = wv?.on !== false;
    if (W && Array.isArray(wv?.sent)) wv.sent.forEach((n, s) => n > 0 && (W.sent[s] ||= 1));
  }

  team(s) {
    return this.sh.game?.teams?.[s];
  }

  role(s) {
    const R = this.rec,
      t = this.team(s);
    // a client knows nothing until the host's word comes in
    if (this.sh.netClient && !this.net) return null;
    return R && R.teams?.[t] ? roleOf(R, t, t === R.defender) : null;
  }

  // The ship types a side shows in its sky, best first: its real warships in orbit (else its station), none when it
  // has none there. An open orbit keeps today's choice. Allies on one team share the first side's hulls (shipOf).
  ships(s) {
    const role = this.role(s);
    if (!role || role === 'open') return undefined;
    const g = this.sh.game,
      t = this.team(s),
      T = this.rec.teams[t];
    if (!ORBIT[role].sky || g.teams.indexOf(t) !== s) return [];
    const names = T.ships.length ? T.ships : [T.station];
    return [...new Set(names.map(n => db.type(n)).filter(Boolean))];
  }

  // The sky over the battle (skywar.js, skybattle.js) under the orbit rules: see orbitSkyPlan.
  skyPlan(s) {
    return orbitSkyPlan(this.sh, s);
  }

  // Whether this battle's sky follows a record: a galactic battle then has one after all (skywar.js
  // noSkyShipsInConquest). A client waits for the host's word, which may be that there is none. An orbit nobody
  // holds has nothing up there to show, so a galactic battle under it keeps its empty sky.
  skyOn() {
    return !!this.rec && !(this.sh.netClient && !this.net) && this.rec.teams.some(armed);
  }

  // The sky battle's fleets (skybattle.js start, on the host or alone) from the orbit instead of the faction's usual
  // ones: each side flies its real hulls, best first, as many as its role shows, the Tweaks setting allows and the duels
  // have room for. The rest wait in orbit (reserve) and are the only ships that replace a loss; a side with none flies
  // none. info.orbit tells every screen so: clients run the host's info, so all fly the same fleets. Nothing without a
  // record.
  fillSky(info, perType) {
    const plans = info.plan.map(P => this.skyPlan(P.side));
    if (!plans.some(Boolean)) return;
    info.orbit = 1;
    info.plan.forEach((P, i) => {
      const O = plans[i];
      if (!O) return;
      const room = Math.max(0, Math.min(O.show, perType, info.edges?.length ?? 4));
      P.ships = O.hulls.slice(0, room);
      P.reserve = O.hulls.slice(room);
    });
  }

  // The sky battle lost one of a side's hulls (skybattle.js died, on every screen at the same tick; p is the side's
  // plan, battle the SkyBattle). When that was the side's last ship able to bombard (its faction's
  // Bombardment_Required_Orbital_Ships) up there, coming back or still waiting in orbit, its orbital bombardment goes
  // with it: once, decided on the host (clients see the charge through orbitstrike's 'orc').
  skyLost(side, type, p, battle) {
    const sh = this.sh,
      w = sh.world,
      listed = bombardShips(db.faction(sh.game.factions[side])),
      can = t => !!t && listed.includes(String(t.name).toUpperCase());
    // every screen keeps the loss: a load leaves it out of the sky (saved)
    if (type) ((this.skyDead ||= [])[side] ||= []).push(type.name);
    if (sh.netClient || !can(type) || (this.bombardLost ||= new Set()).has(side)) return;
    const left = [...(p.live || []).map(l => l.type), ...(battle.lost || []).filter(L => L.p === p).map(L => L.type), ...(p.reserve || [])];
    if (left.some(can)) return;
    this.bombardLost.add(side);
    if (w.orbitals?.[side]?.present) enableBombard(w, side, false);
  }

  // How many hulls the host lays out for a side: up to three. Each machine shows only the first on its lowest
  // detail level (few), so a host on low detail still hands its clients the whole fleet.
  skyCount(s) {
    const role = this.role(s);
    return role ? Math.min(ORBIT[role].sky, 3) : undefined;
  }

  few() {
    return gfx.level === 0;
  }

  // Wave pace (shuttle.js clock and step): seconds between a side's reinforcement waves, and to its first one.
  waveEvery(s) {
    const role = this.role(s);
    return role ? ORBIT[role].every : undefined;
  }

  waveFirst(s) {
    const role = this.role(s);
    return role ? ORBIT[role].first : undefined;
  }

  // Whether a side's next wave comes down by dropship (undefined without a record: it does). Under an enemy orbit a
  // side walks in from its base and posts instead; raiders still drop their first wave (sent: the waves the side has
  // already sent with anyone in them).
  drops(s, sent = 0) {
    const role = this.role(s);
    if (!role) return undefined;
    const O = ORBIT[role];
    return O.drops || (!!O.firstDrop && !sent);
  }

  // Whether a side's reinforcements walk in now. The host counts its waves; a client counts the dropships it was shown,
  // on top of the host's word when it joined. With the host's shuttles off nobody walks to a wave: deploys are immediate.
  onFoot(s) {
    if (this.sh.netClient && this.hostOn === false) return false;
    return this.drops(s, this.sh.waves?.sent?.[s] || 0) === false;
  }

  // The pace half of the deploy line, e.g. "drops every 12 s". Nothing while the host has shuttles off: then every
  // deploy is immediate (a client has the host's word on it with the record).
  pace(s) {
    const role = this.role(s),
      sh = this.sh;
    if (!role || !(sh.netClient ? this.hostOn !== false : sh.waves?.on())) return '';
    const O = ORBIT[role];
    return O.drops
      ? `drops every ${O.every} s`
      : O.firstDrop && this.drops(s, sh.waves?.sent?.[s] || 0)
        ? `first wave drops, then on foot every ${O.every} s`
        : `reinforcements on foot every ${O.every} s`;
  }

  // The deploy panel's wait line while the player's reinforcement walks in instead of boarding a dropship; '' leaves
  // the boarding text. The host knows the player is queued to walk; a client goes by its side's orbit.
  waitText(s, left) {
    const W = this.sh.waves,
      mine = e => e.side === s && e.who === 'me',
      // on the host: out of the queue, the soldier is being made now, whatever the clock says of the next wave
      now = !this.sh.netClient && [...(W?.walking || [])].some(mine),
      foot = now || (this.sh.netClient ? this.onFoot(s) : !!W?.queues?.[s]?.some(mine));
    if (!foot) return '';
    return left > 0 && !now ? `Reinforcements arrive on foot in ${left} s` : 'Reinforcements arriving on foot';
  }

  // The deploy panel's orbit line, e.g. "ORBIT HELD: Star Destroyer, 2x Victory Destroyer overhead".
  line(s) {
    const role = this.role(s);
    if (!role) return '';
    const t = this.team(s),
      teams = this.rec.teams,
      foes = teams.filter((_, i) => i !== t),
      mine = this.fleet([teams[t]]),
      theirs = this.fleet(foes);
    return role === 'hold'
      ? `ORBIT HELD: ${mine} overhead`
      : role === 'contest'
        ? `ORBIT CONTESTED: ${mine} against ${theirs}`
        : role === 'lost'
          ? `ORBIT LOST: enemy ${theirs} overhead`
          : role === 'home'
            ? `ENEMY IN ORBIT: ${theirs} overhead`
            : 'ORBIT CLEAR: no warships overhead';
  }

  // "Star Destroyer, 2x Victory Destroyer" for some team records, a station last.
  fleet(list) {
    const count = new Map();
    for (const T of list) for (const n of [...(T.ships || []), ...(T.station ? [T.station] : [])]) count.set(n, (count.get(n) || 0) + 1);
    const name = n => {
      const t = db.type(n);
      return (t && db.t(t.str('Text_ID'))) || String(n).replace(/_/g, ' ');
    };
    return [...count].map(([n, k]) => (k > 1 ? `${k}x ` : '') + name(n)).join(', ') || 'no warships';
  }

  // Deploy panel: the orbit line and its wave pace on its own row under the header (the header is a flex row: inside
  // it the line would squeeze in beside the title), right-aligned under the faction and tickets text, in the colour of whose orbit it is.
  paint(sub, s) {
    const text = [this.line(s), this.pace(s)].filter(Boolean).join(' · '),
      head = sub?.closest?.('.sh-head') || sub;
    if (!this.el && text && head?.after) {
      this.el = document.createElement('div');
      this.el.className = 'sh-sub sh-orbit';
      Object.assign(this.el.style, { padding: '0 6px 6px', marginTop: '-4px', textAlign: 'right' });
      head.after(this.el);
    }
    if (!this.el || this.el.textContent === text) return;
    const role = this.role(s);
    this.el.textContent = text;
    this.el.style.color = role === 'hold' ? 'var(--sh-ally-soft)' : role === 'lost' || role === 'home' ? 'var(--sh-enemy-soft)' : '';
  }
}

// What a side flies in the sky over the battle under the orbit rules (skywar.js and skybattle.js take it), or undefined
// without a record (and on a client before the host's word), so the sky's own choice stands:
//   hulls    its real warships in orbit, one name per hull, best first ([] when it has none there or an ally flies them),
//            less those the sky battle has already lost (a restored battle's too)
//   show     how many of them the sky battle shows at once (the rest wait in orbit)
//   capital  the hull the sky's own fight shows before the sky battle is up (its station when it has no warship), or null
//   air      its share of the sky's own dogfighters; runs whether it flies strafing runs
export function orbitSkyPlan(sh, side) {
  const F = sh?.orbit,
    role = F?.role(side);
  if (!role) return undefined;
  const O = ORBIT[role],
    t = F.team(side),
    T = F.rec.teams[t],
    mine = O.sky > 0 && sh.game.teams.indexOf(t) === side,
    hulls = mine ? (T.ships || []).filter(n => bigShip(db.type(n))) : [],
    key = n => String(n).toUpperCase();
  for (const n of F.skyDead?.[side] || []) {
    const i = hulls.findIndex(h => key(h) === key(n));
    if (i >= 0) hulls.splice(i, 1);
  }
  const station = mine && T.station ? db.type(T.station) : null;
  return {
    role,
    hulls,
    show: Math.min(O.sky, 3),
    capital: (hulls.length && db.type(hulls[0])) || station || null,
    air: O.air,
    runs: O.runs
  };
}
