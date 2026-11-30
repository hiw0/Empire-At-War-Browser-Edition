import * as THREE from 'three';
import { heightAt } from './terrain.js';

// Battlefront camera, aim and footwork, called from small hooks in shooter.js:
// - the third-person camera stops short of rock and buildings (the shooter's rock grid), not only the ground, and
//   sits over either shoulder;
// - the aim ray stops at rock, and the reticle shows when the gun's own line to the aim point is cut by cover the
//   camera looks past (the shot would hit that cover);
// - a rocket lock holds its target through small aim wobble and a moment behind cover;
// - a thermal detonator lands as far towards the aim point as it can reach instead of failing "out of reach";
// - on foot the player speeds up and slows down over a moment, falls off ledges, and gets coyote time and a buffered
//   jump.
export const CAM = {
  step: 2, // units between rock samples along the camera boom
  pad: 3, // kept between the camera and the rock it stopped at
  out: 3, // per second: how fast the boom grows back once clear
  shoulder: 10, // per second: how fast the camera slides to the other shoulder
  floor: 2 // the camera is kept this far over the ground (as frameCore clamps it)
};
// A cut nearer than beyond to the aim point is the aim point's own surface (aiming at the cover) and not a block.
export const AIM_BLOCK = { beyond: 8, ground: 8 };
// The current lock holds while inside keep x the lock cone and through grace seconds with no line of sight.
export const LOCK_HOLD = { keep: 1.8, grace: 0.3 };
// accel, decel and air are in body speeds per second. A grounded body falls once the ground drops more than slope
// per unit it moved since its last step, plus eps (a ledge, a pad's edge; the steepest walkable ground is 1), unless
// further than maxDrop (a teleport): judged per unit moved, so the same hill plays the same at any tick rate. A body
// moved further than warp since its last step, or not stepped for gap seconds (a respawn, a seat, a shuttle), starts
// afresh.
export const MOVE = { accel: 12, decel: 16, air: 3, slope: 3, eps: 0.25, maxDrop: 400, warp: 30, gap: 0.1, coyote: 0.12, buffer: 0.15 };
// A detonator spot must be reachable from slack units lower and back units further too: a client's throw is fired
// again on the host from its late copy of the body (REMOTE.delay plus the network behind). A throw is never shortened
// to under min (that would land at the thrower's feet): it stays "out of reach" instead.
export const NADE = { slack: 3, back: 8, min: 15 };
const PIP = { below: 30, r: 6, ready: 0.35 };

const _n = new THREE.Vector3();

// Pulls the camera (already at its wanted spot) in along its boom from the pivot (px, py, pz, inside the player) to
// just short of the first rock or building, and eases it back out once clear. A pivot that starts inside rock (a gun
// post is itself rasterised into the grid) only counts rock after the boom has left it.
// A ridge of ground between the pivot and the camera stops it too; the boom is judged towards where the ground clamp
// puts the camera, so a camera low behind the player (looking up) only slides along the ground as before.
export function camClear(sh, cam, px, py, pz, real) {
  const c = cam.position,
    T = sh.world.terrain,
    R = sh.rocks,
    dx = c.x - px,
    dy = c.y - py,
    dz = Math.max(c.z, heightAt(T, c.x, c.y) + CAM.floor) - pz,
    L = Math.hypot(dx, dy, dz),
    hit = (x, y, z) => (R && sh.solidAt(x, y, z)) || z < heightAt(T, x, y) - 0.5;
  let k = 1;
  if (L > 1) {
    const n = Math.ceil(L / CAM.step);
    let free = !hit(px, py, pz);
    for (let i = 1; i <= n; i++) {
      const f = i / n;
      if (!hit(px + dx * f, py + dy * f, pz + dz * f)) free = true;
      else if (free) {
        k = Math.max(0, (i - 1) / n - CAM.pad / L);
        break;
      }
    }
  }
  // In at once, so rock never fills the view; out gently, so a pillar sliding past does not pump the camera.
  const was = sh.camK ?? 1;
  sh.camK = k <= was ? k : was + (k - was) * Math.min(1, real * CAM.out);
  c.set(px + dx * sh.camK, py + dy * sh.camK, pz + dz * sh.camK);
  return sh.camK;
}

