import * as THREE from 'three';
import { db, skirmishStation } from '../gamedata.js';
import { loadModel, lighting, updateBillboards } from '../model.js';
import { AnimState } from '../ala.js';
import { heightAt, CELL } from './terrain.js';
import { buildsFor } from './land.js';
import { basisOf } from '../particlesim.js';
import { tierOf, bigShip } from './orbitstate.js';

// Battlefront: each side's capital ship hangs in the sky past its own map edge, and its reinforcement dropships leave
// it, fly down to where their LAND animation starts, and fly back up into it after TAKEOFF.
// The ship is placed at a "true" spot, far out and high up, at a believable size. Seen from the ground that is several
// thousand units away, deep in the map's fog and close to the far plane, so every frame it is drawn scaled down
// towards the camera instead: scaling about the eye gives the very same picture, but its distance (and so its fog)
// is chosen here. A dropship flying from it takes the same scale at the hangar and grows back to its own size by the
// time it reaches the landing animation, so it stays in front of the hull it leaves.
export const SKY = {
  alt: 2400, // ship centre above the highest ground
  out: 1600, // beyond the side's home, outwards from the map centre
  len: [2000, 1300, 850], // shown length of a capital ship, a frigate, a corvette
  speed: 600, // dropship descent speed, for the descent time
  min: 4,
  max: 8,
  drift: 140, // slow drift along the ship's heading, there and back
  driftT: 300,
  haze: [0.8, 0.55], // clear part of the ship's colour near and far, the rest is the map's fog tint
  hazeAt: [2500, 9000],
  gap: 250, // between two hulls of one orbit fleet, side by side along the edge
  guess: { back: 900, up: 1600 } // where a LAND animation starts, before the craft is loaded
};
const DOWN = new THREE.Vector3(0, 0, -1),
  UP = new THREE.Vector3(0, 0, 1),
  _a = new THREE.Vector3(),
  _b = new THREE.Vector3(),
  _c = new THREE.Vector3(),
  _d = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()],
  _m = new THREE.Matrix4();

const heroShip = t => [...t.categories()].some(c => c.includes('HERO')) || t.bool('Is_Named_Hero') || t.bool('Is_Generic_Hero');
const owns = (t, F) => t.list('Affiliation').some(a => a.toUpperCase() === F);
const smooth = s => s * s * (3 - 2 * s);
const lerpAngle = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;

// The space ships a faction would show over its battle, best first: a capital ship before a frigate before a corvette;
// within one class, one in orbit above the planet (a galactic battle) first, then what its skirmish space stations
// build (the station level it first appears at, then the build list order), then any ship of the faction, cheapest
// first. Named heroes are only taken when they are in orbit.
export function shipChoices(faction, orbit = []) {
  const F = String(faction || '').toUpperCase();
  if (!F) return [];
  const rows = [],
    seen = new Set(),
    add = (t, src, rank) => {
      if (!bigShip(t) || seen.has(t)) return;
      seen.add(t);
      rows.push({ t, tier: tierOf(t), src, rank });
    };
  const count = new Map();
  for (const n of orbit) {
    const t = db.type(String(n));
    if (t) count.set(t, (count.get(t) || 0) + 1);
  }
  for (const [t, n] of [...count].sort((a, b) => b[1] - a[1])) add(t, 0, -n);
  let order = 0;
  for (
    let st = skirmishStation(F), guard = 0, seenSt = new Set();
    st && guard < 8 && !seenSt.has(st);
    st = db.type(st.str('Next_Level_Base')), guard++
  ) {
    seenSt.add(st);
    for (const t of buildsFor(st, F)) if (!heroShip(t)) add(t, 1, order++);
  }
  for (const t of db.types.values()) if (owns(t, F) && !heroShip(t)) add(t, 2, t.num('Build_Cost_Credits', 1e6));
  rows.sort((a, b) => a.tier - b.tier || a.src - b.src || a.rank - b.rank);
  return rows.map(r => r.t);
}

// Ship types in orbit above a galactic battle's planet, for one faction (empty outside the galactic campaign).
export function orbitShips(setup, faction) {
  const C = setup?.campaign,
    fleets = C?.galaxy?.fleets,
    F = String(faction || '').toUpperCase();
  if (!Array.isArray(fleets) || C.planet === undefined) return [];
  const out = [];
  for (const f of fleets)
    if (f && f.planet === C.planet && !f.leg && String(f.owner || '').toUpperCase() === F)
      for (const u of f.units || []) out.push(Array.isArray(u) ? u[0] : u);
  return out;
}

