import { db } from '../gamedata.js';
import { mapHeader, mapTitle } from '../ted.js';
import { stageStart } from './transit.js';
import { orbitFromSpace, roleOf } from './orbitstate.js';

// Battlefront "Combined battle" (ours, skirmish and single player only): an Instant Battle in space, then a Battlefront
// ground battle on the paired land map, carrying over who holds orbit (orbitstate.js). Team 0 is the invader: it
// lands even when it lost in space, under fire. Nothing here runs unless the instant setup has `combined`.

const KEY = 'swr-combined';
// the ground battle's land skirmish settings: the quick-start menu's default credits, the default population cap
export const GROUND = { credits: 6000, popCap: 0 };

const up = s => String(s || '').toUpperCase();

// The land map for a space map: an _MP_SPACE_X skirmish map has its _MP_LAND_X (20 of the 24 do), a campaign map the
// planet's Land_Tactical_Map when that one is a skirmish land map too. null when there is none (Coruscant, Kashyyyk,
// Kuat, The Maw, generated maps): the player picks.
export function pairedLand(spaceMap, landMaps = []) {
  const name = up(spaceMap).split(/[\\/]/).pop(),
    mp = name.match(/^_MP_SPACE_(.+)$/),
    listed = n => landMaps.find(m => up(m) === up(n).trim()) || null;
  if (mp) return listed('_MP_LAND_' + mp[1]);
  if (!name.endsWith('.TED')) return null;
  if (!planetLand.has(name)) {
    const t = [...db.types.values()].find(t => up(t.str('Space_Tactical_Map')).trim() === name);
    planetLand.set(name, t ? t.str('Land_Tactical_Map') : '');
  }
  return planetLand.get(name) ? listed(planetLand.get(name)) : null;
}
// space map → its planet's land map ('' for none): the menu asks on every redraw, the types do not change
const planetLand = new Map();

// The land maps the ground battle can be fought on, the paired one first: every fleet's commander needs a start of
// its own there (land sides are per player), the paired map included.
export function landChoices(spaceMap, landMaps, fleets, players = m => mapHeader(m)?.players) {
  const paired = pairedLand(spaceMap, landMaps),
    fits = m => (players(m) ?? fleets) >= fleets,
    list = [...new Set([...(paired ? [paired] : []), ...landMaps])].filter(fits);
  return { paired: list.includes(paired) ? paired : null, list };
}

// Whether Instant Battle offers the ground battle: Battlefront on, two teams, a single player game, the player not
// only watching. Battlefront has no land multiplayer of this kind yet.
export const offered = ({ shooter, teams, net, spectate }) => !!shooter && teams === 2 && !net && !spectate;

// The ground battle's setup from the space battle's: the same sides and seats, a land skirmish played in Battlefront,
// the orbit record in place of a campaign. No instant armies, no type, no net: a plain land skirmish otherwise.
export function landSetupFrom(setup, orbit) {
  return {
    mode: 'land',
    mapFile: setup.combined.land,
    preBuilt: true,
    credits: GROUND.credits,
    popCap: GROUND.popCap,
    fog: false,
    teamFactions: setup.teamFactions.slice(),
    players: setup.players.map(p =>
      p.human
        ? { human: true, team: p.team, color: p.color, auto: false }
        : { human: false, team: p.team, difficulty: p.difficulty, color: p.color, auto: false }
    ),
    shooter: true,
    orbit: orbit || null
  };
}

// The space battle is over (main.js gameOver): what survived above the planet is taken just after, once. With the
// space worker a record plays its events (game over among them) before it moves and kills its units, so the ship whose
// loss ended the battle would still look alive right now. Taken once: watching on afterwards does not change it.
export function noteOrbit(game, later = queueMicrotask) {
  if (!game?.setup?.combined || game.combinedNoted) return;
  game.combinedNoted = true;
  later(() => takeOrbit(game));
}

