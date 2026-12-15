import { db } from '../gamedata.js';

// Battlefront: who holds the orbit above a ground battle, read once from the battle's setup. A plain record (JSON safe,
// the same on every peer) indexed by land TEAM in teamFactions order, so a mirror match still tells its sides apart:
//   { v, src, raid, fresh, defender, teams: [{ faction, ships, bombard, bombers, station }] }
// ships are the warships in orbit, one name per hull, best first; bombard the first hull the faction's data lets call
// down a bombardment; bombers the attacker's bombing run (as the original gives it); station the team's space station.
// No record (null) is a plain skirmish: every hook keeps its old behaviour.

// Our own tuning, not the original's. Seconds; sky is how many hulls a side shows at most, air its share of the sky's
// own dogfighters (skywar.js) and runs whether it flies strafing runs.
// open and contest keep the shuttle's own wave timing (shuttle.js WAVE).
export const ORBIT = {
  hold: { every: 12, first: 3, drops: true, sky: 3, air: 1, runs: true },
  contest: { every: 15, first: 3, drops: true, sky: 1, air: 1, runs: true },
  lost: { every: 22, first: 3, drops: false, firstDrop: true, aa: 0.25, sky: 0, air: 0.34, runs: false },
  home: { every: 15, first: 3, drops: false, sky: 0, air: 0.5, runs: false },
  open: { every: 15, first: 3, drops: true, sky: 1, air: 0.5, runs: true },
  barrage: 45,
  // galactic seconds since the planet's last space battle for the landing to count as straight after it: a galactic week
  freshWindow: 45,
  reserve: 30
};

const TIERS = ['CAPITAL', 'FRIGATE', 'CORVETTE'];
export const tierOf = t => {
  const c = t.categories();
  return TIERS.findIndex(k => c.has(k));
};
// a warship that can hang in the sky: a space model, not a squadron, a capital ship, frigate or corvette (transports,
// fighters and bombers are not)
export const bigShip = t => !!t && !!t.str('Space_Model_Name') && !t.has('Squadron_Units') && tierOf(t) >= 0;

const key = s => String(s || '').toUpperCase();
// a fleet unit: a snapshot tuple [type, carries, marker, flags], a live record { type }, or a bare name
const unitName = u => String((Array.isArray(u) ? u[0] : u && typeof u === 'object' ? (u.type?.name ?? u.type) : u) || '');
// the ship types a faction (db.faction) needs in orbit to call down a bombardment, upper case
export const bombardShips = F =>
  F
    ? F.list('Bombardment_Required_Orbital_Ships')
        .flatMap(x => x.split(/[\s,]+/))
        .filter(Boolean)
        .map(key)
    : [];

// The record from a Battlefront battle's setup: a Combined battle brings its own, a galactic battle reads its galaxy
// snapshot, anything else (a skirmish, a linked campaign, no setup) has none.
export function orbitOf(setup) {
  if (!setup) return null;
  if (setup.orbit) return setup.orbit;
  const cb = setup.campaign;
  return cb && !cb.linked ? orbitFromCampaign(cb) : null;
}

