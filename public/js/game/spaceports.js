import * as THREE from 'three';

// Small extras on top of the space Battlefront (spaceshooter.js, spacefleet.js), carried over from our own space
// mode before it was retired. Each is called from one guarded line in those files.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sizeOf = u => clamp(u.visualRadius || (u.hitRadius > 0 ? u.hitRadius * 1.6 : 20), 6, 2400);

// A shot at a ship's destroyable hardpoint comes off the part's health only (sim.js applyDamage), so the hull and
// shield the player's hit marker measures do not move. The part it is routed to, while it can still be hurt.
export const routedPart = (t, o) => {
  const hp = o && o.hp,
    part = hp && hp.unit === t ? hp.route : null;
  return part && part.destroyable && part.alive ? part : null;
};

// What that part lost to the shot: its health before, less what is left (nothing once it is destroyed).
export const partLoss = (part, before) => (part ? before - (part.alive ? Math.max(0, part.health) : 0) : 0);

// The lead of the player's squadron went down with wingmen still flying: the player flies the next one, with the
// throttle, power split, wing orders and target kept, instead of the death screen. Not for a page in a multiplayer
// game (the host owns the squadron), nor when the craft was lost for leaving the battle area. Returns true when the
// player flies on.
export function handOff(s, u, color) {
  const q = s.sq,
    next = q && !q.dead ? q.fighters[0] : null;
  if (!next || next.dead || next === u || u !== s.me || s.net || s.oobKill) return false;
  const keep = {
      throttle: s.throttle,
      pow: s.pow && s.pow.slice(),
      wingMode: s.wingMode,
      fireAtWill: s.fireAtWill,
      focus: s.focus,
      target: s.target,
      dist: s.cam.dist
    },
    crash = s.crashed,
    by = crash ? null : s.hurtBy;
  s.lift = null;
  s.release();
  s.take(q);
  if (s.me !== next) return false;
  s.throttle = keep.throttle;
  s.wingMode = keep.wingMode;
  s.fireAtWill = keep.fireAtWill;
  s.focus = keep.focus;
  if (keep.target && !keep.target.dead) s.target = keep.target;
  s.cam.dist = keep.dist;
  // the chase camera swings over to the new lead instead of snapping
  s.cam.ready = true;
  if (keep.pow && keep.pow.length === s.pow.length) {
    s.pow = keep.pow;
    s.applyPower();
  }
  s.say('Your wingman takes the lead');
  s.feedAdd(`Your lead fighter was ${crash ? 'lost in a collision' : `shot down${by ? ' by ' + by.name : ''}`}`, color);
  return true;
}

const KILLCAM = { beat: 0.6, size: 6, near: 40, far: 900, spin: 0.35, rise: 0.35, chase: 3 };
const _p = new THREE.Vector3(),
  _c = new THREE.Vector3();

// After the player is shot down the camera holds on the blast for a moment, then turns to the craft that fired the
// last hit and circles it while it lives. False when there is no live killer (a collision, the battle edge, or it
// died too), and the shooter's own camera circles the wreck. The crash and battle-edge flags are only set during
// the killing call, so the cause is read from the death line died() wrote then: hurtBy may name an older hit.
export function killCam(s, dt) {
  const k = s.hurtBy,
    t = (performance.now() - s.deathAt) / 1000;
  if (!k || s.killer !== `by ${k.name}` || k.dead || k.hyper || t < KILLCAM.beat) return false;
  const cam = s.r.camera,
    d = clamp(sizeOf(k) * KILLCAM.size, KILLCAM.near, KILLCAM.far),
    a = t * KILLCAM.spin;
  _p.set(k.x, k.y, k.z || 0);
  _c.set(Math.cos(a) * d + k.x, Math.sin(a) * d + k.y, (k.z || 0) + d * KILLCAM.rise);
  cam.position.lerp(_c, 1 - Math.exp(-dt * KILLCAM.chase));
  cam.up.set(0, 0, 1);
  cam.lookAt(_p);
  return true;
}

// Battles fought with the fleets that came, as galactic conquest is: Instant Battle and the space half of a
// Combined battle. No refills, hangar waves, warships from nothing or ticket victory, so the survivors a Combined
// battle hands to its ground half (combined.js) are the real ones.
export const fixedFleets = setup => !!(setup && (setup.campaign || setup.instant || setup.combined));