// Which shoulder the third-person camera sits over: 1 right, -1 left, sliding between them. The choice is kept in the
// Battlefront settings, so it lasts between battles.
export function shoulderNow(sh, real) {
  const want = (sh.shoulder ||= sh.cfg?.shoulder === -1 ? -1 : 1),
    was = sh.shoulderAt ?? want;
  sh.shoulderAt = was + (want - was) * Math.min(1, real * CAM.shoulder);
  return sh.shoulderAt;
}

export function swapShoulder(sh) {
  sh.shoulder = -(sh.shoulder || (sh.cfg?.shoulder === -1 ? -1 : 1));
  if (sh.cfg) {
    sh.cfg.shoulder = sh.shoulder;
    sh.saveCfg?.();
  }
}

const _g = new THREE.Vector3();
// Where world.fire starts this body's next shot: its weapon's next muzzle bone (which drops with a crouch), else aimZ
// over its feet, so the blocked reticle judges the line the bolt really takes.
export function gunFrom(sh, b) {
  const W = b.weapon,
    Ms = W && W.muzzles,
    M = Ms && Ms.length ? (W.fixed >= 0 ? Ms[W.fixed] || null : Ms[((W.turn ?? -1) + 1) % Ms.length]) : null;
  return M ? sh.world.boneAt(b, M.bone, _g) : _g.set(b.x, b.y, b.z + (b.aimZ || 0));
}

// Where the aim ray (from the camera at o along d) first meets rock before best, or -1. Rock on the camera's side of
// the player's own body (or vehicle, or gun post) is behind the gun; rock at the unit the ray hit is that unit's own
// cover rule, as for bolts (rockCut): a structure is rasterised into the rock grid itself.
export function rayRock(sh, o, d, best, hit, from) {
  const R = sh.rocks;
  if (!R) return -1;
  const C = R.cell * 0.5,
    fr = from ? (from.hitRadius || 0) + 6 : 0,
    t0 = from ? (from.x - o.x) * d.x + (from.y - o.y) * d.y + (from.z + (from.aimZ || 0) - o.z) * d.z : 0,
    tr = hit ? (hit.hitRadius || 0) * 1.2 + 6 : 0;
  for (let t = Math.max(C, t0); t < best; t += C) {
    const x = o.x + d.x * t,
      y = o.y + d.y * t;
    if (!sh.solidAt(x, y, o.z + d.z * t)) continue;
    if (from && Math.abs(x - from.x) < fr && Math.abs(y - from.y) < fr && Math.hypot(x - from.x, y - from.y) < fr) continue;
    if (hit && Math.hypot(x - hit.x, y - hit.y) < tr && sh.pastCover(hit, x, y, d.x, d.y)) continue;
    return t;
  }
  return -1;
}

// On foot, where the gun's own line (from x0, y0, z0) to the aim point meets rock or ground short of it, or null:
// what the camera looks over (a wall at chest height, a ridge) still stops the shot, so the reticle says so.
export function gunBlock(sh, x0, y0, z0, hit) {
  const s = sh.aim,
    B = (sh.aimBlockAt ||= { x: 0, y: 0, z: 0 }),
    dx = s.x - x0,
    dy = s.y - y0,
    dz = s.z - z0,
    L = Math.hypot(dx, dy, dz);
  sh.aimBlock = null;
  if (!(L > AIM_BLOCK.beyond)) return null;
  let k = sh.rockCut({ from: sh.body, target: s }, x0, y0, z0, s.x, s.y, s.z, hit);
  if (k < 0) {
    const T = sh.world.terrain,
      n = Math.ceil(L / AIM_BLOCK.ground);
    for (let i = 1; i < n; i++) {
      const f = i / n;
      if (z0 + dz * f < heightAt(T, x0 + dx * f, y0 + dy * f) - 0.5) {
        k = f;
        break;
      }
    }
  }
  if (k < 0 || (1 - k) * L < AIM_BLOCK.beyond) return null;
  B.x = x0 + dx * k;
  B.y = y0 + dy * k;
  B.z = z0 + dz * k;
  return (sh.aimBlock = B);
}