// A galactic land battle: the fleets resting above the planet in the snapshot, after the space battle's dead were
// taken out. Holding orbit means warships or a station: orbitOwners also counts transports, which would let a raider
// "hold" the orbit it slipped through.
export function orbitFromCampaign(cb) {
  const G = cb?.galaxy,
    p = cb?.planet,
    sides = cb?.sides;
  if (!G || p === undefined || p === null || !Array.isArray(sides) || !sides.length) return null;
  const pl = G.planets?.[p] || {},
    here = (G.fleets || []).filter(f => f && f.planet === p && !f.leg);
  const teams = sides.map((faction, t) => {
    const F = key(faction),
      names = here.filter(f => key(f.owner) === F).flatMap(f => (f.units || []).map(unitName)),
      count = new Map();
    for (const n of names) {
      const T = db.type(n);
      if (bigShip(T)) count.set(T, (count.get(T) || 0) + 1);
    }
    // best first: capital ships, frigates, corvettes; the most numerous type first within a class
    const types = [...count].sort((a, b) => tierOf(a[0]) - tierOf(b[0]) || b[1] - a[1]),
      listed = bombardShips(db.faction(faction)),
      bombard = names.find(n => listed.includes(key(n))),
      station = pl.station && db.type(pl.station) && key(pl.stationOwner || pl.owner) === F ? pl.station : null,
      run = t === 0 && cb.bombingRun && key(cb.bombingRun.owner) === F ? cb.bombingRun : null;
    return {
      faction: F,
      ships: types.flatMap(([T, n]) => Array(n).fill(T.name)),
      bombard: (bombard && db.type(bombard)?.name) || null,
      bombers: run ? { type: run.type, count: run.count } : null,
      station
    };
  });
  const last = pl.lastSpaceConflict;
  return {
    v: 1,
    src: 'galactic',
    raid: !!cb.attacker?.raid,
    fresh: typeof last === 'number' && (G.time || 0) - last < ORBIT.freshWindow,
    defender: 1,
    teams
  };
}

// A Combined battle: what is left of a skirmish space battle when it ends (live entities on the page, which with the
// space worker is the battle's mirror). Space team i is land team i (both follow teamFactions); team 0 invades.
// Bombers count their live craft as orbitBombingRun counts a fleet's, by Ship_Class, and bring its Land_Bomber_Type.
export function orbitFromSpace(units, squads, factions) {
  if (!Array.isArray(factions) || !factions.length) return null;
  const live = e => !!e && !e.dead,
    teamOf = e => e.player?.team?.id ?? -1,
    bomber = t => !!t && key(t.str('Ship_Class')) === 'BOMBER';
  const teams = factions.map((faction, t) => {
    const F = key(faction),
      mine = (units || []).filter(u => live(u) && !u.isSquad && !u.squad && teamOf(u) === t),
      count = new Map();
    // a station is a CAPITAL too: it goes in its own slot, not among the hulls
    for (const u of mine) if (bigShip(u.type) && !u.isStation) count.set(u.type, (count.get(u.type) || 0) + 1);
    const ships = [...count].sort((a, b) => tierOf(a[0]) - tierOf(b[0]) || b[1] - a[1]).flatMap(([T, n]) => Array(n).fill(T.name)),
      listed = bombardShips(db.faction(faction)),
      station = mine.find(u => u.isStation)?.type?.name || null;
    let craft = 0,
      last = null;
    for (const q of squads || []) {
      if (!live(q) || teamOf(q) !== t || !q.type) continue;
      // the craft still flying; a bare record (no fighter list) brings its full complement
      const members = Array.isArray(q.fighters)
        ? q.fighters.filter(live).map(f => f.type)
        : q.type.has('Squadron_Units')
          ? q.type.list('Squadron_Units').map(n => db.type(n))
          : [q.type];
      for (const m of members)
        if (bomber(m)) {
          craft++;
          last = m;
        }
    }
    const run = last && last.str('Land_Bomber_Type').trim();
    return {
      faction: F,
      ships,
      bombard: ships.find(n => listed.includes(key(n))) || null,
      bombers: run && db.type(run) ? { type: db.type(run).name, count: craft } : null,
      station
    };
  });
  return { v: 1, src: 'combined', raid: false, fresh: true, defender: 1, teams };
}

// a team with warships or a station over the planet
export const armed = T => !!T && (T.ships?.length > 0 || !!T.station);

// What the orbit is to one team: hold (ours alone), contest (both), lost (theirs alone; home when we defend our own
// planet), open (nobody's). null when the record does not know the team.
export function roleOf(rec, team, isDefender = false) {
  const me = rec?.teams?.[team];
  if (!me) return null;
  const mine = armed(me),
    theirs = rec.teams.some((T, i) => i !== team && armed(T));
  return mine ? (theirs ? 'contest' : 'hold') : theirs ? (isDefender ? 'home' : 'lost') : 'open';
}
