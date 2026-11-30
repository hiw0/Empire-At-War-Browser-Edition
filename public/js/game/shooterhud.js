import * as THREE from 'three';
import { heightAt } from './terrain.js';

// Battlefront match flow on the HUD: the ticket bars (how far each side is from running dry, which side the held
// posts are draining, who is down to a last stand), the radar's spotting rule (only enemies the side can see, or that
// just fired), and command post markers that stay on the screen edge with their distance and an under-attack state.
export const SPOT = {
  loud: 3, // seconds an enemy stays on the radar after firing
  every: 0.25, // how often the side's sight is worked out again
  sight: 150, // a unit's sight without Land_FOW_Reveal_Range
  post: 250, // a held post's sight without one
  vision: 1.4 // a unit sees at least this far past its weapon range, as bots do (VISION)
};
export const POSTS = {
  near: 140, // the marker fades out when this close, the capture panel takes over
  edge: 44, // off-screen markers sit this far inside the screen edge
  say: 20 // seconds before the same post is called out as under attack again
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

const _c = new THREE.Vector3();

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

// Where an off-screen marker sits: on the screen rectangle inset by pad, along the direction (dx right, dy up) from
// the centre. a is the screen angle it points to.
export function pinToEdge(dx, dy, W, H, pad) {
  if (Math.hypot(dx, dy) < 1e-9) dy = -1;
  const hw = W / 2 - pad,
    hh = H / 2 - pad,
    k = Math.min(Math.abs(dx) > 1e-9 ? hw / Math.abs(dx) : Infinity, Math.abs(dy) > 1e-9 ? hh / Math.abs(dy) : Infinity);
  return { x: W / 2 + dx * k, y: H / 2 - dy * k, a: Math.atan2(-dy, dx) };
}

export class MatchHud {
  constructor(sh, pal) {
    this.sh = sh;
    this.pal = pal;
    this.key = '';
    this.rows = [];
    this.stand = new Set();
    this.loud = new WeakMap();
    this.seen = new WeakSet();
    this.lookAt = -Infinity;
    this.attacked = new WeakMap();
    this.saidAt = new WeakMap();
    this.capOn = false;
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
    // With fog on the game has already worked out what the side sees (reveals, pings, structures once seen, the
    // linger), so the radar shows what the world draws.
    if (w.viewSide !== undefined && w.ally(w.viewSide, sh.me)) return u.seen !== false;
    if (u.seen === false) return false;
    // Fog off: buildings never move and the map is open, so they always show; units only when someone sees them.
    if (u.structure) return true;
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
    // Rows are built once per team list and then changed in place, so the bars slide and the blinks keep their beat.
    const key = rows.map(r => `${r.mine ? 1 : 0}${r.label}`).join('|');
    if (this.key !== key || this.el !== el) {
      this.key = key;
      this.el = el;
      this.rows = rows.map(() => {
        const sp = document.createElement('span'),
          top = document.createElement('div'),
          b = document.createElement('b'),
          em = document.createElement('em'),
          bar = document.createElement('div'),
          fill = document.createElement('i');
        top.className = 'sh-tk-r';
        bar.className = 'sh-tk-bar';
        bar.appendChild(fill);
        sp.append(top, bar);
        return { sp, top, b, em, fill, label: null, cls: null, text: null, width: null };
      });
      el.replaceChildren(...this.rows.map(e => e.sp));
    }
    rows.forEach((r, i) => {
      const e = this.rows[i],
        cls = 'sh-tk' + (r.mine ? ' mine' : '') + (r.low ? ' low' : '') + (r.drain ? ' drain' : '') + (r.stand ? ' stand' : ''),
        text = r.stand ? 'LAST STAND' : String(r.t),
        width = `${(r.frac * 100).toFixed(1)}%`;
      if (e.label !== r.label) {
        e.label = r.label;
        e.top.replaceChildren(r.label, e.b, e.em);
      }
      if (e.cls !== cls) {
        e.sp.className = e.cls = cls;
        e.sp.title = r.drain ? 'Losing a ticket every few seconds: the other side holds most of the posts' : '';
      }
      if (e.text !== text) e.b.textContent = e.text = text;
      if (e.width !== width) e.fill.style.width = e.width = width;
    });
  }

  // Command post markers. On screen: the post's letter, a capture ring and the distance. Off screen or behind: pinned
  // to the screen edge, pointing the way. A post of ours being taken or contested pulses and reads UNDER ATTACK, and is
  // called out once when it starts.
  posts(x, cam, W, H, dpr) {
    const sh = this.sh,
      w = sh.world,
      P = this.pal,
      at = cam.position,
      now = performance.now();
    cam.updateMatrixWorld();
    for (const p of w.points) {
      if (!p.reinforce) continue;
      const own = p.side >= 0 && w.ally(p.side, sh.me),
        hit = own && p.taker !== -1 && !(p.taker >= 0 && w.ally(p.taker, sh.me)),
        L = sh.letterOf(p);
      if (hit && !this.attacked.get(p) && now - (this.saidAt.get(p) ?? -Infinity) > POSTS.say * 1000) {
        this.saidAt.set(p, now);
        sh.announce(`Command post ${L} is under attack`, 'bad');
      }
      this.attacked.set(p, hit);
      const d = Math.hypot(p.x - at.x, p.y - at.y),
        fade = Math.min(1, Math.max(0, (d - POSTS.near * 0.5) / POSTS.near));
      if (fade <= 0.02) continue;
      const z = (p.z || heightAt(w.terrain, p.x, p.y)) + 70;
      _c.set(p.x, p.y, z).project(cam);
      const on = _c.z <= 1 && _c.z >= -1 && Math.abs(_c.x) <= 1 && Math.abs(_c.y) <= 1;
      let px = (_c.x * 0.5 + 0.5) * W,
        py = (-_c.y * 0.5 + 0.5) * H,
        a = null;
      if (!on) {
        // Camera space keeps the true direction for a post behind the camera, where the projection flips.
        _c.set(p.x, p.y, z).applyMatrix4(cam.matrixWorldInverse);
        const e = pinToEdge(_c.x, _c.y, W, H, POSTS.edge * dpr);
        px = e.x;
        py = e.y;
        a = e.a;
      }
      const r = (on ? 12 : 10) * dpr,
        col = p.side < 0 ? '190,190,190' : own ? P.allyRGB : P.enemyRGB,
        busy = p.taker !== -1,
        pulse = hit ? 0.45 + 0.55 * Math.abs(Math.sin(now / 110)) : busy ? 0.55 + 0.45 * Math.sin(now / 160) : 1;
      x.globalAlpha = fade * (on || hit ? 0.95 : 0.75);
      if (a !== null) {
        x.fillStyle = `rgba(${hit ? P.enemyRGB : col},0.95)`;
        x.beginPath();
        x.moveTo(px + Math.cos(a) * (r + 9 * dpr), py + Math.sin(a) * (r + 9 * dpr));
        x.lineTo(px + Math.cos(a + 0.5) * (r + 2 * dpr), py + Math.sin(a + 0.5) * (r + 2 * dpr));
        x.lineTo(px + Math.cos(a - 0.5) * (r + 2 * dpr), py + Math.sin(a - 0.5) * (r + 2 * dpr));
        x.closePath();
        x.fill();
      }
      x.fillStyle = 'rgba(8,10,14,0.75)';
      x.beginPath();
      x.arc(px, py, r, 0, Math.PI * 2);
      x.fill();
      x.lineWidth = 2.5 * dpr;
      x.strokeStyle = `rgba(${col},${pulse})`;
      x.stroke();
      if (busy) {
        x.strokeStyle = p.taker >= 0 && w.ally(p.taker, sh.me) ? `rgba(${P.allyRGB},1)` : `rgba(${P.enemyRGB},1)`;
        x.beginPath();
        x.arc(px, py, r + 3 * dpr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, p.progress));
        x.stroke();
      }
      x.fillStyle = `rgb(${col})`;
      x.font = `bold ${(on ? 13 : 11) * dpr}px Arial,sans-serif`;
      x.textAlign = 'center';
      x.textBaseline = 'middle';
      x.fillText(L, px, py + dpr);
      x.font = `${10 * dpr}px Arial,sans-serif`;
      x.fillStyle = 'rgba(232,220,184,0.85)';
      x.fillText(`${Math.round(d / 8)} m`, px, py + r + 9 * dpr);
      if (hit) {
        x.font = `bold ${10 * dpr}px Arial,sans-serif`;
        x.fillStyle = `rgba(${P.enemyRGB},${pulse})`;
        x.fillText('UNDER ATTACK', px, py + r + 21 * dpr);
      }
    }
    x.globalAlpha = 1;
  }

  // Flash tips sit under the capture panel while it shows, not behind it.
  tipBelow(cap) {
    const sh = this.sh;
    if (cap === this.capOn) return;
    this.capOn = cap;
    this.tipTop ??= sh.tip.style.top;
    sh.tip.style.top = cap ? `${sh.cap.offsetTop + sh.cap.offsetHeight + 6}px` : this.tipTop;
  }
}
