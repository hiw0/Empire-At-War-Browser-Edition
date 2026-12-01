// Space Battlefront HUD: the reticle, the craft's own bars and boost, the target box with its locked subsystem, the
// ability row, the radar, hints, the settings, the deploy screen and the shot-down banner, and the Battlefront rules'
// tickets, kill feed, hit and kill markers, points, scoreboard, low-ticket banner and pain arcs. It only draws what
// SpacePilot hands it; the frame, the deploy panel, the settings and the rules' pieces reuse the land Battlefront's
// classes (SHOOTER_CSS, HUD_CSS) so both modes look alike.
import { SHOOTER_CSS, PALETTES } from './shooter.js';
import { HUD_CSS } from './shooterhud.js';
import { eawSkin } from './eawskin.js';
import { iconUrl } from '../icons.js';

const PAL = PALETTES.normal;

const PILOT_CSS = `
body.chase-view canvas { cursor: none !important; }
body.space-pilot.shooter-on #hud > #messages { display: block !important; }
.sp-hud { position: fixed; inset: 0; pointer-events: none; z-index: 40; display: none; }
.sp-ret { position: absolute; left: 50%; top: 50%; width: 34px; height: 34px; margin: -17px 0 0 -17px; color: #d8e6f4; display: none; }
.sp-ret[data-state="in"] { color: ${PAL.enemySoft}; }
.sp-ret svg, .sp-nose svg { width: 100%; height: 100%; filter: drop-shadow(0 0 1px #000) drop-shadow(0 0 2px #000); }
.sp-nose { position: absolute; width: 18px; height: 18px; margin: -9px 0 0 -9px; color: rgba(255,215,106,.9); display: none; }
.sp-box { position: absolute; border: 2px dashed ${PAL.enemy}; box-shadow: 0 0 2px #000; display: none; }
.sp-box.lock { border-style: solid; }
.sp-sub { position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; border: 2px solid #ffd76a; transform: rotate(45deg); box-shadow: 0 0 2px #000; display: none; }
.sp-tsub { color: #ffd76a; display: none; }
.sp-boost { display: flex; align-items: center; gap: 8px; margin-top: 3px; }
.sp-boost .eaw-bar { flex: 1; margin: 0; }
.sp-boost span { font: 400 calc(10px * var(--eaw-k, 1)) var(--eaw-font); letter-spacing: .06em; color: var(--eaw-dim); white-space: nowrap; }
.sp-boost.on span { color: var(--eaw-gold); }
.sp-radar { position: absolute; right: 22px; bottom: 22px; width: calc(170px * var(--eaw-k, 1)); height: calc(170px * var(--eaw-k, 1)); border-radius: 50%; }
.sp-tgt { position: absolute; right: 22px; top: 120px; width: calc(230px * var(--eaw-k, 1)); padding: 4px 10px 6px; display: none; }
.sp-tgt .sh-me-n { color: ${PAL.enemySoft}; }
.sp-tgt .eaw-bar, .sp-me .eaw-bar { margin-top: 3px; }
.sp-abil { position: absolute; left: 22px; bottom: 132px; line-height: 18px; }
.sp-abil .off { color: var(--eaw-dim); }
.sp-abil .on { color: var(--eaw-gold); }
.sp-hint { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); white-space: nowrap; }
.sp-lock { position: absolute; left: 50%; top: 60%; transform: translateX(-50%); white-space: nowrap; display: none; }
.sp-flash { position: absolute; left: 50%; top: 30%; transform: translateX(-50%); white-space: nowrap; opacity: 0; transition: opacity .3s; }
.sp-flash.show { opacity: 1; transition: none; }
.sp-down { position: fixed; left: 50%; top: 34%; transform: translateX(-50%); z-index: 55; pointer-events: none; text-align: center; display: none; }
.sp-down b { display: block; font: 400 calc(26px * var(--eaw-k, 1)) var(--eaw-bold); color: rgb(225,70,45); text-shadow: 1px 1px 0 #000, -1px -1px 0 #000, 1px -1px 0 #000, -1px 1px 0 #000; }
.sp-down span { display: block; margin-top: 6px; }
.sp-kind { font: 400 calc(10px * var(--eaw-k, 1)) var(--eaw-font); letter-spacing: .06em; color: var(--eaw-dim); }
.sp-card-bars { width: 100%; }
.sp-card-bars .eaw-bar { height: 5px; margin-top: 2px; }
.sh-card.sp-locked { opacity: .55; }
.sp-feed { position: fixed; left: 18px; right: auto; top: 46px; z-index: 44; align-items: flex-start; pointer-events: none; }
.sp-arc { position: absolute; left: 50%; top: 50%; width: 180px; height: 180px; margin: -90px 0 0 -90px; border-radius: 50%; border: 5px solid transparent; border-top-color: rgba(255,40,30,.85); display: none; }
.sp-score { color: var(--eaw-gold); }
`;

