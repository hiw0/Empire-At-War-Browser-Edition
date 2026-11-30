// Battlefront match flow on the HUD: the ticket bars (how far each side is from running dry, which side the held
// posts are draining, who is down to a last stand), and the radar's spotting rule (only enemies the side can see, or
// that just fired).
export const SPOT = {
  loud: 3, // seconds an enemy stays on the radar after firing
  every: 0.25, // how often the side's sight is worked out again
  sight: 150, // a unit's sight without Land_FOW_Reveal_Range
  post: 250, // a held post's sight without one
  vision: 1.4 // a unit sees at least this far past its weapon range, as bots do (VISION)
};

export const HUD_CSS = `
.sh-tickets span.sh-tk { display: flex; flex-direction: column; align-items: stretch; gap: 3px; min-width: calc(120px * var(--eaw-k, 1)); }
.sh-tk-r { display: flex; align-items: baseline; justify-content: center; }
.sh-tk-bar { position: relative; height: 4px; background: rgba(0,0,0,.6); box-shadow: 0 0 0 1px rgba(195,171,2,.3); }
.sh-tk-bar i { position: absolute; left: 0; top: 0; bottom: 0; background: var(--sh-enemy-soft, #ff7a64); transition: width .4s linear; }
.sh-tk.mine .sh-tk-bar i { background: var(--sh-ally-soft, #7cc7ff); }
.sh-tk.low b { color: rgb(235,80,50); }
.sh-tk.low .sh-tk-bar i, .sh-tk.stand b { animation: sh-blink 1s steps(2) infinite; }
.sh-tk.stand b { color: rgb(235,80,50); font-family: var(--eaw-bold); }
.sh-tk em { display: none; align-self: center; width: 0; height: 0; margin-left: 6px; border-left: 5px solid transparent; border-right: 5px solid transparent; border-top: 7px solid rgb(235,80,50); animation: sh-blink .8s steps(2) infinite; }
.sh-tk.drain em { display: inline-block; }
`;

// The ticket teams the next bleed beat takes a ticket from: a team holding more than half the open posts drains every
// other team that still has tickets. The same rule as Shooter.bleed, worked out from the points alone so a client
// (which never bleeds) shows it too.
export function drainedTeams(sh) {
  const w = sh.world,
    T = sh.tickets,
    out = new Set(),
    pts = w.points.filter(p => !p.locked);
  if (!T || !pts.length) return out;
  const held = new Map();
  for (const p of pts) if (p.side >= 0) held.set(w.team[p.side], (held.get(w.team[p.side]) || 0) + 1);
  for (const [team, n] of held) {
    if (n * 2 <= pts.length) continue;
    for (let s = 0; s < T.length; s++) if (w.team[s] !== team && T[s] > 0) out.add(sh.ticketTeam(s));
  }
  return out;
}

export class MatchHud {
  constructor(sh, pal) {
    this.sh = sh;
    this.pal = pal;
    this.key = '';
    this.stand = new Set();
    this.loud = new WeakMap();
    this.seen = new WeakSet();
    this.lookAt = -Infinity;
  }

  // Every shot fired (the host's onShot, a client's replayed shots): the shooter is on the enemy radar for a while.
  heard(s) {
    if (s && s.from) this.loud.set(s.from, this.sh.world.time);
  }

  // Whether a unit shows on the player's radar and maps: allies always; an enemy only when the side sees it or it fired
  // within SPOT.loud seconds, and never while cloaked.
  shows(u) {
    const sh = this.sh,
      w = sh.world;
    if (u.side < 0 || w.ally(u.side, sh.me)) return true;
    if (u.cloaked) return false;
    if (w.time - (this.loud.get(u) ?? -Infinity) < SPOT.loud) return true;
    if (u.seen === false) return false;
    if (w.time >= this.lookAt || w.time < this.lookAt - SPOT.every * 2) this.look();
    return this.seen.has(u);
  }

  // The enemies in sight of the player's side: any living ally, or a post it holds, within its sight range.
  look() {
    const sh = this.sh,
      w = sh.world,
      eyes = [],
      seen = (this.seen = new WeakSet());
    this.lookAt = w.time + SPOT.every;
    for (const u of w.units) {
      if (u.dead || u.gone || u.inside || u.side < 0 || !w.ally(u.side, sh.me)) continue;
      const r = Math.max((u.sight ??= u.type.num('Land_FOW_Reveal_Range', SPOT.sight)), (u.range || 0) * SPOT.vision);
      eyes.push(u.x, u.y, r * r);
    }
    for (const p of w.points) {
      if (p.side < 0 || !w.ally(p.side, sh.me)) continue;
      const r = (p.sight ??= p.type.num('Land_FOW_Reveal_Range', SPOT.post));
      eyes.push(p.x, p.y, r * r);
    }
    for (const e of w.units) {
      if (e.dead || e.gone || e.inside || e.cloaked || e.side < 0 || w.ally(e.side, sh.me)) continue;
      for (let i = 0; i < eyes.length; i += 3)
        if ((e.x - eyes[i]) ** 2 + (e.y - eyes[i + 1]) ** 2 <= eyes[i + 2]) {
          seen.add(e);
          break;
        }
    }
  }

  // One row per ticket team: its tickets against its own start, low, being drained, or down to a last stand.
  ticketRows() {
    const sh = this.sh,
      drained = drainedTeams(sh);
    return sh.teamTickets().map(e => {
      const t = Math.max(0, e.t),
        start = Math.max(1, sh.startOf(e.side));
      return {
        ...e,
        start,
        frac: Math.min(1, t / start),
        low: t > 0 && t <= sh.lowMark(e.side),
        drain: t > 0 && drained.has(e.team),
        stand: t <= 0
      };
    });
  }

  tickets() {
    const sh = this.sh,
      el = sh.ticketEl;
    if (!el) return;
    const rows = this.ticketRows();
    for (const r of rows) {
      if (!r.stand || this.stand.has(r.team) || sh.game.over) continue;
      // Out of tickets is not the end: the side fights on with what is in the field (lastStand).
      this.stand.add(r.team);
      if (r.mine) {
        sh.banner('LAST STAND');
        sh.announce('No reinforcements left - every soldier in the field counts', 'bad');
      } else sh.announce(`${r.label} has no reinforcements left - finish them`, 'good');
    }
    const key = rows.map(r => `${r.mine ? 1 : 0}${r.label}:${r.t}:${Math.round(r.frac * 240)}:${+r.low}${+r.drain}${+r.stand}`).join('|');
    if (this.key === key) return;
    this.key = key;
    el.replaceChildren(
      ...rows.map(r => {
        const sp = document.createElement('span'),
          top = document.createElement('div'),
          b = document.createElement('b'),
          em = document.createElement('em'),
          bar = document.createElement('div'),
          fill = document.createElement('i');
        sp.className = 'sh-tk' + (r.mine ? ' mine' : '') + (r.low ? ' low' : '') + (r.drain ? ' drain' : '') + (r.stand ? ' stand' : '');
        sp.title = r.drain ? 'Losing a ticket every few seconds: the other side holds most of the posts' : '';
        top.className = 'sh-tk-r';
        b.textContent = r.stand ? 'LAST STAND' : String(r.t);
        top.append(r.label, b, em);
        bar.className = 'sh-tk-bar';
        fill.style.width = `${(r.frac * 100).toFixed(1)}%`;
        bar.appendChild(fill);
        sp.append(top, bar);
        return sp;
      })
    );
  }
}
