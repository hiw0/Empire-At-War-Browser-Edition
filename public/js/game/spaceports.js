// Small extras on top of the space Battlefront (spaceshooter.js, spacefleet.js), carried over from our own space
// mode before it was retired. Each is called from one guarded line in those files.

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