// The record and a word on what comes next.
export function takeOrbit(game) {
  if (!game?.setup?.combined) return null;
  if (game.combinedOrbit !== undefined) return game.combinedOrbit;
  const w = game.world,
    rec = (game.combinedOrbit = orbitFromSpace(w?.units, w?.squads, game.setup.teamFactions));
  const t = game.human?.team?.id,
    role = rec && t >= 0 ? roleOf(rec, t, t === rec.defender) : null,
    where = mapTitle(game.setup.combined.land);
  if (role && game.message)
    game.message(
      role === 'hold'
        ? `Orbit held. Continue to take the fight to ${where}.`
        : role === 'contest'
          ? `Orbit contested. Continue to take the fight to ${where}.`
          : role === 'open'
            ? `Orbit clear. Continue to take the fight to ${where}.`
            : t === rec.defender
              ? `The enemy holds orbit. Continue to defend ${where}.`
              : `Orbit lost. Continue to land on ${where} under fire.`,
      role === 'lost' || role === 'home' ? 'bad' : 'good'
    );
  return rec;
}

// The summary's Continue: on to the ground battle.
export function toGround(game, go = stageStart) {
  return go(landSetupFrom(game.setup, takeOrbit(game)));
}

const load = () => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};
const store = on => {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {}
};

// Instant Battle's option row: the on/off button and the land map, the paired one first picked whenever the space map
// changes. Maps without room for every fleet's commander are left out; with none left the button says so and the
// battle stays a plain one. Hidden unless offered (the menu builds it only without a net session). menu() hands over
// the menu's own state when the row redraws: some of it is declared further down openInstantBattle.
export function combinedRow({ landMaps, el, button, select, menu, starts }) {
  const now = () => {
      const { st, filled, teamsUsed, players, watching } = menu();
      return {
        space: st.mapFile,
        fleets: filled().length,
        teams: teamsUsed().length,
        spectate: players.some(p => p.kind === 'you' && watching(p))
      };
    },
    allowed = m => offered({ shooter: globalThis.shooterMode, teams: m.teams, net: false, spectate: m.spectate }),
    st = { on: load(), land: null, from: null, list: '' },
    row = el('div', 'ib-tools ib-mapopts ib-combined');
  const toggle = button('', () => {
    st.on = !st.on;
    store(st.on);
    update();
  });
  const TITLE =
    'Combined battle (Battlefront): when the space battle ends, Continue takes it to the surface in a Battlefront ground battle. Warships that survived hang over their side, holding orbit brings faster drops and orbital strikes, losing it means landing under fire or reinforcing on foot.';
  let pick = el('span');
  row.append(toggle, pick);
  const update = () => {
    const m = now(),
      shown = allowed(m) && landMaps.length > 0;
    row.style.display = shown ? '' : 'none';
    if (!shown) return;
    const { paired, list } = landChoices(m.space, landMaps, m.fleets, starts);
    if (st.from !== m.space) {
      st.from = m.space;
      if (paired) st.land = paired;
    }
    if (!list.includes(st.land)) st.land = list[0] || null;
    const none = !st.land;
    toggle.disabled = none;
    toggle.textContent = none
      ? 'Then fight for the surface: no land map fits'
      : st.on
        ? 'Then fight for the surface: On'
        : 'Then fight for the surface: Off';
    toggle.title = none ? 'No land map has a start for every fleet: remove a fleet to fight on the surface after' : TITLE;
    toggle.classList.toggle('on', st.on && !none);
    const key = list.join('|') + '#' + st.land;
    if (key !== st.list) {
      st.list = key;
      const next = select(
        list.map(m => [m, mapTitle(m) + (m === paired ? ' (paired)' : '')]),
        st.land || '',
        v => {
          st.land = v;
          st.list = list.join('|') + '#' + v;
        }
      );
      next.title = 'The land map of the ground battle';
      pick.replaceWith(next);
      pick = next;
    }
    pick.style.display = st.on && !none ? '' : 'none';
  };
  return {
    el: row,
    update,
    // what goes into the instant setup: nothing unless the row is shown and on, with a land map that fits
    part: () => {
      if (!st.on || !landMaps.length || !allowed(now())) return {};
      update();
      return st.land ? { combined: { land: st.land } } : {};
    }
  };
}
