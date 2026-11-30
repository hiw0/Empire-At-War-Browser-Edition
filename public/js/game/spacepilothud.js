// Space Battlefront HUD: the reticle, the craft's own bars, the target box, the ability row, hints, the deploy screen
// and the shot-down banner. It only draws what SpacePilot hands it; the frame and the deploy panel reuse the land
// Battlefront's classes (SHOOTER_CSS) so both modes look alike.
import { SHOOTER_CSS, PALETTES } from './shooter.js';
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
.sp-box { position: absolute; border: 2px solid ${PAL.enemy}; box-shadow: 0 0 2px #000; display: none; }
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
`;

const KIND_TEXT = { fighter: 'Fighter', bomber: 'Bomber', corvette: 'Corvette', frigate: 'Frigate', capital: 'Capital ship', hero: 'Hero' };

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
      st.textContent = SHOOTER_CSS + PILOT_CSS;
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
    this.me = el('div', 'sh-me sp-me eaw-frame-s', root);
    this.meName = el('div', 'sh-me-n', this.me);
    const bar = parent => el('i', '', el('div', 'eaw-bar', parent));
    this.meHull = bar(this.me);
    this.meShield = bar(this.me);
    this.meHull.style.background = '#5fd35f';
    this.meShield.style.background = '#5fb3ff';
    this.meInfo = el('div', 'sh-me-s', this.me);
    this.tgt = el('div', 'sp-tgt eaw-frame-s', root);
    this.tgtName = el('div', 'sh-me-n', this.tgt);
    this.tgtHull = bar(this.tgt);
    this.tgtShield = bar(this.tgt);
    this.tgtHull.style.background = PAL.enemy;
    this.tgtShield.style.background = '#5fb3ff';
    this.tgtInfo = el('div', 'sh-me-s', this.tgt);
    this.abil = el('div', 'sp-abil sh-hudtext', root);
    this.hint = el('div', 'sp-hint sh-hudtext', root);
    this.lock = el('div', 'sp-lock sh-hudtext', root, 'Click to take the controls');
    this.flashEl = el('div', 'sp-flash sh-hudtext', root);
    this.down = el('div', 'sp-down', document.body, '<b></b><span class="sh-hudtext"></span>');
    this.buildDeploy();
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

  // info: { name, kind, hull, shield, info, target, nose, abilities, locked, hint }
  update(o) {
    this.meName.textContent = o.name;
    this.meHull.style.width = pct(o.hull);
    this.meShield.parentElement.style.display = o.shield === null ? 'none' : '';
    if (o.shield !== null) this.meShield.style.width = pct(o.shield);
    this.meInfo.textContent = o.info;
    const t = o.target;
    this.tgt.style.display = t ? 'block' : 'none';
    if (t) {
      this.tgtName.textContent = t.name;
      this.tgtHull.style.width = pct(t.hull);
      this.tgtShield.parentElement.style.display = t.shield === null ? 'none' : '';
      if (t.shield !== null) this.tgtShield.style.width = pct(t.shield);
      this.tgtInfo.textContent = t.info;
    }
    const b = t && t.screen;
    this.box.style.display = b ? 'block' : 'none';
    if (b) {
      const s = Math.max(16, Math.min(260, b.size));
      Object.assign(this.box.style, { left: b.x - s / 2 + 'px', top: b.y - s / 2 + 'px', width: s + 'px', height: s + 'px' });
    }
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
      this.dKind.textContent = (KIND_TEXT[c.kind] || '') + (c.members > 1 ? ` - ${c.members} fighters` : '');
      this.dStats.innerHTML = `<div class="sh-stat"><span>Hull</span><div class="sh-bar eaw-bar"><i style="width:${pct(c.hull)};background:#5fd35f"></i></div></div>${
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
    this.dGo.disabled = !c;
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
    const s = sel && (sel.isSquad ? sel.fighters.find(f => !f.dead) : sel);
    if (s) {
      const [x, y] = at(s.x, s.y);
      g.strokeStyle = '#ffd76a';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, 9, 0, Math.PI * 2);
      g.stroke();
    }
    this.mapChoices = choices.map(c => {
      const l = c.e.isSquad ? c.e.fighters.find(f => !f.dead) || c.e : c.e;
      return { e: c.e, x: (l.x - w.min.x) / sx, y: 1 - (l.y - w.min.y) / sy };
    });
  }

  dispose() {
    clearTimeout(this.flashTimer);
    this.root.remove();
    this.down.remove();
    this.panel.remove();
    document.body.classList.remove('space-pilot', 'chase-view');
  }
}
