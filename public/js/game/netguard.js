// Host-side check on what a Battlefront client says it fired. The host takes a client's shots as sent, so its own
// play feels instant, but only as fast as its gun could really fire: a modified or lagging client loses the extra
// shots instead of outgunning everyone. (Where a client's unit may move is upstream's REMOTE_MOVE in
// Shooter.remoteState.)

export const GUARD = {
  // Shots over the weapon's own rate, and shots a gun may have in hand beyond one burst for packets arriving together.
  rate: 1.3,
  bunch: 2
};

// The clock the check runs on: the host's game time, but never slower than real time. The client moves and fires
// on its own clock, so a host that is paused or running its sim below real time (a slow frame is capped) must not
// count the client's real seconds as fewer. sim and wall are in seconds; the result only ever goes forward.
export function guardClock(R, sim, wall) {
  const C = R.clk;
  if (!C) return (R.clk = { sim, wall, t: sim }).t;
  C.t += Math.max(0, sim - C.sim, wall - C.wall);
  C.sim = sim;
  C.wall = wall;
  return C.t;
}

// One token per shot, refilled at the weapon's own rate (pulses per recharge, with the unit's fire-rate mods in
// delay). Each gun has its own, so twin hardpoints firing in the same frame both count.
export function fireAllowed(R, W, delay, now) {
  const B = (R.ammo ||= new Map()),
    n = Math.max(1, W.pulses || 1),
    rate = (n / Math.max(0.05, (W.recharge || 1) * delay)) * GUARD.rate,
    cap = n + GUARD.bunch;
  let b = B.get(W);
  if (!b) B.set(W, (b = { n: cap, at: now }));
  b.n = Math.min(cap, b.n + Math.max(0, now - b.at) * rate);
  b.at = now;
  if (b.n < 1) return false;
  b.n--;
  return true;
}