// Where dropships leave a ship, in its model's own space: the fighter bay hardpoint's bone, the squadron spawn bones,
// a bone named like a hangar, else the middle of its underside.
export function hangarOf(type, inst) {
  let bone = null;
  for (const n of type.list('HardPoints')) {
    const d = db.hardpoint(n);
    if (d && /FIGHTER_BAY|HANGAR/i.test(d.str('Type')))
      bone = inst.bone(d.str('Attachment_Bone')) || inst.bone(d.str('Collision_Mesh')) || null;
    if (bone) break;
  }
  for (const n of type.list('Spawned_Squadron_Location_Bones')) bone ||= inst.bone(n.trim()) || null;
  bone ||= inst.bones.find(b => /HANGAR|LAUNCH|FIGHTER_?BAY|^SPAWN_?\d*$/i.test(b.name)) || null;
  inst.root.updateMatrixWorld(true);
  const box = inst.box;
  if (!bone) return new THREE.Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.min.z);
  _m.copy(inst.root.matrixWorld).invert();
  return new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld).applyMatrix4(_m);
}

// A smooth curve from p0 to p3 that starts with velocity v0 and ends with velocity v3 (world units a second) over
// dur seconds: a cubic Bezier whose arms are a third of each velocity times the duration, kept short of looping.
export function flightPath(p0, v0, p3, v3, dur) {
  const len = p0.distanceTo(p3) || 1,
    arm = (v, k) => {
      const d = (v.length() * dur) / 3;
      return v.clone().setLength(Math.min(len * 0.6, d) * k);
    };
  const P = {
    p0: p0.clone(),
    p1: p0.clone().add(arm(v0, 1)),
    p2: p3.clone().sub(arm(v3, 1)),
    p3: p3.clone(),
    dur,
    at(s, out = new THREE.Vector3()) {
      const t = Math.max(0, Math.min(1, s)),
        u = 1 - t;
      return out
        .copy(P.p0)
        .multiplyScalar(u * u * u)
        .addScaledVector(P.p1, 3 * u * u * t)
        .addScaledVector(P.p2, 3 * u * t * t)
        .addScaledVector(P.p3, t * t * t);
    },
    vel(s, out = new THREE.Vector3()) {
      const t = Math.max(0, Math.min(1, s)),
        u = 1 - t;
      const [a, b, c] = _d;
      a.subVectors(P.p1, P.p0).multiplyScalar(3 * u * u);
      b.subVectors(P.p2, P.p1).multiplyScalar(6 * u * t);
      c.subVectors(P.p3, P.p2).multiplyScalar(3 * t * t);
      return out
        .copy(a)
        .add(b)
        .add(c)
        .multiplyScalar(1 / Math.max(1e-3, dur));
    }
  };
  return P;
}

// From the hangar down to where the LAND animation starts, arriving at the speed the animation starts with.
export function descentPath(hangar, landAt, landVel, dur) {
  const len = hangar.distanceTo(landAt),
    toward = _a.set(landAt.x - hangar.x, landAt.y - hangar.y, 0),
    out = DOWN.clone()
      .addScaledVector(toward.lengthSq() > 1 ? toward.normalize() : toward, 0.35)
      .setLength((len * 0.9) / dur);
  return flightPath(hangar, out, landAt, landVel, dur);
}

// Back up from where TAKEOFF ends, leaving at the speed it ends with, and into the hangar from below.
export function climbPath(from, fromVel, hangar, dur) {
  const len = from.distanceTo(hangar);
  return flightPath(from, fromVel, hangar, UP.clone().setLength((len * 0.9) / dur), dur);
}

export const descentTime = (from, to) => Math.max(SKY.min, Math.min(SKY.max, from.distanceTo(to) / SKY.speed));

const centroid = (inst, out) => {
  out.set(0, 0, 0);
  for (const b of inst.bones) out.add(_c.setFromMatrixPosition(b.matrixWorld));
  return out.multiplyScalar(1 / Math.max(1, inst.bones.length));
};

// Where a landing craft's LAND animation starts and how fast it is moving there, relative to the craft's resting
// holder (world units, the holder's heading and scale applied): its first frame and one a fifth of a second in.
export function landStart(holder, inst, clip) {
  const S = new AnimState(inst, clip, {}),
    dt = Math.min(0.2, clip.duration * 0.05),
    a = new THREE.Vector3(),
    b = new THREE.Vector3();
  S.seek(0);
  holder.updateMatrixWorld(true);
  centroid(inst, a);
  S.seek(dt / clip.duration);
  holder.updateMatrixWorld(true);
  centroid(inst, b);
  return {
    at: a.sub(holder.position),
    vel: b
      .sub(holder.position)
      .sub(a)
      .multiplyScalar(1 / dt)
  };
}

