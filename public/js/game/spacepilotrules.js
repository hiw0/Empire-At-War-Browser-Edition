// Space Battlefront: the rules that live with the battle (possession of a craft, its steering intent, who shot it).
// Runs on the battle thread and in lockstep on every peer, so it reads only the battle and the commands it is given:
// relative imports, no DOM, no Math.random or clock. The page only sends intent (a 'pilot' command); the battle moves
// and damages the craft through the direct control branches the sim already has.
import { directState } from './sim.js';

export const PILOT = {
  // how far below and above the plane a free aim point may lie
  zBand: 2000,
  // and a fighter's goal (D.goal): high enough to climb over a Star Destroyer's bridge towers
  goalBand: 1000,
  // the energy boost of a craft without a boost ability of its own: speed multiplier, seconds of boost from full,
  // seconds to refill from empty, and the share it needs to start again once spent
  boost: { mult: 1.6, drain: 4, refill: 8, restart: 0.25 },
  // the abilities that are a craft's own boost (a ship's Boost engines, a Sprint): the boost key uses them instead
  boostKinds: ['TURBO', 'SPRINT'],
  // the bits of a fly command's flags
  flag: { spot: 1, face: 2, goal: 4, pace: 8, loops: 16, auto: 32 },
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
    else this.by.set(player.id, { e, hurtBy: null, auto: new Map(), boost: false, energy: 1, boosting: false });
    this.quiet(this.by.get(player.id));
    this.say('took', player.id, e);
    return {};
  }

  // m = [turn, throttle, fire, boost, face, gx, gy, gz, flags, hp]; the classic form stops after gz (flags 0, no
  // subsystem). turn and throttle steer through the direct branches the sim already has, as the battle's own direct
  // control does. The flags (PILOT.flag) add the starfighter intents, each read by the sim only while it is set:
  // spot fires at the free aim point (gx, gy, gz) when there is no target, face turns a ship to the heading `face`,
  // goal flies a squadron to (gx, gy, gz) inside the height band, pace makes a squadron's throttle continuous (0..1),
  // loops lets it loop over, auto lets a ship's turrets pick their own targets. boost asks for the energy boost
  // (step() grants it), hp picks the target's subsystem by its index.
  fly(player, e, cmd, find) {
    const r = this.by.get(player.id),
      m = cmd.m;
    if (!r || !e || r.e !== e || gone(e) || !e.direct || e.direct.pilot !== player.id) return {};
    if (!Array.isArray(m) || m.length < 8 || m.length > 10) return {};
    for (let i = 0; i < m.length; i++) if (!Number.isFinite(m[i])) return {};
    const [turn, throttle, fire, boost, face, gx, gy, gz] = m,
      flags = m.length > 8 ? m[8] : 0,
      hp = m.length > 9 ? m[9] : -1,
      F = PILOT.flag;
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
    D.target = t && this.hostile(player, t) ? t : flags & F.spot ? D.spot : null;
    // the starfighter intents: unset fields leave the sim exactly as the battle's own direct control has it
    const flies = !!(e.isSquad || e.isFighter);
    D.face = !flies && flags & F.face ? Math.atan2(Math.sin(face), Math.cos(face)) : undefined;
    if (flies && flags & F.goal) {
      const G = (D.goal ||= { x: 0, y: 0, z: 0 });
      G.x = D.spot.x;
      G.y = D.spot.y;
      G.z = clamp(gz, -PILOT.goalBand, PILOT.goalBand);
    } else D.goal = null;
    D.pace = flies && !!(flags & F.pace);
    D.loops = flies && !!(flags & F.loops);
    D.auto = !flies && !!(flags & F.auto);
    r.boost = boost > 0 && !(e.abilities || []).some(st => PILOT.boostKinds.includes(st.def.kind));
    const sub = D.target && !D.target.free && Number.isInteger(hp) && hp >= 0 ? D.target.hardpoints?.[hp] : null;
    D.hp = sub && sub.alive && sub.targetable ? sub : null;
    if (!flies) e.targetHp = D.hp;
    D.intent = !!(D.goal || D.pace || D.loops || D.boost > 0);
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
    if (e.direct && e.direct.pilot === pid) {
      e.direct = null;
      if (!e.isSquad) e.targetHp = null;
    }
    e.noAI = e.bfNoAI;
    e.bfNoAI = undefined;
    for (const [st, on] of r.auto) if (on) st.auto = true;
    this.say('released', pid, e, why);
  }

  step(dt = 1 / 30) {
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
      else {
        this.quiet(r);
        this.boost(r, e.direct, dt);
      }
    }
  }

  // The energy boost: spent while the pilot holds it, refilled while not; once empty it needs a share back first.
  boost(r, D, dt) {
    const B = PILOT.boost,
      on = r.boost && r.energy > 0 && (r.boosting || r.energy >= B.restart);
    r.boosting = on;
    r.energy = on ? Math.max(0, r.energy - dt / B.drain) : Math.min(1, r.energy + dt / B.refill);
    const was = D.boost > 0;
    D.boost = on ? B.mult : 0;
    if (on !== was) D.intent = !!(D.goal || D.pace || D.loops || on);
  }
}