// Rocket lock: the target to lock this frame, from best (the one nearest the cone's centre) and cur (the current
// lock; keep when it is still inside the wider hold cone). The current target holds while inside that cone, so
// another crossing nearer the centre does not steal a half-built lock; a target that slips behind cover stays locked,
// its lock paused (sh.lockPaused), for the grace time. The line is checked each frame, not through the bots' cached
// sight, so the grace is the only delay.
export function lockHold(sh, b, best, cur, keep) {
  const now = sh.world.time;
  sh.lockPaused = false;
  if (cur && keep) best = cur;
  if (best && sh.lineClear(b, best)) {
    sh.lockLostAt = null;
    return best;
  }
  if (best && best === cur) {
    sh.lockLostAt ??= now;
    if (now - sh.lockLostAt < LOCK_HOLD.grace) {
      sh.lockPaused = true;
      return cur;
    }
  }
  sh.lockLostAt = null;
  return null;
}

// How far along (ux, uy) towards an aim point d away a detonator thrown by b lands: the aim point itself when in
// reach, else the farthest spot the lob still reaches (uphill shortens it), found the way artyTarget searches, so a
// throw lands short instead of failing. It is judged as world.fire judges it: from b.z + aimZ (no muzzle bone), with
// the host's margins (NADE). When not even min is reachable (a cliff face) the aim point is kept and the throw fails.
export function nadeReach(sh, b, W, ux, uy, d) {
  const T = sh.world.terrain,
    z0 = b.z + (b.aimZ || 0) - NADE.slack,
    ok = D => !!sh.lobPlan(W, D + NADE.back, heightAt(T, b.x + ux * D, b.y + uy * D) - z0);
  const D = Math.min(d, W.range);
  if (ok(D) || D <= NADE.min || !ok(NADE.min)) return D;
  let a0 = NADE.min,
    a1 = D;
  for (let i = 0; i < 14; i++) {
    const m = (a0 + a1) / 2;
    if (ok(m)) a0 = m;
    else a1 = m;
  }
  return a0;
}

// The host's fallback for a client's detonator its late copy of the thrower cannot reach: the spot t (not a unit) is
// pulled in to what this copy reaches, as the client's own throw was. False when even that is out of reach.
export function nadeShort(sh, b, W, t) {
  const dx = t.x - b.x,
    dy = t.y - b.y,
    d = Math.hypot(dx, dy);
  if (!(d > 1)) return false;
  const k = nadeReach(sh, b, W, dx / d, dy / d, d) / d;
  if (!(k < 1)) return false;
  t.x = b.x + dx * k;
  t.y = b.y + dy * k;
  t.z = heightAt(sh.world.terrain, t.x, t.y);
  return true;
}

// On foot the velocity (P.vx, P.vy) eases towards what the keys ask this step (dx, dy) instead of jumping to it:
// quick to speed up, quicker to stop, slow to turn in the air so a jump carries its run-up. A body moved from where
// its last step left it (respawn, a shuttle), or not stepped for a while (it sat in a vehicle or a gun post, which
// pilotStep skips), starts still and on the ground.
export function footRamp(sh, u, P, dx, dy, dt) {
  const A = P.at;
  if (!A || A.u !== u || Math.hypot(u.x - A.x, u.y - A.y) > MOVE.warp || sh.world.time - A.t > dt + MOVE.gap) {
    P.vx = P.vy = P.h = P.vz = 0;
    P.warped = true;
  }
  if (!(dt > 0)) return;
  const tx = dx / dt,
    ty = dy / dt,
    vx = P.vx || 0,
    vy = P.vy || 0,
    ex = tx - vx,
    ey = ty - vy,
    e = Math.hypot(ex, ey),
    a = u.speed * (P.h > 0 ? MOVE.air : tx * tx + ty * ty < vx * vx + vy * vy ? MOVE.decel : MOVE.accel) * dt;
  if (e <= a) {
    P.vx = tx;
    P.vy = ty;
  } else {
    P.vx = vx + (ex / e) * a;
    P.vy = vy + (ey / e) * a;
  }
}