export class SkyFleet {
  constructor(sh) {
    this.sh = sh;
    this.ships = [];
    this.spare = [];
    this.types = [];
    this.planned = false;
    this.flying = new Set();
    this.track = new Set();
    this.homing = [];
    this.starts = new Map();
    this.air = null;
    this.driven = false;
  }

  on() {
    const sh = this.sh;
    return sh.cfg.sky !== false && !sh.benchN && (sh.netClient || sh.waves.on());
  }

  // The ship type of every side, chosen at once so its model loads before the first wave launches.
  prepare() {
    if (this.prepared || !this.on()) return;
    this.prepared = true;
    const g = this.sh.game;
    (g.factions || []).forEach((f, s) => {
      if (!f || db.faction(f)?.bool('Is_Neutral')) return;
      // orbit rules: the real survivors in orbit, or none for a side without warships there
      this.types[s] = this.sh.orbit?.ships(s) ?? shipChoices(f, orbitShips(g.setup, f));
    });
  }

  // Host: places a ship for every side that has somewhere to land, past its home and its map edge.
  // A client takes the host's layout instead, once it has it and its own setting lets it show.
  plan() {
    if (this.sh.netClient) {
      if (this.netRec && !this.planned) this.netFleet(this.netRec);
      return;
    }
    // bases and their homes are in place a moment after the start
    if (this.planned || !this.on() || !(this.sh.world.time >= 0.5)) return;
    this.prepare();
    const sh = this.sh,
      w = sh.world,
      map = sh.game.map || {},
      size = (w.n || 0) * CELL,
      lo = map.playMin || [0, 0],
      hi = map.playMax || [size, size],
      cx = (lo[0] + hi[0]) / 2,
      cy = (lo[1] + hi[1]) / 2;
    this.planned = true;
    let top = 0;
    if (w.terrain)
      for (let i = 0; i <= 12; i++)
        for (let j = 0; j <= 12; j++)
          top = Math.max(top, heightAt(w.terrain, lo[0] + ((hi[0] - lo[0]) * i) / 12, lo[1] + ((hi[1] - lo[1]) * j) / 12));
    const recs = [],
      bases = [];
    this.types.forEach((list, s) => {
      if (!list?.length) return;
      const zones = sh.waves.zones(s),
        home = sh.home(s) || sh.hq(s);
      if (!zones.length && !home) return;
      const at = home || zones.reduce((p, z) => ({ x: p.x + z.x / zones.length, y: p.y + z.y / zones.length }), { x: 0, y: 0 });
      let ux = at.x - cx,
        uy = at.y - cy;
      const d = Math.hypot(ux, uy);
      if (d < 1) [ux, uy] = [Math.cos(s * Math.PI), Math.sin(s * Math.PI)];
      else [ux, uy] = [ux / d, uy / d];
      const x = at.x + ux * SKY.out,
        y = at.y + uy * SKY.out;
      // orbit rules may show up to three hulls of different types (one without them)
      for (const t of list.slice(0, this.sh.orbit?.skyCount(s) ?? 1)) {
        // allies share a home, a side may show several hulls: each next one moves along the edge, clear of the first,
        // to either side in turn. An orbit fleet spaces them by their shown lengths (a hull's long axis lies along the
        // edge, two capital ships 0.9 lengths apart would overlap); one hull a side keeps the allies' old spacing.
        const near = bases.filter(b => Math.hypot(b.x - x, b.y - y) < SKY.len[0] * 0.8),
          half = SKY.len[Math.max(0, tierOf(t))] / 2,
          dir = near.length % 2 ? 1 : -1,
          k = !near.length
            ? 0
            : this.sh.orbit?.skyCount(s) === undefined
              ? dir * Math.ceil(near.length / 2) * SKY.len[0] * 0.9
              : dir * (Math.max(...near.map(b => b.k * dir + b.half)) + SKY.gap + half);
        bases.push({ x, y, k, half });
        recs.push([
          s,
          t.name,
          Math.round(x - uy * k),
          Math.round(y + ux * k),
          Math.round(top + SKY.alt),
          Math.round((Math.atan2(uy, ux) + Math.PI / 2) * 100) / 100
        ]);
      }
    });
    for (const r of recs) this.add(r);
    const N = sh.game.shooterNet;
    // the host's orbit record goes with it, so a client's orbit line matches this sky
    if (N && N.peers?.size && this.ships.length) N.events.push(['sky', this.rec(), sh.orbit?.netOut() ?? null]);
  }

