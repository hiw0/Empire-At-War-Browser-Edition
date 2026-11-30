// Space Battlefront: the rules that live with the battle (possession of a craft, its steering intent, who shot it).
// Runs on the battle thread and in lockstep on every peer, so it reads only the battle and the commands it is given:
// relative imports, no DOM, no Math.random or clock. The page only sends intent (a 'pilot' command); the battle moves
// and damages the craft through the direct control branches the sim already has.
import { directState } from './sim.js';

export const PILOT = {
  // how far below and above the plane a free aim point may lie
  zBand: 2000,
  // the classes the deploy screen lists, in its order
  kinds: ['fighter', 'bomber', 'corvette', 'frigate', 'capital', 'hero']
};

const query = k => typeof location !== 'undefined' && new URLSearchParams(location.search).has(k);

// A space battle is a Battlefront one in a skirmish or an Instant Battle with the option on. Galactic battles wait
// for milestone 4 (reserves and story scripts read the human flag the takeover clears), multiplayer for milestone 5,
// where the lobby carries setup.pilot. A replay follows what its recording had.
export const pilotWanted = setup =>
  !!setup &&
  setup.mode !== 'land' &&
  setup.mode !== 'galactic' &&
  !setup.attract &&
  !setup.benchmark &&
  !setup.spectate &&
  !setup.restore &&
  !setup.campaign &&
  !(setup.net && setup.net.spectators?.includes(setup.net.me)) &&
  (setup.net || setup.replay ? !!setup.pilot : !!setup.pilot || !!globalThis.shooterSpace || query('shooterspace'));

const hero = t => !!t && (t.bool('Is_Named_Hero') || t.categories().has('HERO') || t.categories().has('SPACEHERO'));

const SIZE_KIND = {
  FIGHTER: 'fighter',
  BOMBER: 'bomber',
  CORVETTE: 'corvette',
  TRANSPORT: 'corvette',
  CAPITAL: 'capital',
  SUPER: 'capital'
};

// The deploy screen class of a squadron or ship.
export function craftKind(e) {
  if (e.isSquad) {
    const f = e.fighters[0];
    if (hero(e.type) || hero(f?.type)) return 'hero';
    return e.isBomber || e.sizeClass === 'BOMBER' ? 'bomber' : 'fighter';
  }
  if (hero(e.type)) return 'hero';
  return SIZE_KIND[e.sizeClass] || 'frigate';
}

const gone = e => !e || e.dead || (e.isSquad && !e.fighters.length);
const jumping = e => (e.isSquad ? e.hyper > 0 : !!e.hyper);
const piloted = e => !!e.direct && e.direct.pilot !== undefined;
// A squadron is flown through its own direct state: the fighter branch reads the squadron's, not the fighter's.
const craftOf = e => (e && e.isFighter && e.squad ? e.squad : e);

// Why `e` cannot be flown by `player`, or '' when it can.
function refusal(player, e) {
  if (gone(e)) return 'That craft is gone';
  if (e.player !== player) return 'That craft is not yours';
  if (jumping(e) || e.suspended) return 'That craft is not in the battle yet';
  if (
    e.isSquad ? !e.fighters.some(f => f.hasWeapons) : !e.isMobile || e.isStation || e.isPad || e.sizeClass === 'STRUCTURE' || !e.hasWeapons
  )
    return 'That craft cannot be flown';
  if (piloted(e) && e.direct.pilot !== player.id) return 'Someone else flies that craft';
  return '';
}