// The body's height after this step: grounded it follows the ground down slopes, but where the ground drops away (a
// ledge, a pad's edge) it falls; jump presses are kept for the buffer time and still jump within the coyote time of
// walking off an edge. P.h stays the height above the ground (0 on it). The ground's drop is judged against how far
// the body moved since its last step, whatever moved it (a walk, a dodge, a melee lunge, a shove).
export function footFall(sh, u, P, dt, jump, gravity) {
  const now = sh.world.time,
    g = heightAt(sh.world.terrain, u.x, u.y),
    A = (P.at ||= { u: null, x: 0, y: 0, t: -Infinity }),
    moved = A.u === u ? Math.hypot(u.x - A.x, u.y - A.y) : 0;
  if (P.jump) P.jumpAt = now;
  P.jump = false;
  let z = P.warped || !Number.isFinite(u.z) ? g : u.z,
    air = !P.warped && (P.h > 0 || P.vz > 0);
  P.warped = false;
  if (!air) {
    const drop = z - g;
    if (drop > MOVE.eps + moved * MOVE.slope && drop < MOVE.maxDrop) {
      air = true;
      P.vz = Math.min(P.vz || 0, 0);
    } else {
      z = g;
      P.groundAt = now;
    }
  }
  if (now - (P.jumpAt ?? -Infinity) <= MOVE.buffer && (!air || (!(P.vz > 0) && now - (P.groundAt ?? -Infinity) <= MOVE.coyote))) {
    air = true;
    P.vz = jump;
    P.jumpAt = P.groundAt = -Infinity;
  }
  if (air) {
    P.vz -= gravity * dt;
    z += P.vz * dt;
    if (z <= g) {
      sh.dip = Math.max(sh.dip || 0, Math.min((sh.eye || 0) * 0.3, -P.vz * 0.03));
      P.vz = 0;
      z = g;
      P.groundAt = now;
    }
  }
  P.h = Math.max(0, z - g);
  A.u = u;
  A.x = u.x;
  A.y = u.y;
  A.t = now;
  return z;
}

// The dodge's cooldown left, 0 (ready) to 1 (just used).
export function dodgeLeft(sh, cool) {
  return Math.max(0, Math.min(1, (sh.dodgeAt + cool - sh.world.time) / cool));
}

// Aim aids on the tag canvas: the blocked mark where the gun's line meets cover (and a dimmed reticle), and a small
// ring under the reticle that fills while the dodge cools down and blinks once when it is ready again.
export function drawFootAids(sh, x, cam, dpr, cool) {
  const B = sh.aimBlock && !sh.seatOf() && !sh.melee ? sh.aimBlock : null,
    W = x.canvas.width,
    H = x.canvas.height;
  if (sh.cross) sh.cross.style.opacity = B ? '0.35' : '';
  if (B) {
    _n.set(B.x, B.y, B.z).project(cam);
    if (_n.z < 1 && Math.abs(_n.x) <= 1 && Math.abs(_n.y) <= 1) {
      const px = (_n.x * 0.5 + 0.5) * W,
        py = (-_n.y * 0.5 + 0.5) * H,
        r = 7 * dpr;
      x.strokeStyle = 'rgba(255,90,60,0.95)';
      x.lineWidth = 2 * dpr;
      x.beginPath();
      x.arc(px, py, r, 0, Math.PI * 2);
      x.moveTo(px - r * 0.7, py - r * 0.7);
      x.lineTo(px + r * 0.7, py + r * 0.7);
      x.stroke();
    }
  }
  if (sh.seatOf()) return;
  const left = dodgeLeft(sh, cool),
    since = sh.world.time - (sh.dodgeAt + cool);
  if (left <= 0 && !(since < PIP.ready)) return;
  const cx = W / 2,
    cy = H / 2 + PIP.below * dpr,
    r = PIP.r * dpr;
  x.lineWidth = 2 * dpr;
  x.strokeStyle = 'rgba(0,0,0,0.45)';
  x.beginPath();
  x.arc(cx, cy, r, 0, Math.PI * 2);
  x.stroke();
  x.strokeStyle = left > 0 ? 'rgba(255,215,106,0.85)' : `rgba(255,255,255,${(1 - since / PIP.ready).toFixed(2)})`;
  x.beginPath();
  x.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - left));
  x.stroke();
}