  // What a client needs to show the host's ships: side, type, spot and heading of each. The type is the one being
  // loaded when it is not in yet (plan sends this at once).
  rec() {
    this.plan();
    return this.planned ? [...this.ships.map(S => [S.side, (S.type || S.list[0]).name, S.x, S.y, S.z, S.heading]), ...this.spare] : null;
  }

  // Client: the host's layout. Kept, so a client whose setting is off now shows it once turned on. orb is the host's
  // orbit record (null for none), taken before the layout so both agree.
  netFleet(list, orb) {
    if (orb !== undefined) this.sh.orbit?.netRec(orb);
    if (!Array.isArray(list)) return;
    this.netRec = list;
    if (this.planned || !this.on()) return;
    this.planned = true;
    // the constructor's prepare ran before this was known to be a client (and so may have skipped)
    this.prepare();
    for (const r of list) if (Array.isArray(r) && r.length >= 6) this.add(r.map((v, i) => (i === 1 ? String(v) : +v || 0)));
  }

  add([side, name, x, y, z, heading]) {
    const own = this.types[side] || [],
      list = [...new Set([db.type(name), ...own].filter(Boolean))];
    if (!list.length) return;
    // an orbit fleet on this machine's lowest detail level: its first hull only, the rest kept for rec()
    if (this.sh.orbit?.few() && this.ships.some(S => S.side === side)) return void this.spare.push([side, name, x, y, z, heading]);
    const S = { side, x, y, z, heading, type: null, list, inst: null, holder: null, ready: false, k: 1, fx: [] };
    this.ships.push(S);
    this.load(S);
  }