const KIND_TEXT = {
  fighter: 'Fighter',
  bomber: 'Bomber',
  corvette: 'Corvette',
  frigate: 'Frigate',
  capital: 'Capital ship',
  hero: 'Hero',
  launch: 'New from a hangar'
};

const el = (tag, cls, parent, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  if (parent) parent.appendChild(e);
  return e;
};
const pct = v => Math.round(Math.max(0, Math.min(1, v || 0)) * 100) + '%';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export class PilotHud {
  constructor(pilot) {
    this.pilot = pilot;
    eawSkin();
    if (!document.getElementById('space-pilot-css')) {
      const st = document.createElement('style');
      st.id = 'space-pilot-css';
      st.textContent = SHOOTER_CSS + HUD_CSS + PILOT_CSS;
      document.head.appendChild(st);
    }
    document.body.classList.add('space-pilot');
    const root = (this.root = el('div', 'sp-hud', document.body));
    this.ret = el(
      'div',
      'sp-ret',
      root,
      '<svg viewBox="0 0 34 34" fill="none" stroke="currentColor" stroke-width="2"><circle cx="17" cy="17" r="9"/><path d="M17 1v9M17 24v9M1 17h9M24 17h9"/><circle cx="17" cy="17" r="1.2" fill="currentColor"/></svg>'
    );
    this.nose = el(
      'div',
      'sp-nose',
      root,
      '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 2l7 7-7 7-7-7z"/></svg>'
    );
    this.box = el('div', 'sp-box', root);
    this.sub = el('div', 'sp-sub', root);
    this.me = el('div', 'sh-me sp-me eaw-frame-s', root);
    this.meName = el('div', 'sh-me-n', this.me);
    const bar = parent => el('i', '', el('div', 'eaw-bar', parent));
    this.meHull = bar(this.me);
    this.meShield = bar(this.me);
    this.meHull.style.background = '#5fd35f';
    this.meShield.style.background = '#5fb3ff';
    this.meInfo = el('div', 'sh-me-s', this.me);
    this.meScore = el('div', 'sh-me-s sp-score', this.me);
    this.boostEl = el('div', 'sp-boost', this.me);
    this.boostBar = bar(this.boostEl);
    this.boostBar.style.background = '#ffd76a';
    this.boostText = el('span', '', this.boostEl);
    this.tgt = el('div', 'sp-tgt eaw-frame-s', root);
    this.tgtName = el('div', 'sh-me-n', this.tgt);
    this.tgtHull = bar(this.tgt);
    this.tgtShield = bar(this.tgt);
    this.tgtHull.style.background = PAL.enemy;
    this.tgtShield.style.background = '#5fb3ff';
    this.tgtSub = el('div', 'sh-me-s sp-tsub', this.tgt);
    this.tgtInfo = el('div', 'sh-me-s', this.tgt);
    this.abil = el('div', 'sp-abil sh-hudtext', root);
    this.hint = el('div', 'sp-hint sh-hudtext', root);
    this.lock = el('div', 'sp-lock sh-hudtext', root, 'Click to take the controls');
    this.flashEl = el('div', 'sp-flash sh-hudtext', root);
    this.radarEl = el('canvas', 'sp-radar', root);
    this.radarEl.width = this.radarEl.height = 200;
    this.down = el('div', 'sp-down', document.body, '<b></b><span class="sh-hudtext"></span>');
    // the rules' pieces: the red edge, the pain arcs and the hit marker while flying; the tickets, the feed, the
    // scoreboard and the banner in every state
    this.vig = el('div', 'sh-vig', root);
    this.arcs = [0, 1, 2, 3].map(() => el('div', 'sp-arc', root));
    this.mark = el(
      'div',
      'sh-hit',
      root,
      '<svg viewBox="0 0 40 40" width="40" height="40"><path d="M6 6L15 15M34 6L25 15M6 34L15 25M34 34L25 25" fill="none" stroke-width="3.2" stroke-linecap="round"/></svg>'
    );
    this.markPath = this.mark.querySelector('path');
    this.pops = 0;
    this.ticketEl = el('div', 'sh-tickets eaw-frame-s', document.body);
    this.ticketEl.style.display = 'none';
    this.feedEl = el('div', 'sh-feed sp-feed', document.body);
    this.boardEl = el('div', 'sh-board eaw-frame', document.body);
    this.bannerEl = el('div', 'sh-banner', document.body);
    this.buildDeploy();
  }

  // rows: [{ label, t, mine, frac, low, stand }], as the land Battlefront's ticket bars
  tickets(rows) {
    const E = this.ticketEl;
    E.style.display = rows.length ? 'flex' : 'none';
    const key = rows.map(r => r.label + (r.mine ? 1 : 0)).join('|');
    if (key !== this.ticketKey) {
      this.ticketKey = key;
      this.ticketRows = rows.map(() => {
        const sp = el('span', 'sh-tk'),
          top = el('div', 'sh-tk-r', sp),
          b = document.createElement('b'),
          fill = el('i', '', el('div', 'sh-tk-bar', sp));
        return { sp, top, b, fill };
      });
      E.replaceChildren(...this.ticketRows.map(e => e.sp));
    }
    rows.forEach((r, i) => {
      const e = this.ticketRows[i];
      e.sp.className = 'sh-tk' + (r.mine ? ' mine' : '') + (r.low ? ' low' : '') + (r.stand ? ' stand' : '');
      e.b.textContent = r.stand ? 'OUT' : String(r.t);
      e.top.replaceChildren(r.label, e.b);
      e.fill.style.width = `${(r.frac * 100).toFixed(1)}%`;
    });
  }

  // feed: [{ a, ally, v, vAlly, mine }]; ally null is no side (a kill without a shooter)
  drawFeed(feed) {
    const tint = a => (a === null ? '#bbb' : a ? PAL.allySoft : PAL.enemySoft);
    this.feedEl.replaceChildren(
      ...feed.map(f => {
        const row = el('div', 'sh-feed-row' + (f.mine ? ' mine' : '')),
          a = el('span', '', row),
          k = el('i', '', row),
          v = el('span', '', row);
        a.textContent = f.a || 'Unknown';
        a.style.color = tint(f.ally);
        k.textContent = '\u2715';
        v.textContent = f.v;
        v.style.color = tint(f.vAlly);
        return row;
      })
    );
  }

  showBoard(on) {
    this.boardEl.style.display = on ? 'block' : 'none';
  }

  // rows: { sides: [{ name, mine, cells }], pilots: [{ name, mine, cells }], line }
  drawBoard(rows) {
    const key = JSON.stringify(rows);
    if (key === this.boardKey) return;
    this.boardKey = key;
    const table = (head, list) => {
      const t = el('table', 'sh-tbl'),
        tr = el('tr', '', t);
      for (const h of head) el('th', '', tr).textContent = h;
      for (const r of list) {
        const row = el('tr', r.mine ? 'me' : '', t);
        for (const v of [r.name, ...r.cells]) el('td', '', row).textContent = String(v);
      }
      return t;
    };
    const head = el('div', 'sh-title');
    head.textContent = 'Scores';
    const out = [head, table(['Side', 'Ships', 'Fighters', 'Ships lost', 'Fighters lost', 'Tickets'], rows.sides)];
    if (rows.pilots.length) {
      const t = table(['Pilot', 'Kills', 'Assists', 'Deaths', 'Points'], rows.pilots);
      t.style.marginTop = '8px';
      out.push(t);
    }
    if (rows.line) {
      const d = el('div', 'sh-board-line');
      d.textContent = rows.line;
      out.push(d);
    }
    this.boardEl.replaceChildren(...out);
  }

  banner(text) {
    const e = this.bannerEl;
    e.textContent = text;
    e.classList.remove('show');
    void e.offsetWidth;
    e.classList.add('show');
  }

  popup(text, kind = '') {
    const e = el('div', 'sh-pop' + (kind ? ' ' + kind : ''), this.root);
    e.textContent = text;
    e.style.marginTop = `${-54 - (this.pops % 3) * 24}px`;
    this.pops++;
    setTimeout(() => {
      e.remove();
      this.pops = Math.max(0, this.pops - 1);
    }, 1100);
  }

  // The battle is over: the rules' pieces go with the rest.
  rulesOff() {
    this.ticketEl.style.display = 'none';
    this.feedEl.replaceChildren();
    this.showBoard(false);
  }

  showReticle(on) {
    document.body.classList.toggle('chase-view', !!on);
    this.ret.style.display = on ? 'block' : 'none';
  }

  aim(state) {
    this.ret.dataset.state = state || 'out';
  }

  flying(on) {
    this.root.style.display = on ? 'block' : 'none';
  }

  flash(text) {
    const f = this.flashEl;
    f.textContent = text;
    f.classList.add('show');
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => f.classList.remove('show'), 1800);
  }

  // info: { name, kind, hull, shield, info, boost, target, nose, abilities, locked, hint }
  update(o) {
    this.meName.textContent = o.name;
    this.meHull.style.width = pct(o.hull);
    this.meShield.parentElement.style.display = o.shield === null ? 'none' : '';
    if (o.shield !== null) this.meShield.style.width = pct(o.shield);
    this.meInfo.textContent = o.info;
    const B = o.boost;
    this.boostEl.style.display = B ? '' : 'none';
    if (B) {
      this.boostBar.style.width = pct(B.share);
      this.boostEl.classList.toggle('on', !!B.on);
      if (B.text !== this.boostText.textContent) this.boostText.textContent = B.text;
    }
    const t = o.target;
    this.tgt.style.display = t ? 'block' : 'none';
    if (t) {
      this.tgtName.textContent = t.name;
      this.tgtHull.style.width = pct(t.hull);
      this.tgtShield.parentElement.style.display = t.shield === null ? 'none' : '';
      if (t.shield !== null) this.tgtShield.style.width = pct(t.shield);
      this.tgtSub.style.display = t.sub ? 'block' : 'none';
      if (t.sub) this.tgtSub.textContent = `Subsystem: ${t.sub.name} ${pct(t.sub.health)}`;
      this.tgtInfo.textContent = t.info;
    }
    const b = t && t.screen;
    this.box.style.display = b ? 'block' : 'none';
    if (b) {
      const s = Math.max(16, Math.min(260, b.size));
      Object.assign(this.box.style, { left: b.x - s / 2 + 'px', top: b.y - s / 2 + 'px', width: s + 'px', height: s + 'px' });
      this.box.classList.toggle('lock', !!t.locked);
    }
    const h = t && t.sub && t.sub.screen;
    this.sub.style.display = h ? 'block' : 'none';
    if (h) Object.assign(this.sub.style, { left: h.x + 'px', top: h.y + 'px' });
    const n = o.nose;
    this.nose.style.display = n ? 'block' : 'none';
    if (n) Object.assign(this.nose.style, { left: n.x + 'px', top: n.y + 'px' });
    const ab = o.abilities
      .map(
        a =>
          `<div class="${a.on ? 'on' : a.ready ? '' : 'off'}"><span class="eaw-key">${esc(a.key)}</span>${esc(a.label)}${a.on ? ' - on' : a.wait > 0 ? ' - ' + Math.ceil(a.wait) + ' s' : ''}</div>`
      )
      .join('');
    if (ab !== this.abilKey) this.abil.innerHTML = this.abilKey = ab;
    if (o.hint !== this.hint.textContent) this.hint.textContent = o.hint;
    this.lock.style.display = o.locked ? 'none' : 'block';
    if (o.score !== undefined && o.score !== this.meScore.textContent) this.meScore.textContent = o.score;
    const M = o.marks;
    if (M) {
      this.mark.style.opacity = M.hit ? '1' : '0';
      this.markPath.style.stroke = M.kill ? '#ff4a32' : '#ffffff';
      this.mark.classList.toggle('kill', M.kill);
      this.arcs.forEach((a, i) => {
        const m = M.arcs[i];
        a.style.display = m ? 'block' : 'none';
        if (!m) return;
        a.style.opacity = String(m.alpha);
        a.style.transform = `rotate(${m.angle}rad)`;
      });
      this.vig.style.opacity = M.edge.toFixed(3);
    }
  }

  // The radar around the flown craft, the camera's heading up: your side blue, the enemy red (not while cloaked), the
  // locked target ringed, fighters small. A dot fades the further it is above or below you.
  radar(lead, yaw, lock, range) {
    const cv = this.radarEl,
      g = cv.getContext('2d'),
      w = this.pilot.world,
      me = this.pilot.me,
      W = cv.width,
      c = W / 2,
      k = (c - 6) / range,
      ca = Math.cos(-yaw + Math.PI / 2),
      sa = Math.sin(-yaw + Math.PI / 2);
    g.clearRect(0, 0, W, W);
    g.fillStyle = 'rgba(0,8,20,.6)';
    g.beginPath();
    g.arc(c, c, c - 2, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(160,200,255,.35)';
    g.lineWidth = 1;
    for (const r of [c - 2, (c - 2) / 2]) {
      g.beginPath();
      g.arc(c, c, r, 0, Math.PI * 2);
      g.stroke();
    }
    const own = this.pilot.craft;
    for (const u of w.units) {
      if (u.dead || u.hyper || u.isPad || !(u.player?.id >= 0) || u === lead) continue;
      const ally = u.player.team === me.team;
      if (!ally && (u.cloaked || (w.fog && !w.canSee(me, u)))) continue;
      const dx = u.x - lead.x,
        dy = u.y - lead.y;
      if (dx * dx + dy * dy > range * range) continue;
      const x = c + (dx * ca - dy * sa) * k,
        y = c - (dx * sa + dy * ca) * k,
        r = u.isFighter ? 1.6 : Math.max(2.5, Math.min(7, (u.hitRadius || 20) * k * 1.2)),
        dz = Math.abs((u.z || 0) - (lead.z || 0));
      g.globalAlpha = Math.max(0.35, 1 - dz / 1500);
      g.fillStyle = u.squad && u.squad === own ? '#ffd76a' : ally ? PAL.ally : PAL.enemy;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
      if (u === lock) {
        g.globalAlpha = 1;
        g.strokeStyle = '#ffd76a';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(x, y, r + 4, 0, Math.PI * 2);
        g.stroke();
      }
    }
    g.globalAlpha = 1;
    g.fillStyle = '#ffd76a';
    const a = lead.heading - yaw;
    g.save();
    g.translate(c, c);
    g.rotate(-a);
    g.beginPath();
    g.moveTo(0, -7);
    g.lineTo(5, 5);
    g.lineTo(-5, 5);
    g.closePath();
    g.fill();
    g.restore();
  }

  settingsShown() {
    return !!this.setEl && this.setEl.style.display !== 'none';
  }

  showSettings(on) {
    if (on && !this.setEl) this.buildSettings();
    if (this.setEl) this.setEl.style.display = on ? 'flex' : 'none';
  }

  // The land Battlefront's settings dialog (SHOOTER_CSS), with the settings a pilot uses: flight scheme, view,
  // mouse sensitivity, invert and aim assist. Saved under the same key as the land ones.
  buildSettings() {
    const P = this.pilot,
      C = P.cfg,
      E = (this.setEl = el('div', 'sh-set', document.body));
    E.style.display = 'none';
    E.innerHTML =
      '<div class="sh-frame sh-set-box eaw-frame"><div class="sh-head"><div class="sh-title">Space Battlefront Settings</div></div><div class="sh-set-body"></div><div class="sh-foot"><div></div><button class="sh-go eaw-btn">Done</button></div></div>';
    for (const ev of ['mousedown', 'mouseup', 'click', 'wheel', 'contextmenu']) E.addEventListener(ev, e => e.stopPropagation());
    const body = E.querySelector('.sh-set-body');
    const row = (label, input) => {
      const r = el('label', 'sh-set-row', body);
      el('span', '', r).textContent = label;
      r.appendChild(input);
    };
    const pick = (label, key, opts) => {
      const i = document.createElement('select');
      i.className = 'eaw-select';
      for (const [v, t] of opts) {
        const o = el('option', '', i);
        o.value = v;
        o.textContent = t;
      }
      i.value = C[key];
      i.onchange = () => P.setCfg(key, i.value);
      row(label, i);
    };
    const check = (label, key) => {
      const i = document.createElement('input');
      i.type = 'checkbox';
      i.className = 'eaw-check';
      i.checked = key === 'invert' ? !!C[key] : C[key] !== false;
      i.onchange = () => P.setCfg(key, i.checked);
      row(label, i);
    };
    pick('Flight controls', 'spaceAim', [
      ['mouse', 'Mouse aim: the craft flies where you look'],
      ['classic', 'Classic: W S throttle, A D turn']
    ]);
    pick('View', 'spaceView', [
      ['chase', 'Chase camera'],
      ['cockpit', 'Cockpit']
    ]);
    const wrapEl = el('div', 'sh-set-range'),
      i = el('input', 'eaw-range', wrapEl),
      v = el('b', '', wrapEl);
    i.type = 'range';
    i.min = 0.2;
    i.max = 3;
    i.step = 0.05;
    i.value = C.sens || 1;
    v.textContent = (+i.value).toFixed(2);
    i.oninput = () => {
      P.setCfg('sens', +i.value);
      v.textContent = (+i.value).toFixed(2);
    };
    row('Mouse sensitivity', wrapEl);
    check('Invert looking up and down', 'invert');
    check('Aim assist', 'assist');
    E.querySelector('.sh-go').onclick = () => P.closeSettings();
  }

  shotDown(title, line) {
    this.down.style.display = title ? 'block' : 'none';
    if (!title) return;
    this.down.firstChild.textContent = title;
    this.down.lastChild.textContent = line || '';
  }

  buildDeploy() {
    const p = (this.panel = el('div', 'sh-deploy', document.body));
    p.style.display = 'none';
    p.innerHTML = `
      <div class="sh-frame eaw-frame">
        <div class="sh-head"><div class="sh-title">Choose your craft</div><div class="sh-sub"></div></div>
        <div class="sh-body">
          <div class="sh-mapbox"><div class="sh-mapwrap eaw-frame-s"><canvas class="sh-map" width="460" height="460"></canvas></div><div class="sh-maphint">Gold: the craft you picked. Blue: your side. Red: the enemy.</div></div>
          <div class="sh-side">
            <div class="sh-label">Your craft</div>
            <div class="sh-cards"></div>
            <div class="sh-detail eaw-frame-s">
              <div class="sh-portrait"></div>
              <div class="sh-dtext"><div class="sh-dname"></div><div class="sh-dkind"></div><div class="sh-stats"></div></div>
            </div>
            <div class="sh-foot"><div class="sh-status"></div><button class="sh-go eaw-btn">Fly</button></div>
          </div>
        </div>
      </div>`;
    for (const ev of ['mousedown', 'mouseup', 'click', 'dblclick', 'wheel', 'contextmenu'])
      p.addEventListener(ev, e => e.stopPropagation());
    const q = s => p.querySelector(s);
    this.dSub = q('.sh-sub');
    this.dList = q('.sh-cards');
    this.dMap = q('.sh-map');
    this.dPortrait = q('.sh-portrait');
    this.dName = q('.sh-dname');
    this.dKind = q('.sh-dkind');
    this.dStats = q('.sh-stats');
    this.dStatus = q('.sh-status');
    this.dGo = q('.sh-go');
    this.dGo.onclick = () => this.pilot.deploySelected();
    this.dMap.addEventListener('mousedown', e => {
      const r = this.dMap.getBoundingClientRect();
      this.pilot.pickOnMap((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    });
  }

  deployShown() {
    return this.panel.style.display !== 'none';
  }

  showDeploy(on) {
    this.panel.style.display = on ? 'flex' : 'none';
    if (!on) this.cardKey = '';
  }

  // choices: [{ e, kind, name, icon, hull, shield }], sel: the chosen entity
  drawDeploy(choices, sel, status) {
    const key = choices.map(c => c.e.id).join(',');
    if (key !== this.cardKey) {
      this.cardKey = key;
      this.dList.innerHTML = '';
      this.cards = new Map();
      for (const c of choices) {
        const b = el('div', 'sh-card eaw-frame-s', this.dList);
        const icon = c.icon ? iconUrl(c.icon) : '';
        b.innerHTML = `<div class="sh-icon"${icon ? ` style="background-image:url('${icon}')"` : ''}></div><div class="sh-cname"></div><div class="sp-kind"></div><div class="sp-card-bars"><div class="eaw-bar"><i style="background:#5fd35f"></i></div><div class="eaw-bar"><i style="background:#5fb3ff"></i></div></div>`;
        b.querySelector('.sh-cname').textContent = c.name;
        b.querySelector('.sp-kind').textContent = KIND_TEXT[c.kind] || '';
        if (c.kind === 'launch') b.querySelector('.sp-card-bars').style.visibility = 'hidden';
        b.onclick = () => this.pilot.select(c.e);
        b.ondblclick = () => {
          this.pilot.select(c.e);
          this.pilot.deploySelected();
        };
        this.cards.set(c.e, b);
      }
    }
    for (const c of choices) {
      const b = this.cards.get(c.e),
        [h, s] = b.querySelectorAll('.sp-card-bars i');
      b.classList.toggle('on', c.e === sel);
      b.classList.toggle('sp-locked', !!c.locked);
      h.style.width = pct(c.hull);
      s.parentElement.style.display = c.shield === null ? 'none' : '';
      if (c.shield !== null) s.style.width = pct(c.shield);
    }
    const c = choices.find(x => x.e === sel);
    this.dSub.textContent = choices.length ? `${choices.length} craft ready` : 'Nothing to fly right now';
    if (c) {
      const icon = c.icon ? iconUrl(c.icon) : '';
      this.dPortrait.style.backgroundImage = icon ? `url('${icon}')` : 'none';
      this.dName.textContent = c.name;
      this.dKind.textContent =
        c.kind === 'launch'
          ? `From ${c.from} - a squadron waiting in it, or a new one for ${Math.ceil(c.cost)} tickets`
          : (KIND_TEXT[c.kind] || '') +
            (c.members > 1 ? ` - ${c.members} fighters` : '') +
            (c.locked ? ' - locked: earn points to fly a hero' : '');
      this.dStats.innerHTML =
        c.kind === 'launch'
          ? ''
          : `<div class="sh-stat"><span>Hull</span><div class="sh-bar eaw-bar"><i style="width:${pct(c.hull)};background:#5fd35f"></i></div></div>${
              c.shield === null
                ? ''
                : `<div class="sh-stat"><span>Shield</span><div class="sh-bar eaw-bar"><i style="width:${pct(c.shield)};background:#5fb3ff"></i></div></div>`
            }`;
    } else {
      this.dPortrait.style.backgroundImage = 'none';
      this.dName.textContent = '';
      this.dKind.textContent = '';
      this.dStats.innerHTML = '';
    }
    this.dGo.disabled = !c || !!c.locked;
    this.dStatus.textContent = status || '';
    this.drawMap(choices, sel);
  }

  drawMap(choices, sel) {
    const cv = this.dMap,
      g = cv.getContext('2d'),
      w = this.pilot.world,
      me = this.pilot.me,
      W = cv.width,
      H = cv.height,
      sx = w.max.x - w.min.x || 1,
      sy = w.max.y - w.min.y || 1,
      at = (x, y) => [((x - w.min.x) / sx) * W, (1 - (y - w.min.y) / sy) * H];
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(0,0,10,.85)';
    g.fillRect(0, 0, W, H);
    for (const u of w.units) {
      if (u.dead || u.hyper || !(u.player?.id >= 0) || u.isPad) continue;
      if (u.cloaked && u.player.team !== me.team) continue;
      const [x, y] = at(u.x, u.y),
        r = u.isFighter ? 1.2 : Math.max(2, Math.min(6, (u.hitRadius || 20) / 60));
      g.fillStyle = u.player.team === me.team ? PAL.ally : PAL.enemy;
      if (u.isStation) g.fillRect(x - 5, y - 5, 10, 10);
      else {
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.fill();
      }
    }
    const s = sel && (sel.isLaunch ? sel.b : sel.isSquad ? sel.fighters.find(f => !f.dead) : sel);
    if (s) {
      const [x, y] = at(s.x, s.y);
      g.strokeStyle = '#ffd76a';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, 9, 0, Math.PI * 2);
      g.stroke();
    }
    this.mapChoices = choices.map(c => {
      const l = c.e.isLaunch ? c.e.b : c.e.isSquad ? c.e.fighters.find(f => !f.dead) || c.e : c.e;
      return { e: c.e, x: (l.x - w.min.x) / sx, y: 1 - (l.y - w.min.y) / sy };
    });
  }

  dispose() {
    clearTimeout(this.flashTimer);
    this.root.remove();
    this.down.remove();
    this.panel.remove();
    this.setEl?.remove();
    this.ticketEl.remove();
    this.feedEl.remove();
    this.boardEl.remove();
    this.bannerEl.remove();
    document.body.classList.remove('space-pilot', 'chase-view');
  }
}
