import { heightAt } from './terrain.js';

// Battlefront camera and footwork, called from small hooks in shooter.js:
// - the third-person camera stops short of rock and buildings (the shooter's rock grid), not only the ground, and
//   sits over either shoulder;
// - on foot the player speeds up and slows down over a moment, falls off ledges, and gets coyote time and a buffered
//   jump.
export const CAM = {
  step: 2, // units between rock samples along the camera boom
  pad: 3, // kept between the camera and the rock it stopped at
  out: 3, // per second: how fast the boom grows back once clear
  shoulder: 10 // per second: how fast the camera slides to the other shoulder
};
// accel, decel and air are in body speeds per second. A grounded body falls once the ground drops more than
// step + slope x the distance walked this step (a ledge and not a slope) unless further than maxDrop (a teleport).
// A body moved further than warp since its last step (a respawn or a seat or a shuttle) starts afresh.
export const MOVE = { accel: 12, decel: 16, air: 3, step: 2, slope: 1.2, maxDrop: 400, warp: 30, coyote: 0.12, buffer: 0.15 };
const PIP = { below: 30, r: 6, ready: 0.35 };

// Pulls the camera (already at its wanted spot) in along its boom from the pivot (px, py, pz, inside the player) to
// just short of the first rock or building, and eases it back out once clear. A pivot that starts inside rock (a gun
// post is itself rasterised into the grid) only counts rock after the boom has left it.
export function camClear(sh, cam, px, py, pz, real) {
  const c = cam.position,
    dx = c.x - px,
    dy = c.y - py,
    dz = c.z - pz,
    L = Math.hypot(dx, dy, dz);
  let k = 1;
  if (sh.rocks && L > 1) {
    const n = Math.ceil(L / CAM.step);
    let free = !sh.solidAt(px, py, pz);
    for (let i = 1; i <= n; i++) {
      const f = i / n;
      if (!sh.solidAt(px + dx * f, py + dy * f, pz + dz * f)) free = true;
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

// Which shoulder the third-person camera sits over: 1 right, -1 left, sliding between them.
export function shoulderNow(sh, real) {
  const want = sh.shoulder || 1,
    was = sh.shoulderAt ?? want;
  sh.shoulderAt = was + (want - was) * Math.min(1, real * CAM.shoulder);
  return sh.shoulderAt;
}

export function swapShoulder(sh) {
  sh.shoulder = -(sh.shoulder || 1);
}

// On foot the velocity (P.vx, P.vy) eases towards what the keys ask this step (dx, dy) instead of jumping to it:
// quick to speed up, quicker to stop, slow to turn in the air so a jump carries its run-up. A body moved from where
// its last step left it (respawn, a seat, a shuttle) starts still and on the ground.
export function footRamp(u, P, dx, dy, dt) {
  const A = P.at;
  if (!A || A.u !== u || Math.hypot(u.x - A.x, u.y - A.y) > MOVE.warp) {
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

// The body's height after this step (go is how far it walked): grounded it follows the ground down slopes, but where
// the ground drops away (a ledge, a pad's edge) it falls; jump presses are kept for the buffer time and still jump
// within the coyote time of walking off an edge. P.h stays the height above the ground (0 on it).
export function footFall(sh, u, P, dt, go, jump, gravity) {
  const now = sh.world.time,
    g = heightAt(sh.world.terrain, u.x, u.y);
  if (P.jump) P.jumpAt = now;
  P.jump = false;
  let z = P.warped || !Number.isFinite(u.z) ? g : u.z,
    air = !P.warped && (P.h > 0 || P.vz > 0);
  P.warped = false;
  if (!air) {
    const drop = z - g;
    if (drop > MOVE.step + go * MOVE.slope && drop < MOVE.maxDrop) {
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
  const A = (P.at ||= { u: null, x: 0, y: 0 });
  A.u = u;
  A.x = u.x;
  A.y = u.y;
  return z;
}

// The dodge's cooldown left, 0 (ready) to 1 (just used).
export function dodgeLeft(sh, cool) {
  return Math.max(0, Math.min(1, (sh.dodgeAt + cool - sh.world.time) / cool));
}

// A small ring under the reticle on the tag canvas that fills while the dodge cools down and blinks once when it is
// ready again.
export function drawFootAids(sh, x, cam, dpr, cool) {
  if (sh.seatOf()) return;
  const W = x.canvas.width,
    H = x.canvas.height,
    left = dodgeLeft(sh, cool),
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