  async load(S) {
    const w = this.sh.world;
    for (const t of S.list) {
      const inst = await loadModel(t.str('Space_Model_Name'), { teamColor: w.teamColorFor?.(S.side, t) || null }).catch(() => null);
      if (this.gone) return;
      if (!inst || !inst.bones.length) continue;
      inst.root.updateMatrixWorld(true);
      const box = inst.box,
        len = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, 1),
        tier = Math.max(0, tierOf(t));
      for (const [name, m] of inst.meshByName) {
        if (/BLAST|SHIELD|DAMAGE|DECAL/.test(name)) m.visible = false;
        else if (/^ENGINE/.test(name)) m.visible = true;
      }
      const holder = new THREE.Group();
      holder.add(inst.root);
      // no userData.casts: the shadow pass leaves it out, it never shades the battlefield
      w.scene.add(holder);
      Object.assign(S, {
        type: t,
        inst,
        holder,
        scale: Math.max(0.3, Math.min(8, SKY.len[tier] / len)),
        radius: Math.hypot(Math.max(-box.min.x, box.max.x), Math.max(-box.min.y, box.max.y), Math.max(-box.min.z, box.max.z)),
        hangar: hangarOf(t, inst),
        ready: true
      });
      S.proxies = (inst.proxies || []).filter(p => /engine/i.test(p.name) && !p.hidden);
      this.pose(S, this.sh.world.time);
      return;
    }
    S.failed = true;
  }

  // The ship a side's crafts use, loaded or not: its own, else an ally's; a loaded one first, one that failed last.
  shipOf(side) {
    const ally = this.sh.world.ally;
    let best = null,
      rank = 9;
    for (const S of this.ships) {
      const r = (S.side === side ? 0 : ally?.(S.side, side) ? 1 : 9) + (S.ready ? 0 : S.failed ? 4 : 2);
      if (r < rank) [best, rank] = [S, r];
    }
    return rank < 9 ? best : null;
  }

  ship(side) {
    if (!this.on()) return null;
    const S = this.shipOf(side);
    return S && S.ready ? S : null;
  }

  // The ship's true place at a time: a slow drift along its heading, a slight bob and sway.
  pose(S, t) {
    const a = Math.sin((t * Math.PI * 2) / SKY.driftT) * SKY.drift;
    S.px = S.x + Math.cos(S.heading) * a;
    S.py = S.y + Math.sin(S.heading) * a;
    S.pz = S.z + Math.sin((t * Math.PI * 2) / 53) * 12;
    S.yaw = S.heading + Math.sin((t * Math.PI * 2) / 410) * 0.02;
  }

  // The hangar of a ship in the world, at its true place and size.
  hangarAt(S, out = new THREE.Vector3()) {
    const c = Math.cos(S.yaw + Math.PI / 2),
      s = Math.sin(S.yaw + Math.PI / 2),
      h = S.hangar;
    return out.set(S.px + (c * h.x - s * h.y) * S.scale, S.py + (s * h.x + c * h.y) * S.scale, S.pz + h.z * S.scale);
  }

  // Host, at launch: how long the craft of this flight takes from its ship to its landing animation, added to its hold.
  // A ship still loading counts (the first wave leaves before a big model is in): its middle stands in for its hangar.
  descentFor(F) {
    const S = this.on() ? this.shipOf(F.side) : null;
    if (!S || S.failed || !F.o) return 0;
    this.pose(S, this.sh.world.time);
    const w = this.sh.world,
      known = this.starts.get(F.side),
      at = known
        ? _b.set(
            F.o.x + Math.cos(F.face) * known.x - Math.sin(F.face) * known.y,
            F.o.y + Math.sin(F.face) * known.x + Math.cos(F.face) * known.y,
            known.z
          )
        : _b.set(F.o.x - Math.cos(F.face) * SKY.guess.back, F.o.y - Math.sin(F.face) * SKY.guess.back, SKY.guess.up);
    at.z += w.terrain ? heightAt(w.terrain, F.o.x, F.o.y) : 0;
    const from = S.ready ? this.hangarAt(S, _a) : _a.set(S.px, S.py, S.pz);
    return Math.round(descentTime(from, at) * 100) / 100;
  }

  // Runs fn with a flying craft back at its resting place (for measurements made against the ground).
  atRest(c, fn) {
    const F = c.sky,
      h = c.holder;
    if (!F || !F.base || F.done) return fn();
    const p = h.position.clone(),
      r = h.rotation.z,
      k = h.scale.x;
    h.position.copy(F.base);
    h.rotation.z = c.heading + Math.PI / 2;
    h.scale.setScalar(F.scale);
    try {
      return fn();
    } finally {
      h.position.copy(p);
      h.rotation.z = r;
      h.scale.setScalar(k);
    }
  }

  // Per frame, before the camera: moves every craft that waits in or flies down from a ship. c is a transport (host)
  // or a shuttle visual (client); both carry holder, inst, anim, heading, side, stage and the hold left.
  drive(real) {
    const sh = this.sh,
      g = sh.game,
      dt = g.paused ? 0 : real * (g.speed || 1);
    this.driven = true;
    if (!this.on()) {
      for (const c of this.flying) this.land(c);
      this.homeStep(dt);
      return;
    }
    if (sh.netClient) {
      for (const V of sh.waves.visuals.values()) if (V.ready && V.descent > 0 && this.fly(V, V.descent, dt) === false) V.descent = 0;
    } else
      for (const F of sh.waves.flights.values())
        if (F.t && F.t.inst && F.descent > 0) {
          if (this.fly(F.t, F.descent, dt) === false) F.descent = 0;
          if (F.t.sky) this.track.add(F.t);
        }
    for (const t of this.track)
      if (t.craft?.gone || t.craft?.dead) {
        this.track.delete(t);
        if (this.flying.has(t)) {
          // lost while still up there (the battle ended): it goes with its unit, which land.js took out of the scene
          this.land(t, false);
          t.holder.removeFromParent();
        } else if (t.craft.gone && t.stage === 'leave' && !(t.craft.health <= 0) && (!t.anim || t.anim.done)) this.goHome(t);
      }
    this.homeStep(dt);
  }

  // Per frame, once the camera that draws it is placed, whichever placed it (the Battlefront camera, the overlord's,
  // a cinematic's): a frame that skipped Shooter.frame still moves the crafts, and the ships are drawn about this eye.
  after(real, cam) {
    if (!this.driven) this.drive(real);
    this.driven = false;
    this.view(cam);
  }

  // A craft in flight is drawn from a group of its own instead of as a unit: the unit batches (LandInstances) cull
  // a unit by its landing pad, far below it while it flies, and skip a holder that is not a direct child of the
  // scene. Meshes they had taken into their batches are given back, and skins they left to sync are synced.
  lift(c) {
    const h = c.holder,
      w = this.sh.world;
    if (!this.air) {
      this.air = new THREE.Group();
      this.air.name = 'skyfleet-air';
    }
    if (this.air.parent !== w.scene) w.scene.add(this.air);
    if (h.parent === this.air) return;
    this.air.add(h);
    h.matrixWorldAutoUpdate = true;
    h.traverse(o => {
      if (o._taken) {
        o.layers.set(0);
        o._taken = false;
      }
    });
    if (c.inst.dirty) {
      c.inst.dirty = false;
      h.updateMatrixWorld(true);
      c.inst.syncSkins();
    }
  }

  begin(c, S, clip) {
    const h = c.holder,
      base = h.position.clone(),
      scale = h.scale.x;
    h.rotation.z = c.heading + Math.PI / 2;
    const L = landStart(h, c.inst, clip);
    if (c.anim) c.anim.pose();
    h.updateMatrixWorld(true);
    const co = Math.cos(c.heading),
      si = Math.sin(c.heading),
      ground = this.sh.world.terrain ? heightAt(this.sh.world.terrain, base.x, base.y) : 0;
    // remembered in the craft's own frame, for the next descent time of this side
    this.starts.set(c.side, { x: co * L.at.x + si * L.at.y, y: -si * L.at.x + co * L.at.y, z: base.z - ground + L.at.z });
    return { ship: S, base, scale, off: L.at, vel: L.vel, path: null, tau: 0, done: false };
  }

  // Returns false when the flight is given up and its descent taken back out of the hold.
  fly(c, D, dt) {
    if (c.sky === undefined) {
      if (c.stage !== 'land' || !(c.hold > 0)) {
        c.sky = false;
        return;
      }
      const S = this.ship(c.side),
        clip = c.landClip || c.anim?.anim,
        rec = this.shipOf(c.side);
      // its ship is still loading, or (a client) not heard of yet while the craft still waits in it: try again
      if (clip && !S && ((rec && !rec.failed) || (this.sh.netClient && !rec && c.hold > D))) return;
      c.sky = clip && S ? this.begin(c, S, clip) : false;
      if (!c.sky) {
        // nothing to fly after all. Without a LAND clip or with a ship that never loads (the same data decides on
        // the host and on its clients) the descent is given back, so troops land when they did before; a client
        // that only lacks the host's ship keeps the host's timing.
        if (!clip || (rec && rec.failed) || !this.sh.netClient) {
          c.hold = Math.max(0, c.hold - D);
          return false;
        }
        return;
      }
    }
    const F = c.sky;
    if (!F || F.done) return;
    if (c.stage !== 'land' || !(c.hold > 0)) return this.land(c);
    this.flying.add(c);
    this.lift(c);
    if (c.craft && !F.guard) {
      // host: nothing can shoot a craft that is still up in its ship or on its way down
      F.guard = [c.craft.untargetable, c.craft.invulnUntil];
      c.craft.untargetable = true;
      c.craft.invulnUntil = Infinity;
    }
    const h = c.holder,
      S = F.ship,
      w = this.sh.world;
    this.pose(S, w.time);
    const sim = D - c.hold;
    if (sim < 0) {
      // still in the ship: hidden, the craft's middle at the hangar (a rider's bay waits there)
      c.inst.root.visible = false;
      h.userData.casts = false;
      F.path = null;
      F.tau = 0;
      F.s = -1;
      h.rotation.z = c.heading + Math.PI / 2;
      h.scale.setScalar(F.scale);
      h.position.copy(this.hangarAt(S, _a)).sub(F.off);
      (F.tp ||= new THREE.Vector3()).copy(h.position);
      return;
    }
    if (!F.path) {
      F.path = descentPath(this.hangarAt(S, new THREE.Vector3()), F.base.clone().add(F.off), F.vel, D);
      F.tau = sim;
    }
    // the hold runs down at the simulation's steps; the flight follows it at the frame rate, never more than a step off
    F.tau = Math.max(sim - 1 / 30, Math.min(sim + 1 / 30, F.tau + dt));
    const s = Math.min(1, F.tau / D),
      p = F.path.at(s, _a),
      v = F.path.vel(s, _b),
      travel = Math.hypot(v.x, v.y) > 1 ? Math.atan2(v.y, v.x) : c.heading,
      yaw = lerpAngle(travel, c.heading, smooth(Math.max(0, Math.min(1, (s - 0.5) / 0.5)))),
      d = yaw - c.heading,
      co = Math.cos(d),
      si = Math.sin(d),
      o = F.off;
    c.inst.root.visible = true;
    h.userData.casts = false;
    h.rotation.z = yaw + Math.PI / 2;
    h.scale.setScalar(F.scale);
    h.position.set(p.x - (co * o.x - si * o.y), p.y - (si * o.x + co * o.y), p.z - o.z);
    (F.tp ||= new THREE.Vector3()).copy(h.position);
    F.s = s;
  }

  // Per simulation tick: a craft whose hold ran out lands from its resting place even when no frame was drawn
  // in between (a cinematic), since its LAND animation and unloading work from there.
  settle() {
    for (const c of this.flying) if (c.stage !== 'land' || !(c.hold > 0)) this.land(c);
  }

  // The descent is over (or was given up): the craft rests where its LAND animation expects it, a unit again.
  land(c, back = true) {
    const F = c.sky;
    this.flying.delete(c);
    if (!F || F.done) return;
    F.done = true;
    if (F.guard) [c.craft.untargetable, c.craft.invulnUntil] = F.guard;
    const h = c.holder;
    if (back && h.parent === this.air) this.sh.world.scene.add(h);
    h.position.copy(F.base);
    h.rotation.z = c.heading + Math.PI / 2;
    h.scale.setScalar(F.scale);
    h.userData.casts = true;
    c.inst.root.visible = true;
  }

  // After TAKEOFF: the craft (already out of the battle) climbs back into its ship and is removed there.
  goHome(c) {
    const S = this.ship(c.side),
      h = c.holder;
    // only a craft that came down from its ship goes back up into it (host and client alike)
    if (!S || !h || !c.inst || !c.sky) return false;
    const w = this.sh.world;
    this.pose(S, w.time);
    h.updateMatrixWorld(true);
    const at = centroid(c.inst, new THREE.Vector3()),
      off = at.clone().sub(h.position);
    let vel = new THREE.Vector3();
    const clip = c.off || c.anim?.anim;
    if (clip && clip.duration > 0.1) {
      const A = new AnimState(c.inst, clip, {}),
        k = Math.min(0.2, clip.duration * 0.05);
      A.seek(1 - k / clip.duration);
      h.updateMatrixWorld(true);
      const before = centroid(c.inst, new THREE.Vector3());
      A.seek(1);
      h.updateMatrixWorld(true);
      vel = centroid(c.inst, new THREE.Vector3())
        .sub(before)
        .multiplyScalar(1 / k);
    }
    const to = this.hangarAt(S, new THREE.Vector3()),
      dur = descentTime(at, to);
    this.lift(c);
    h.visible = true;
    h.userData.casts = false;
    c.inst.root.visible = true;
    this.homing.push({ c, S, path: climbPath(at, vel, to, dur), off, yaw0: h.rotation.z - Math.PI / 2, scale: h.scale.x, t: 0 });
    return true;
  }

  homeStep(dt) {
    const L = this.homing;
    let n = 0;
    for (const H of L) {
      const h = H.c.holder;
      H.t += dt;
      const s = H.t / H.path.dur;
      if (s >= 1 || !this.on()) {
        h.removeFromParent();
        continue;
      }
      const p = H.path.at(s, _a),
        v = H.path.vel(s, _b),
        travel = Math.hypot(v.x, v.y) > 1 ? Math.atan2(v.y, v.x) : H.yaw0,
        yaw = lerpAngle(H.yaw0, travel, smooth(Math.min(1, s / 0.4))),
        d = yaw - H.yaw0,
        co = Math.cos(d),
        si = Math.sin(d),
        o = H.off;
      h.visible = true;
      h.rotation.z = yaw + Math.PI / 2;
      h.scale.setScalar(H.scale);
      h.position.set(p.x - (co * o.x - si * o.y), p.y - (si * o.x + co * o.y), p.z - o.z);
      (H.tp ||= new THREE.Vector3()).copy(h.position);
      H.s = s;
      L[n++] = H;
    }
    L.length = n;
  }

  // How much nearer than its true place a ship is drawn: near enough for the fog to leave only a haze (the clear
  // part going from SKY.haze[0] to [1] with the true distance), inside the far plane, never behind the near one.
  // From inside or right next to the ship (a rider waiting in its hangar) it is drawn where it is, and the change
  // between the two is spread over one more ship radius so its haze does not jump.
  nearer(D, R, cam) {
    if (D <= R * 1.05) return 1;
    const f = lighting.fogRange.value,
      q = R / D;
    let d = D;
    if (f.y > 0) {
      const k = Math.max(0, Math.min(1, (D - SKY.hazeAt[0]) / (SKY.hazeAt[1] - SKY.hazeAt[0]))),
        clear = SKY.haze[0] + (SKY.haze[1] - SKY.haze[0]) * k;
      d = Math.min(d, f.y - clear * (f.y - f.x), (f.y * 0.98) / (1 + q));
    }
    d = Math.min(d, (cam.far * 0.8) / (1 + q));
    d = Math.max(d, (cam.near * 4 + 20) / Math.max(0.1, 1 - q));
    const k = Math.max(1e-3, Math.min(1, d / D)),
      out = Math.min(1, (D / R - 1.05) / 1);
    return 1 + (k - 1) * out;
  }

  // Per frame, after the camera is placed: ships and the crafts flying to or from them, drawn about the eye.
  view(cam) {
    const on = this.on(),
      w = this.sh.world,
      C = cam.position,
      R = this.sh.waves.room,
      rider = R ? (R.F ? R.F.t : R.V) : null;
    for (const S of this.ships) {
      if (!S.ready) continue;
      S.holder.visible = on;
      if (!on) {
        this.stopFx(S);
        continue;
      }
      this.pose(S, w.time);
      const D = Math.hypot(S.px - C.x, S.py - C.y, S.pz - C.z),
        k = (S.k = this.nearer(D, S.radius * S.scale, cam));
      S.holder.position.set(C.x + (S.px - C.x) * k, C.y + (S.py - C.y) * k, C.z + (S.pz - C.z) * k);
      S.holder.rotation.z = S.yaw + Math.PI / 2;
      S.holder.scale.setScalar(S.scale * k);
      if (S.inst.billboards.length) updateBillboards(S.inst, cam);
      this.engines(S);
    }
    if (!on) return;
    for (const c of this.flying) {
      const F = c.sky;
      if (!F || F.done || !F.tp || c === rider || !(F.s >= 0)) continue;
      this.about(c.holder, C, F.tp, F.scale, F.ship.k + (1 - F.ship.k) * smooth(F.s));
    }
    for (const H of this.homing) if (H.tp) this.about(H.c.holder, C, H.tp, H.scale, 1 + (H.S.k - 1) * smooth(H.s));
  }

  // A holder at its true place tp, drawn k times as near to the eye C and k times its size.
  about(h, C, tp, scale, k) {
    h.position.set(C.x + (tp.x - C.x) * k, C.y + (tp.y - C.y) * k, C.z + (tp.z - C.z) * k);
    h.scale.setScalar(scale * k);
  }

  // Engine particles on the ship's engine bones; a system keeps the size it was made with, so one made at another
  // drawing scale is replaced.
  engines(S) {
    const fx = this.sh.game.fx;
    if (!fx || !S.proxies?.length) return;
    const k = S.holder.scale.x,
      E = S.fx;
    let n = 0;
    for (const e of E)
      if (e.sys && !e.sys.dead && Math.abs(k / e.k - 1) < 0.3) E[n++] = e;
      else e.sys?.release();
    E.length = n;
    for (const p of S.proxies) {
      let has = false;
      for (const e of E) if (e.p === p) has = true;
      if (has || fx.state(p.name) !== 'ready' || fx.systems.length >= 300) continue;
      const at = new THREE.Vector3(),
        bone = p.bone;
      bone.updateWorldMatrix(true, false);
      const sys = fx.spawn(
        p.name,
        f => {
          bone.getWorldPosition(at);
          f.x = at.x;
          f.y = at.y;
          f.z = at.z;
          f.rot = 0;
          f.scale = 1;
          f.vx = f.vy = 0;
          return S.holder.visible !== false;
        },
        { scale: k, basis: basisOf(bone.matrixWorld.elements) }
      );
      if (sys) S.fx.push({ p, sys, k });
    }
  }

  stopFx(S) {
    for (const e of S.fx) e.sys?.release();
    S.fx.length = 0;
  }

  dispose() {
    this.gone = true;
    const w = this.sh.world;
    for (const S of this.ships) {
      this.stopFx(S);
      if (S.holder) w.scene.remove(S.holder);
    }
    for (const H of this.homing) H.c.holder.removeFromParent();
    // the shuttle waves are disposed first and took their crafts out already: none goes back to the scene
    for (const c of this.flying) this.land(c, false);
    this.air?.removeFromParent();
    this.ships.length = 0;
    this.homing.length = 0;
  }
}
