// Space Battlefront: the rules that live with the battle (possession of a craft, its steering intent, who shot it).
// Runs on the battle thread and in lockstep on every peer, so it reads only the battle and the commands it is given:
// relative imports, no DOM, no Math.random or clock. The page only sends intent (a 'pilot' command); the battle moves
// and damages the craft through the direct control branches the sim already has.
import { directState, spacePop, isSquadronType } from './sim.js';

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
  kinds: ['fighter', 'bomber', 'corvette', 'frigate', 'capital', 'hero'],
  // Battlefront rules (milestone 3). A loss costs its side its population value times this many tickets (at one a
  // population point the land option's 150 would outlast any space skirmish), a fighter its squadron's share, a
  // destroyed subsystem one ticket. A new craft launched from a hangar costs the same as losing it.
  ticketsPerPop: 5,
  subsystemTickets: 1,
  // the land Battlefront's SCORE and HERO.points (shooter.js, which the battle thread cannot import): a fighter scores
  // as a soldier, a corvette or frigate as a vehicle, a capital ship or a hero twice that
  score: { fighter: 100, ship: 250, capital: 500, subsystem: 50, assistMin: 10, assistMax: 90, assistStep: 5 },
  heroPoints: 1500,
  // the pages hear the tickets and the scores this often (battle steps), when they changed
  boardEvery: 6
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

// What losing `e` costs its side: its population value in tickets, a fighter its squadron's share of it.
export function ticketCost(e) {
  if (!e || !e.type) return 0;
  const t = e.isFighter && e.squad ? e.squad.type : e.type,
    n = e.isFighter && e.squad ? t.list('Squadron_Units').length || 1 : 1;
  return (spacePop(t) * PILOT.ticketsPerPop) / n;
}

export const typeTickets = t => spacePop(t) * PILOT.ticketsPerPop;

// The points a kill of `u` is worth.
export function killPoints(u) {
  const S = PILOT.score,
    k = u.isFighter ? (hero(u.squad?.type) || hero(u.type) ? 'hero' : 'fighter') : craftKind(u);
  return k === 'fighter' || k === 'bomber' ? S.fighter : k === 'capital' || k === 'hero' ? S.capital : S.ship;
}

// A ship whose subsystems carry its health (hpDriven: a Star Destroyer, a Nebulon-B, a station) takes a routed shot
// on the subsystem and not the hull, so damage to it is measured at the subsystems' scale: the hull counts as their
// sum, a hit on one as what it lost.
function hpScale(u) {
  if (!u.hpDriven || !(u.maxHealth > 0)) return 1;
  let m = 0;
  for (const h of u.hardpoints) if (h.destroyable) m += h.maxHealth || 0;
  return m > 0 ? m / u.maxHealth : 1;
}

// All a craft can lose: its shield and its hull (at the subsystems' scale).
export const poolOf = u => (u.maxShield || 0) + (u.maxHealth || 0) * hpScale(u);

// What is left of it for a hit routed to `part` (or to the hull when null).
const leftOf = (u, part, k) => (u.shield || 0) + (part ? Math.max(0, part.health) : Math.max(0, u.health) * k);

// An assist: the share of the kill's points the damage dealt earns, in steps, between the land Battlefront's bounds.
export function assistPoints(u, dealt) {
  const S = PILOT.score,
    full = killPoints(u),
    pool = Math.max(1, poolOf(u)),
    raw = (Math.min(1, dealt / pool) * full) / S.assistStep;
  return Math.max(S.assistMin, Math.min(Math.round((full * S.assistMax) / 100), Math.round(raw) * S.assistStep));
}

const bayOf = u => u.hardpoints?.find(h => h.kind === 'HARD_POINT_FIGHTER_BAY' && h.alive) || null;

// The hangars `player` can launch a new craft from: a station or carrier of theirs with a working fighter bay, one
// entry per squadron type it carries. Skirmish only: a galactic battle fights with the fleet it brought, and an
// Instant Battle with its armies. Destroying a hangar (or its bays) takes it off the list.
export function hangarsOf(world, player) {
  const out = [];
  if (!world.skirmish || world.campaign) return out;
  for (const u of world.units) {
    if (u.player !== player || u.dead || !u.garrison?.length || u.noGarrison || jumping(u) || u.suspended) continue;
    const bay = bayOf(u);
    if (!bay) continue;
    for (const g of u.garrison)
      if (g.type && g.remaining !== 0 && isSquadronType(g.type) && !out.some(o => o.b === u && o.type === g.type))
        out.push({ b: u, g, type: g.type, cost: typeTickets(g.type) });
  }
  return out;
}

