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
  }

  team(s) {
    return this.sh.game?.teams?.[s];
  }

  role(s) {
    const R = this.rec,
      t = this.team(s);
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

  // How many hulls a side shows: up to three, one on the lowest detail level.
  skyCount(s) {
    const role = this.role(s);
    return role ? Math.min(ORBIT[role].sky, gfx.level === 0 ? 1 : 3) : undefined;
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

  // Deploy panel: the orbit line under the faction and tickets line, in the colour of whose orbit it is.
  paint(sub, s) {
    const text = this.line(s);
    if (!this.el && text && sub?.after) {
      this.el = document.createElement('div');
      this.el.className = 'sh-sub sh-orbit';
      sub.after(this.el);
    }
    if (!this.el || this.el.textContent === text) return;
    const role = this.role(s);
    this.el.textContent = text;
    this.el.style.color = role === 'hold' ? 'var(--sh-ally-soft)' : role === 'lost' || role === 'home' ? 'var(--sh-enemy-soft)' : '';
  }
}