// What `player` can fly now, by class: the deploy screen lists these, and `take` refuses anything else.
export function craftChoices(world, player) {
  const out = [];
  const add = e => {
    if (!refusal(player, e) && !piloted(e)) out.push({ e, kind: craftKind(e) });
  };
  for (const s of world.squads) if (s.player === player) add(s);
  for (const u of world.units) if (u.player === player && !u.squad) add(u);
  const rank = k => PILOT.kinds.indexOf(k);
  return out.sort((a, b) => rank(a.kind) - rank(b.kind));
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export class Pilots {
  // `say(kind, pid, ...)` hands an event to the pages (['game','pilotEvent',…]); every peer gets every event.
  constructor(world, opts, say) {
    this.world = world;
    this.opts = opts || {};
    this.say = say || (() => {});
    this.by = new Map();
    this.install();
  }

  // Remembers who last hit a flown craft, for the kill cam. A wrapper on this battle's applyDamage, not a chain on
  // onUnitHit (AIPlans replaces that one, and area damage reaches it without `from`). It only reads.
  install() {
    const w = this.world,
      apply = w.applyDamage,
      by = this.by;
    w.applyDamage = function (target, amount, opts) {
      const D = target.direct || target.squad?.direct,
        from = opts && opts.from;
      if (D && D.pilot !== undefined && from && from.player) {
        const r = by.get(D.pilot);
        if (r) r.hurtBy = from;
      }
      return apply.call(this, target, amount, opts);
    };
    // The takeover makes the side's Is_Human() false, so unit scripts (an Interdictor's missile shield, a hero's
    // plan) would switch abilities on the flown craft by themselves. The pilot alone does that while it flies.
    const sc = w.scripts?.cmd;
    if (sc?.ability) {
      const use = sc.ability;
      sc.ability = (e, ...a) => (piloted(craftOf(e) || {}) ? 'Flown by a player' : use(e, ...a));
    }
  }

  // Autofire stays off on the flown craft (the sim's auto loop reads no noAI): its abilities fire from the pilot's
  // keys. Run every step, so a wingman taking the lead or a script turning autofire back on is caught too; `r.auto`
  // keeps what each ability had, for the AI that gets the craft back.
  quiet(r) {
    const e = r.e;
    for (const u of e.isSquad ? e.fighters : [e])
      for (const st of u.abilities || [])
        if (st.auto) {
          r.auto.set(st, true);
          st.auto = false;
        } else if (!r.auto.has(st)) r.auto.set(st, false);
  }

  craftOf(player) {
    return this.by.get(player.id)?.e || null;
  }

  command(player, cmd, find) {
    const first = Array.isArray(cmd.u) ? cmd.u[0] : 0;
    if (cmd.op === 'take') return this.take(player, craftOf(find(first)));
    if (cmd.op === 'fly') return this.fly(player, craftOf(find(first)), cmd, find);
    if (cmd.op === 'leave') this.release(player);
    return {};
  }

  take(player, e) {
    const why = refusal(player, e);
    if (why) {
      this.say('refused', player.id, why);
      return { why };
    }
    if (this.by.get(player.id)?.e !== e) this.release(player);
    e.setOrder({ kind: 'idle' });
    const D = directState();
    D.pilot = player.id;
    e.direct = D;
    // hidden from the commander AI, which runs the rest of the side; a script's own noAI comes back on leaving
    if (!this.by.has(player.id)) e.bfNoAI = e.noAI;
    e.noAI = true;
    const r = this.by.get(player.id);
    if (r && r.e === e) r.hurtBy = null;
    else this.by.set(player.id, { e, hurtBy: null, auto: new Map() });
    this.quiet(this.by.get(player.id));
    this.say('took', player.id, e);
    return {};
  }

  // m = [turn, throttle, fire, boost, face, gx, gy, gz, flags, hp]. Milestone 1 steers with turn and throttle through
  // the existing direct branches; boost, face and hp are carried for milestone 2. flags bit 0: fire at the free aim
  // point (gx, gy, gz) when there is no target.
  fly(player, e, cmd, find) {
    const r = this.by.get(player.id),
      m = cmd.m;
    if (!r || !e || r.e !== e || gone(e) || !e.direct || e.direct.pilot !== player.id) return {};
    if (!Array.isArray(m) || m.length < 10) return {};
    for (let i = 0; i < 10; i++) if (!Number.isFinite(m[i])) return {};
    const [turn, throttle, fire, , , gx, gy, gz, flags] = m;
    if (Math.abs(turn) > 1 || Math.abs(throttle) > 1) return {};
    const w = this.world,
      D = e.direct;
    D.turn = turn;
    D.throttle = throttle;
    D.firing = !!fire;
    D.spot.x = clamp(gx, w.min.x, w.max.x);
    D.spot.y = clamp(gy, w.min.y, w.max.y);
    D.spot.z = clamp(gz, -PILOT.zBand, PILOT.zBand);
    let t = cmd.t ? find(cmd.t) : null;
    if (t && t.isSquad) t = this.nearest(t, e);
    D.target = t && this.hostile(player, t) ? t : flags & 1 ? D.spot : null;
    return {};
  }

  hostile(player, t) {
    const w = this.world;
    return (
      !t.dead &&
      !t.isPad &&
      !!t.player &&
      t.player.id >= 0 &&
      t.player.team !== player.team &&
      t.targetableUnit !== false &&
      (!w.fog || w.canSee(player, t))
    );
  }

  nearest(s, e) {
    const at = e.isSquad ? e.fighters[0] || e : e;
    let best = null,
      bd = Infinity;
    for (const f of s.fighters) {
      const d = (f.x - at.x) ** 2 + (f.y - at.y) ** 2;
      if (!f.dead && d < bd) {
        bd = d;
        best = f;
      }
    }
    return best;
  }

  // Lets go of the player's craft: the AI picks it up again.
  release(player, why = 'left') {
    const pid = typeof player === 'number' ? player : player.id,
      r = this.by.get(pid);
    if (!r) return;
    this.by.delete(pid);
    const e = r.e;
    if (e.direct && e.direct.pilot === pid) e.direct = null;
    e.noAI = e.bfNoAI;
    e.bfNoAI = undefined;
    for (const [st, on] of r.auto) if (on) st.auto = true;
    this.say('released', pid, e, why);
  }

  step() {
    for (const [pid, r] of this.by) {
      const e = r.e;
      if (gone(e)) {
        this.by.delete(pid);
        const k = r.hurtBy;
        this.say('down', pid, e, k && k.player ? k : null);
        continue;
      }
      // taken from the pilot by something else: a script, another owner, a jump out
      if (!e.direct || e.direct.pilot !== pid || e.player.id !== pid || jumping(e)) this.release(pid, 'lost');
      else this.quiet(r);
    }
  }
}
