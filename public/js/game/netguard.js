// Host-side checks on what a Battlefront client says it did. The host takes a client's position and shots as sent,
// so its own play feels instant, but only as far as its unit could really go and fire: a modified or lagging
// client loses the extra distance or shots instead of outrunning or outgunning everyone.

export const GUARD = {
  // Top speed over the unit's own: sprinting is 1.7x on foot and the flier boost 1.6x.
  foot: 2.2,
  car: 1.8,
  // Seconds of top speed a client may make up at once (a dodge, a lunge, packets that arrive bunched), plus
  // world units the two sides may disagree by (where an exit or a ramp puts him).
  burst: 1.2,
  slack: 30,
  // No report for this long (sat in a seat or a shuttle, just deployed): the host's own place is the new start.
  // The allowance carries over, so reporting less often earns no fresh burst.
  gap: 0.5,
  // Shots over the weapon's own rate, and shots a gun may have in hand beyond one burst for packets arriving together.
  rate: 1.3,
  bunch: 2
};

// The clock both checks run on: the host's game time, but never slower than real time. The client moves and fires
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

// Where the host lets a peer's unit be: the reported spot, or as far towards it as its speed allows since the last
// report. The allowance builds up while he stands still, up to one burst, so jitter and a dodge pass untouched.
// boost: speed buffs the host's copy has (never below 1: a slow the client has not heard of yet is no cheat).
// Height is not checked (a jump rises faster than he runs); a cut-short move takes the same share of the climb.
export function moveAllowed(R, u, x, y, now, boost = 1, z = u.z) {
  const top = Math.max(10, u.speed || 0) * (u.foot ? GUARD.foot : GUARD.car) * Math.max(1, boost || 1),
    cap = top * GUARD.burst + GUARD.slack;
  let G = R.go;
  if (!G) G = R.go = { x: u.x, y: u.y, z: u.z, at: now, left: cap };
  else if (now - G.at > GUARD.gap) Object.assign(G, { x: u.x, y: u.y, z: u.z });
  G.left = Math.min(cap, G.left + top * Math.max(0, now - G.at));
  G.at = now;
  const dx = x - G.x,
    dy = y - G.y,
    d = Math.hypot(dx, dy);
  if (d > G.left) {
    const k = G.left / d;
    x = G.x + dx * k;
    y = G.y + dy * k;
    if (Number.isFinite(G.z) && Number.isFinite(z)) z = G.z + (z - G.z) * k;
    G.left = 0;
  } else G.left -= d;
  G.x = x;
  G.y = y;
  G.z = z;
  return { x, y, z };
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
