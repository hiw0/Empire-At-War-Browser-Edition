import { db } from '../gamedata.js';
import { gfx } from '../gfx.js';
import { orbitOf, roleOf, ORBIT } from './orbitstate.js';

// Battlefront: what the orbit above a ground battle means for each side (see orbitstate.js). Every method answers
// undefined without a record, so its hook keeps the old behaviour: a plain skirmish, or the "Orbit rules" setting off.
export class OrbitFront {
  constructor(sh) {
    this.sh = sh;
    this.rec = sh.cfg?.orbit !== false ? orbitOf(sh.game?.setup) : null;
    this.el = null;
    this.net = false;
  }

  // Client: the host's record (null when its "Orbit rules" are off or the battle has none). The host decides, as for
  // the shuttle and the sky, so a client's HUD always matches the hulls the host put in its sky.
  netRec(rec) {
    this.rec = rec && typeof rec === 'object' && Array.isArray(rec.teams) ? rec : null;
    this.net = true;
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

  // How many hulls the host lays out for a side: up to three. Each machine shows only the first on its lowest
  // detail level (few), so a host on low detail still hands its clients the whole fleet.
  skyCount(s) {
    const role = this.role(s);
    return role ? Math.min(ORBIT[role].sky, 3) : undefined;
  }

  few() {
    return gfx.level === 0;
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

  // Deploy panel: the orbit line on its own row under the header (the header is a flex row: inside it the line would
  // squeeze in beside the title), right-aligned under the faction and tickets text, in the colour of whose orbit it is.
  paint(sub, s) {
    const text = this.line(s),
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
