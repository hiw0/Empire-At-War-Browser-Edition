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