export class Pilots {
  // `say(kind, pid, ...)` hands an event to the pages (['game','pilotEvent',…]); every peer gets every event.
  constructor(world, opts, say) {
    this.world = world;
    this.opts = opts || {};
    this.say = say || (() => {});
    this.by = new Map();
    // per player who ever flew: kills, assists, deaths, points and when the next hero opens
    this.score = new Map();
    // per side: its tickets (null without the ticket rule) and what it lost
    this.sides = new Map();
    const T = +this.opts.tickets;
    for (const team of world.teams)
      if (!team.mapSide && team.players.some(p => p.id >= 0))
        this.sides.set(team, { t: T > 0 ? T : null, start: T > 0 ? T : 0, ships: 0, fighters: 0, out: false });
    // hits, kills and hurt gathered over a step, told once per pilot at its end
    this.marks = new Map();
    // the attacker of the applyDamage now running: a kill inside it is credited to it
    this.hit = null;
    this.spawnAt = new Map();
    this.boardIn = 0;
    this.boardKey = '';
    this.install();
  }

  // Credit and losses through wrappers on this battle's applyDamage, kill and destroyHardpoint, not a chain on
  // onUnitHit (AIPlans replaces that one, and area damage reaches it without `from`). They only read: the battle
  // takes the same damage, and only the ticket rule ends it.
  install() {
    const w = this.world,
      apply = w.applyDamage,
      kill = w.kill,
      lose = w.destroyHardpoint,
      self = this;
    w.applyDamage = function (target, amount, opts) {
      const from = (opts && opts.from) || null,
        pid = from ? from.bfPid : undefined,
        D = target.direct || target.squad?.direct,
        flown = !!D && D.pilot !== undefined,
        was = self.hit;
      self.hit = from;
      // restored whatever happens: a stale attacker would be credited with every later kill outside applyDamage
      try {
        if (pid === undefined && !flown) return apply.call(this, target, amount, opts);
        // a craft shot down names its last attacker for the kill cam
        const r = flown && from && from.player ? self.by.get(D.pilot) : null;
        if (r) r.hurtBy = from;
        // the sim takes a shot routed to a destroyable subsystem from that subsystem alone (the hull follows it later,
        // in pullPools), so the loss is measured there
        const hp = opts && opts.hp,
          part = hp && hp.unit === target && hp.route && hp.route.destroyable ? hp.route : null,
          k = part ? 1 : hpScale(target),
          before = leftOf(target, part, k);
        apply.call(this, target, amount, opts);
        const loss = before - leftOf(target, part, k);
        if (!(loss > 0)) return;
        if (pid !== undefined && from.player && target.player && from.player.team !== target.player.team) {
          const m = (target.bfDealt ||= new Map());
          m.set(pid, (m.get(pid) || 0) + loss);
          self.mark(pid).hits++;
        }
        if (r) {
          // the pain arcs: the real share of the hit craft's hull and shield lost, from where the hardest hit came
          const M = self.mark(D.pilot),
            pool = poolOf(target),
            f = pool > 0 ? loss / pool : 0;
          M.hurt += f;
          if (f >= M.top) {
            M.top = f;
            M.hx = from.x;
            M.hy = from.y;
          }
        }
      } finally {
        self.hit = was;
      }
    };
    w.kill = function (u, attacker) {
      if (u.dead) return kill.call(this, u, attacker);
      const cost = ticketCost(u),
        from = self.hit;
      kill.call(this, u, attacker);
      if (u.dead) self.died(u, from, cost);
    };
    w.destroyHardpoint = function (unit, hp, attacker) {
      const was = hp.alive;
      lose.call(this, unit, hp, attacker);
      if (was && !hp.alive) self.subsystem(unit, hp, self.hit);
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
    for (const u of e.isSquad ? e.fighters : [e]) {
      // its shots are the pilot's (a wingman, and one a carrier sends to fill the squadron, too)
      u.bfPid = r.pid;
      for (const st of u.abilities || [])
        if (st.auto) {
          r.auto.set(st, true);
          st.auto = false;
        } else if (!r.auto.has(st)) r.auto.set(st, false);
    }
  }

  mark(pid) {
    let M = this.marks.get(pid);
    if (!M) this.marks.set(pid, (M = { hits: 0, hurt: 0, top: 0, hx: 0, hy: 0 }));
    return M;
  }

  ledger(pid) {
    let L = this.score.get(pid);
    if (!L) this.score.set(pid, (L = { kills: 0, assists: 0, deaths: 0, points: 0, heroAt: PILOT.heroPoints, hero: null }));
    return L;
  }

  // A hero opens with points, as on land: each one taken spends them, and the same hero taken again costs nothing.
  // In a galactic battle (milestone 4) the hero was paid for on the galaxy map.
  heroOpen(player, e) {
    const L = this.ledger(player.id);
    return !!this.world.campaign || L.hero === e || L.points >= L.heroAt;
  }

  side(team) {
    return team ? this.sides.get(team) : null;
  }

  // A unit died: its side loses its tickets, the pilot whose shot killed it gets the kill, and every other pilot who
  // hurt it an assist. The feed hears of ships, and of fighters a pilot shot down or flew.
  died(u, from, cost) {
    if (!(u.player?.id >= 0) || u.underConstruction) return;
    const S = this.side(u.player.team);
    if (S) {
      if (S.t !== null) S.t -= cost;
      if (u.isFighter) S.fighters++;
      else if (!u.isPad) S.ships++;
    }
    const pid = from ? from.bfPid : undefined,
      foe = pid !== undefined && !!from.player && from.player.team !== u.player.team;
    if (foe) {
      const L = this.ledger(pid),
        pts = killPoints(u);
      L.kills++;
      L.points += pts;
      this.say('kill', pid, (u.squad || u).type.name, pts, 'kill');
    }
    if (u.bfDealt)
      for (const [p, dealt] of u.bfDealt)
        if (p !== pid || !foe) {
          const L = this.ledger(p),
            pts = assistPoints(u, dealt);
          L.assists++;
          L.points += pts;
          this.say('kill', p, (u.squad || u).type.name, pts, 'assist');
        }
    const D = u.direct || u.squad?.direct,
      lost = D ? D.pilot : undefined;
    if (!u.isFighter || pid !== undefined || lost !== undefined)
      this.say(
        'feed',
        -1,
        from && from.type ? (from.squad || from).type.name : '',
        from?.player ? from.player.id : -1,
        foe ? pid : -1,
        (u.squad || u).type.name,
        u.player.id,
        lost === undefined ? -1 : lost
      );
  }

  // A subsystem destroyed: one ticket, and points for the pilot who shot it out.
  subsystem(unit, hp, from) {
    if (!(unit.player?.id >= 0)) return;
    const S = this.side(unit.player.team);
    if (S && S.t !== null) S.t -= PILOT.subsystemTickets;
    const pid = from ? from.bfPid : undefined;
    if (pid !== undefined && from.player && from.player.team !== unit.player.team) {
      const L = this.ledger(pid);
      L.points += PILOT.score.subsystem;
      this.say('kill', pid, hp.kind, PILOT.score.subsystem, 'subsystem');
    }
  }

  craftOf(player) {
    return this.by.get(player.id)?.e || null;
  }

  command(player, cmd, find) {
    const first = Array.isArray(cmd.u) ? cmd.u[0] : 0;
    if (cmd.op === 'take') return this.take(player, craftOf(find(first)));
    if (cmd.op === 'fly') return this.fly(player, craftOf(find(first)), cmd, find);
    if (cmd.op === 'spawn') return this.spawn(player, cmd, find);
    if (cmd.op === 'leave') this.release(player);
    return {};
  }

  refuse(player, why) {
    this.say('refused', player.id, why);
    return { why };
  }

  take(player, e) {
    let why = refusal(player, e);
    if (!why && craftKind(e) === 'hero' && !this.heroOpen(player, e)) {
      const L = this.ledger(player.id);
      why = `${L.heroAt - L.points} more points to fly a hero`;
    }
    if (why) return this.refuse(player, why);
    if (craftKind(e) === 'hero' && !this.world.campaign) {
      const L = this.ledger(player.id);
      if (L.hero !== e) {
        L.heroAt = L.points + PILOT.heroPoints;
        L.hero = e;
      }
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
    else this.by.set(player.id, { e, pid: player.id, hurtBy: null, auto: new Map(), boost: false, energy: 1, boosting: false });
    this.quiet(this.by.get(player.id));
    this.say('took', player.id, e);
    return {};
  }

  // A craft from one of the player's hangars (skirmish only): a squadron of that type already out of it and not
  // flown by anyone first, else a new one from the bay for its tickets. One launch a step, so a page sending twice
  // never gets two craft.
  spawn(player, cmd, find) {
    const w = this.world,
      b = cmd.b ? find(cmd.b) : null,
      name = String(cmd.type || '');
    if (!w.skirmish || w.campaign) return this.refuse(player, 'Craft are launched from hangars only in a skirmish');
    if (this.spawnAt.get(player.id) === w.time) return this.refuse(player, 'One launch at a time');
    const H = hangarsOf(w, player).find(h => h.b === b && h.type.name === name);
    if (!H) return this.refuse(player, 'That hangar cannot launch it');
    this.spawnAt.set(player.id, w.time);
    const ready = H.g.live.find(s => s.player === player && !refusal(player, s) && !piloted(s));
    if (ready) return this.take(player, ready);
    const S = this.side(player.team);
    if (S && S.t !== null && S.t < H.cost) return this.refuse(player, 'Not enough reinforcement tickets to launch it');
    const p = bayOf(b).worldPos({}),
      s = w.spawn(H.type, player, p.x, p.y, b.heading);
    if (!s) return this.refuse(player, 'The hangar cannot launch it now');
    if (S && S.t !== null) S.t -= H.cost;
    s.carrier = b;
    H.g.live.push(s);
    if (H.g.remaining > 0) H.g.remaining--;
    H.g.spawned = (H.g.spawned || 0) + 1;
    if (s.isSquad)
      for (const f of s.fighters) {
        f.z = b.z;
        f.launchZ = 1;
      }
    w.recountPop();
    return this.take(player, s);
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
    for (const u of e.isSquad ? e.fighters : [e]) if (u.bfPid === pid) u.bfPid = undefined;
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
        this.ledger(pid).deaths++;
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
    for (const [pid, M] of this.marks) {
      if (M.hits) this.say('hit', pid, M.hits);
      if (M.hurt > 0) this.say('hurt', pid, Math.round(M.hx), Math.round(M.hy), Math.min(1, M.hurt));
    }
    this.marks.clear();
    this.tickets();
    if (--this.boardIn <= 0) {
      this.boardIn = PILOT.boardEvery;
      this.board();
    }
  }

  // A side out of tickets: every page is told, and in a skirmish it is beaten as if its station fell. An Instant Battle
  // keeps its own rules (instantrules.js) and a galactic battle its normal victory, so there the bar only shows.
  tickets() {
    const w = this.world;
    for (const [team, S] of this.sides) {
      if (S.t === null || S.out || S.t > 1e-6) continue;
      S.out = true;
      this.say('out', -1, team.id);
      if (w.skirmish && !w.campaign && !team.defeated && !w.winner) w.checkVictory(team);
    }
  }

  // The tickets, the scoreboard and the open launches, as flat rows: [team, tickets, start, ships lost, fighters lost],
  // [player, kills, assists, deaths, points, next hero at] and [player, hangar, squadron type name, tickets]; -1
  // tickets when the rule is off. The launches come from here because the page's mirror never sees a garrison's
  // reserve run out.
  board() {
    const T = [],
      P = [],
      H = [];
    let hk = '';
    for (const [team, S] of this.sides) {
      T.push(team.id, S.t === null ? -1 : Math.max(0, Math.ceil(S.t - 1e-6)), S.t === null ? -1 : S.start, S.ships, S.fighters);
      for (const p of team.players)
        if (p.id >= 0)
          for (const h of hangarsOf(this.world, p)) {
            H.push(p.id, h.b, h.type.name, h.cost);
            hk += `${p.id},${h.b.id},${h.type.name},${h.cost};`;
          }
    }
    for (const [pid, L] of this.score) P.push(pid, L.kills, L.assists, L.deaths, L.points, L.heroAt);
    const key = T.join() + '|' + P.join() + '|' + hk;
    if (key === this.boardKey) return;
    this.boardKey = key;
    this.say('board', -1, T, P, H);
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
