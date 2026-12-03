import type { CameraGateAisle } from "@gteki/scene-api";
import * as THREE from "three";
import { angleDelta } from "./walker.ts";

/**
 * Third-person follow framing for low-ceilinged interiors: the camera trails just above and behind the
 * walker's head, offset over the right shoulder, and aims well ahead so the passage's vanishing point
 * sits in the upper third of the frame. A steep lift would push the camera into (or above) a ~2.6 m
 * station ceiling, so height comes mostly from the user's pitch rather than a fixed lift.
 */
export const FOLLOW = {
  /** Upward bias added to the backward ray before normalising. */
  lift: 0.14,
  /** Sideways offset (m, to the walker's right) of the orbit pivot. */
  shoulder: 0.42,
  /** Look-at distance ahead of the pivot (m). */
  aim: 5,
  /** Clearance kept in front of whatever the backward ray hits (m). */
  clearance: 0.3,
  /** Inward boom speed (m/s): crosses the remaining clearance band in ~0.3 s at the default near plane. */
  contractSpeed: 0.8,
  /** Extra clearance beyond the near plane for an emergency collision cut (m). */
  nearEpsilon: 0.02,
  /** Preferred closest follow distance (m); collision safety may pull it all the way to the pivot. */
  minDistance: 0.55,
  /**
   * Boom length (m). Third-person FOV narrowed 60 -> 50 degrees (#94), which alone grows the avatar by
   * tan(30)/tan(25) = 1.24x on screen. Holding its size would need 3.4 * 1.24 = 4.2 m, but a longer boom meets
   * more walls and hanging signs and is clamped more often. 3.8 m was tried first, but at the default pitch it
   * lifts the camera to 2.58 m under a 2.6 m ceiling (the followCamera test holds it below 2.5 m, reached at
   * about 3.47 m), so ordinary walking would sit in the ceiling clamp. 3.45 m is the longest round boom that
   * clears it: the avatar ends up about 22% larger on screen and the view reads tighter and more architectural.
   * Going longer needs a lower `lift`, which is a separate change for Lane F QA.
   */
  defaultDistance: 3.45,
  /** The look-at point sits this far below the pivot's view line, so the whole body (feet too) stays in frame. */
  drop: 0.45,
  /** Lowered booms tried under a camera-only blocker, in equal elevation steps down to `lowestBoom`. */
  boomSteps: 6,
  /** Sine of the lowest boom elevation tried (a little below the pivot's level). */
  lowestBoom: -0.1,
  /** A lowered boom is taken at once when it keeps this fraction of the wanted distance. */
  boomKeep: 0.85,
  /** Otherwise the best lowered boom must beat the unlowered distance by this much (m), or the boom stays put. */
  boomGain: 0.25,
  /** A boom shorter than this (m) first tries a raised view over the shoulder before it is shortened. */
  comfortDistance: 1.6,
  /** Most the boom's elevation is raised above its nominal angle (radians, 50 degrees). */
  maxRaise: (50 * Math.PI) / 180,
  /** Raised booms tried, in equal steps up to `maxRaise` (10 degrees apart): the most extra casts per squeezed frame. */
  raiseSteps: 5,
  /** When no raised boom is comfortable, the longest one is still taken if it beats the unraised boom by this much (m). */
  raiseGain: 0.1,
  /** The avatar starts to fade when the camera is closer than this to the pivot (m)... */
  fadeStart: 1.0,
  /** Lowest avatar opacity (fraction of the screen-door dither kept), reached at `minDistance` or closer. */
  fadeMin: 0.25,
  /** Opacity recovery per second: restores 0.25 -> 1 in 0.5 s, avoiding a pop when a raised boom clears a lip. */
  fadeRecoverPerS: 1.5,
  /** Rate (1/s) at which the raise eases toward its wanted value (same damping as the camera position). */
  raiseDamping: 10,
  /** Body-driven rises take at least 0.33 s for 50 degrees (2.5 degrees per frame at 60 Hz). */
  bodyRaiseSpeed: (150 * Math.PI) / 180,
} as const;

/**
 * Cat camera sits ~0.7 m high with a near-level look, so the station fills the frame and the cat is small
 * and low. Overhead signs are visible by looking up; numbers chosen from runtime shots on #854.
 */
export const FOLLOW_CAT = { pivotY: 0.42, shoulder: 0.2, distance: 2.4, lift: 0.12, drop: 0, pitch: 0 } as const;

/** D2 preview framing, in metres above/behind the cat's feet. */
export const FOLLOW_CAT_NEXT = { pivotY: 0.42, shoulder: 0.2, distance: 2.25, lift: 0.218, drop: 0, pitch: 0 } as const;
export const CAT_SCALE = {
  distance: 1.16, pitch: 0.04, levelHeight: 0.33, downhillHeight: 0.59,
  opening: {
    desktop: { heading: 174, distance: 1.30, height: 0.59, pitch: -12, fov: 65, shoulder: 0.20 },
    phone: { heading: 174, distance: 1.24, height: 0.59, pitch: -10, fov: 86, shoulder: 0.12 },
  },
  arrival: {
    desktop: { heading: 201, distance: 1.56, height: 0.59, pitch: -5, fov: 85, shoulder: 0.21 },
    phone: { heading: 160, distance: 1.44, height: 0.59, pitch: -5, fov: 74, shoulder: 0.11 },
  },
} as const;

/** Authored Oedo arrival framing, in metres and clockwise degrees from north. */
export const ARRIVAL_SHOTS: Record<string, { desktop: { heading: number; distance: number; height: number; pitch: number; fov: number }; phone: { heading: number; distance: number; height: number; pitch: number; fov: number } }> = {
  "poi:platform:oedo": { desktop: { heading: 186, distance: 3.8, height: 1.1, pitch: -6, fov: 55 }, phone: { heading: 160, distance: 3.6, height: 1.4, pitch: -10, fov: 72 } },
};

/** Authored landmark opening framing; shoulder places the cat just left of centre. */
export const OPENING_SHOTS: Record<string, { desktop: { heading: number; distance: number; height: number; pitch: number; fov: number; shoulder: number }; phone: { heading: number; distance: number; height: number; pitch: number; fov: number; shoulder: number } }> = {
  "poi:exit:1": { desktop: { heading: 174, distance: 2.27, height: 1.61, pitch: -14, fov: 64, shoulder: 0.16 }, phone: { heading: 174, distance: 2.46, height: 1.55, pitch: -15, fov: 76, shoulder: 0.28 } },
  c_g2: { desktop: { heading: 0, distance: 1.54, height: 0.72, pitch: -6, fov: 60, shoulder: 0.08 }, phone: { heading: 0, distance: 1.54, height: 0.72, pitch: -6, fov: 64, shoulder: 0 } },
};

/** Hold immediately in next mode, then release once on guide start or visitor input. */
export function openingShotState(state: "waiting" | "active" | "ended", next: boolean, origin: string | null, release: boolean, input: boolean): "waiting" | "active" | "ended" {
  if (state === "active" && (release || input)) return "ended";
  if (state === "waiting" && next && origin && OPENING_SHOTS[origin] && !release && !input) return "active";
  return state;
}

/** One shot per guide, cancelled by the first visitor input. */
export function arrivalShotState(state: "waiting" | "active" | "ended", enabled: boolean, destination: string | null, done: boolean, input: boolean): "waiting" | "active" | "ended" {
  if (state === "active" && input) return "ended";
  if (state === "waiting" && enabled && destination && ARRIVAL_SHOTS[destination] && done && !input) return "active";
  return state;
}

/** Preview lens; the legacy lens keeps its slope/squeeze behaviour. */
export function followLens(mode: "overview" | "walk" | "guide", firstPerson: boolean, wide: boolean, next: boolean, aspect: number): number {
  return next && mode !== "overview" && !firstPerson ? (aspect >= 1 ? 55 : 65) : targetFov(mode, firstPerson, wide);
}

/** Linear progress gives a 0.9 second transition; composition uses its smoothstep weight. */
export function stepEscalatorLock(progress: number, on: boolean, dt: number, snap = false): { progress: number; weight: number } {
  const p = snap ? Number(on) : Math.max(0, Math.min(1, progress + (on ? 1 : -1) * Math.max(0, dt) / 0.9));
  return { progress: p, weight: p * p * (3 - 2 * p) };
}

/** D11 escalator shot (H3): boom behind the cat, height above the axis, and feet fraction from the top. */
export const ESCALATOR_SHOT = { leadM: 2, desktop: { boom: 2.6, height: 0.7, feet: 0.91 }, phone: { boom: 3.2, height: 0.7, feet: 0.72 } } as const;

/** Seconds relative to the comb. The 0.4 s smoothstep ramps cap an 8° pitch offset at 30°/s. */
export function escalatorCombEase(seconds: number) {
  const weight = 1 - THREE.MathUtils.smoothstep(Math.abs(seconds), 0.2, 0.6);
  return { shorten: 0.25 * weight, raise: 0.3 * weight, pitch: THREE.MathUtils.degToRad(-8) * weight };
}

export function applyEscalatorCombPose(camera: THREE.PerspectiveCamera, feet: THREE.Vector3,
  ease: ReturnType<typeof escalatorCombEase>, clearance: number): void {
  camera.position.x = THREE.MathUtils.lerp(camera.position.x, feet.x, ease.shorten);
  camera.position.z = THREE.MathUtils.lerp(camera.position.z, feet.z, ease.shorten);
  camera.position.y += Math.max(ease.raise, clearance);
  if (ease.pitch !== 0) camera.rotateX(ease.pitch);
}

export function escalatorPose(feet: THREE.Vector3, axis: THREE.Vector3, shoulder: number, scale: number, yaw: number, pitch: number, aspect: number, fovDeg: number): { position: THREE.Vector3; target: THREE.Vector3 } {
  const shot = aspect < 1 ? ESCALATOR_SHOT.phone : ESCALATOR_SHOT.desktop;
  const a = axis.clone().normalize();
  const right = new THREE.Vector3(-a.z, 0, a.x).normalize();
  const position = feet.clone().addScaledVector(right, shoulder).addScaledVector(a, -shot.boom * scale);
  position.y += shot.height * scale;
  const toFeet = feet.clone().sub(position);
  const feetElevation = Math.atan2(toFeet.y, Math.hypot(toFeet.x, toFeet.z));
  const look = feetElevation + Math.atan((2 * shot.feet - 1) * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
  const direction = viewDirection(yaw, look + pitch);
  return { position, target: position.clone().addScaledVector(direction, FOLLOW.aim) };
}

/**
 * A raised boom keeps aiming ahead of the pivot, which looks past a body this low: above `start` radians the view
 * tilts down only as far as the cat's feet need, so they sit at `feetNdc` below centre and the station stays above
 * them; portrait stays higher, clear of the phone's bottom controls. Up to `start` the board-and-cat arrival look,
 * and looking up at a sign, are untouched.
 */
export const CAT_RAISE_AIM = { start: 0.17, end: 0.35, feetNdc: 0.85, feetNdcPortrait: 0.6 } as const;

/** Lowers `target` so the cat at `catPos` stays in frame from `cameraPos`, by how far the boom is raised. */
export function aimAtRaisedCat(target: THREE.Vector3, cameraPos: THREE.Vector3, catPos: THREE.Vector3, raise: number, fovDeg: number, aspect: number, feetNdc: number = aspect < 1 ? CAT_RAISE_AIM.feetNdcPortrait : CAT_RAISE_AIM.feetNdc): void {
  const t = Math.min(1, Math.max(0, (raise - CAT_RAISE_AIM.start) / (CAT_RAISE_AIM.end - CAT_RAISE_AIM.start)));
  if (t === 0) return;
  const ahead = Math.hypot(target.x - cameraPos.x, target.z - cameraPos.z);
  const elevation = Math.atan2(target.y - cameraPos.y, ahead);
  const feet = Math.atan2(catPos.y - cameraPos.y, Math.hypot(catPos.x - cameraPos.x, catPos.z - cameraPos.z));
  const highest = feet + Math.atan(feetNdc * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
  if (elevation <= highest) return;
  target.y = cameraPos.y + ahead * Math.tan(elevation + (highest - elevation) * t * t * (3 - 2 * t));
}

/** NPCs dither out near the cat camera so they do not hide the cat: gone inside startM, untouched beyond endM. */
export const CAT_NPC_FADE = { startM: 1.4, endM: 2.6 } as const;

/** A portrait phone's narrow horizontal FOV needs a smaller shoulder offset. */
export function catShoulder(aspect: number): number { return FOLLOW_CAT.shoulder * Math.min(1, aspect); }

/** Vertical field of view (degrees) per camera mode. */
export const FOV = {
  /** Third person (walk and guide): narrower, closer to the Blender reference renders (43-49 degrees). */
  follow: 50,
  /** First person stays at 60: 50 feels tunnel-like at eye height on a phone. Lane F QA can revisit. */
  firstPerson: 60,
  /** Overview orbit view, unchanged; overview framing (frameAll/fitOverview) is fitted to it. */
  overview: 60,
  /** Time constant (s) of the exponential approach between modes. */
  settle: 0.25,
} as const;

/**
 * The vertical FOV a camera mode wants. On a slope, or with the boom squeezed under its comfortable distance, the
 * third-person lens widens to the first-person 60. It eases back to 50 when neither condition applies.
 */
export function targetFov(mode: "overview" | "walk" | "guide", firstPerson: boolean, wide = false): number {
  if (mode === "overview") return FOV.overview;
  return firstPerson || wide ? FOV.firstPerson : FOV.follow;
}

/** Boom squeeze for the lens: on below FOLLOW.comfortDistance, off again only above comfortDistance + SQUEEZE.release. */
export const SQUEEZE = { release: 0.3 } as const;

export function boomSqueezed(wasSqueezed: boolean, distance: number): boolean {
  return wasSqueezed
    ? distance <= FOLLOW.comfortDistance + SQUEEZE.release
    : distance < FOLLOW.comfortDistance;
}

/** Slope detection from the walker's smoothed vertical speed, with hysteresis and a hold so landings do not flutter the lens. */
export const SLOPE = {
  /** A height change above this (m) within one frame is a teleport, not a climb (stairs and escalators move centimetres per frame). */
  jump: 0.5,
  /** Smoothed |vertical speed| (m/s) above which the walker counts as on a slope. */
  enter: 0.25,
  /** ... and below which (for `hold` seconds) it counts as level again. */
  exit: 0.12,
  /** Seconds the slope state is kept after the speed drops below `exit`. */
  hold: 0.6,
  /** Time constant (s) of the vertical-speed smoothing. */
  smooth: 0.15,
} as const;

export interface SlopeState {
  /** Smoothed absolute vertical speed (m/s). */
  speed: number;
  /** Smoothed signed vertical speed (m/s); descending is negative. */
  velocity: number;
  on: boolean;
  /** Seconds spent below `exit` while on. */
  level: number;
}

export const NO_SLOPE: SlopeState = { speed: 0, velocity: 0, on: false, level: 0 };

/** Height-based detection with an explicit guide stair hint; either source shares the landing hold. Pure. */
export function stepSlope(s: SlopeState, dy: number, dt: number, onStairs = false): SlopeState {
  if (!(dt > 0)) return onStairs ? { ...s, on: true, level: 0 } : s;
  const k = 1 - Math.exp(-dt / SLOPE.smooth);
  const speed = s.speed + (Math.abs(dy) / dt - s.speed) * k;
  const velocity = s.velocity + (dy / dt - s.velocity) * k;
  if (!s.on || onStairs) return { speed, velocity, on: onStairs || speed > SLOPE.enter, level: 0 };
  const level = speed < SLOPE.exit ? s.level + dt : 0;
  return { speed, velocity, on: level < SLOPE.hold, level };
}

/**
 * Extra aim drop while descending. At the default 3.45 m boom and -0.12 pitch, the camera is
 * ~0.87 m above the head and the target ~8.3 m ahead of the camera. Lowering the target by 0.65 m
 * adds ~4 degrees of downward aim, leaving margin for feet and positional damping at 60 FOV.
 * Full strength at ~0.4 m/s down (0.9 m/s along a stair rising 0.5 m per metre run).
 */
export const DESCENT = { maxDrop: 0.65, fullSpeed: 0.4 } as const;

export function descentAimDrop(s: SlopeState): number {
  if (!s.on || s.velocity >= 0) return 0;
  const t = Math.min(1, -s.velocity / DESCENT.fullSpeed);
  return DESCENT.maxDrop * t * t * (3 - 2 * t);
}

/** One framerate-independent step of `current` toward `target` (exponential, time constant `FOV.settle`); lands exactly within 0.01 degrees. */
export function approachFov(current: number, target: number, dt: number): number {
  const next = target + (current - target) * Math.exp(-Math.max(0, dt) / FOV.settle);
  return Math.abs(next - target) < 0.01 ? target : next;
}

/** Guided yaw damping (1/s) and speed limit (rad/s), previewed behind ?next=1 for #1331. */
export const GUIDE_YAW = { omega: 5, maxRate: (165 * Math.PI) / 180 } as const;

/** Exact critically damped angular chase, with capped velocity and frame displacement. */
export function steerYaw(yaw: number, rate: number, targetYaw: number, dt: number): { yaw: number; rate: number } {
  const t = Math.max(0, dt);
  const delta = angleDelta(yaw, targetYaw);
  const c = rate - GUIDE_YAW.omega * delta;
  const decay = Math.exp(-GUIDE_YAW.omega * t);
  const move = delta + (-delta + c * t) * decay;
  const nextRate = (rate - GUIDE_YAW.omega * c * t) * decay;
  const limit = GUIDE_YAW.maxRate;
  return {
    yaw: yaw + Math.max(-limit * t, Math.min(limit * t, move)),
    rate: Math.max(-limit, Math.min(limit, nextRate)),
  };
}

export interface FollowPose {
  /** Point the camera orbits around (head height, shifted over the shoulder). */
  pivot: THREE.Vector3;
  /** Unit vector from the pivot toward the camera. */
  back: THREE.Vector3;
  /** World point the camera looks at. */
  target: THREE.Vector3;
}

/** View direction for a yaw (radians, 0 = -Z) and pitch (radians, + = up). */
export function viewDirection(yaw: number, pitch: number): THREE.Vector3 {
  return new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
}

export function followPose(head: THREE.Vector3, yaw: number, pitch: number, shoulder: number = FOLLOW.shoulder, lift: number = FOLLOW.lift, drop: number = FOLLOW.drop): FollowPose {
  const dir = viewDirection(yaw, pitch);
  const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  const pivot = head.clone().addScaledVector(right, shoulder);
  const back = dir.clone().negate().add(new THREE.Vector3(0, lift, 0)).normalize();
  const target = pivot.clone().addScaledVector(dir, FOLLOW.aim);
  target.y -= drop;
  return { pivot, back, target };
}

/**
 * Clear distance along the boom. The preferred minimum must never push the camera past a hit:
 * when even that minimum is blocked, fall back toward the shoulder pivot (a first-person-like view).
 */
export function clampDistance(wanted: number, hitDistance: number | null): number {
  if (hitDistance === null) return wanted;
  return Math.max(0, Math.min(wanted, hitDistance - FOLLOW.clearance));
}

/** Nearest-first hits bound every boom, whether a wall, floor or camera-only blocker. */
export function followDistance(wanted: number, hits: readonly { distance: number; cameraOnly: boolean }[]): number {
  return clampDistance(wanted, hits[0]?.distance ?? null);
}

/**
 * Contract at a bounded speed through the clearance band. Safety wins when a newly appearing hit
 * would contain the old camera: cut only as far as its near-plane margin, then resume the ramp.
 * The ramp always settles at full clearance; the near-plane margin is only an emergency bound.
 * Increases keep the caller's existing position damping. Placements and reduced motion snap.
 */
export function approachBoom(current: number, target: number, hitDistance: number | null, near: number, dt: number, snap = false): number {
  const safe = hitDistance === null ? Infinity : Math.max(0, hitDistance - near - FOLLOW.nearEpsilon);
  target = clampDistance(target, hitDistance);
  const next = snap || target >= current ? target : Math.max(target, current - FOLLOW.contractSpeed * Math.max(0, dt));
  return Math.min(next, safe);
}

/**
 * Boom direction and camera distance for `cast`, which returns a ray's hits (nearest first) along a
 * candidate `back`. A camera-only blocker (a hanging sign box, a low cap) over the boom used to pull the
 * camera into the avatar although there was room below it; the camera now slides under it by lowering the
 * boom (never raising it, never below `FOLLOW.lowestBoom`), still looking at the same target. Walls and
 * floors limit the distance too: unless a blocker is what limits the camera, `back` is returned as is.
 */
export function followBoom(
  wanted: number,
  back: THREE.Vector3,
  cast: (back: THREE.Vector3) => readonly { distance: number; cameraOnly: boolean }[],
): { back: THREE.Vector3; distance: number } {
  const hits = cast(back);
  const d0 = followDistance(wanted, hits);
  const unchanged = { back, distance: d0 };
  // Only a blocker as the nearest hit is worth sliding under. A wall just behind it (a stair mouth under the street
  // slab) no longer vetoes this: walls clamp to the pivot too, and the lowered boom below often clears both.
  if (!hits[0]?.cameraOnly) return unchanged;
  const flat = Math.hypot(back.x, back.z);
  if (flat < 1e-6 || back.y <= FOLLOW.lowestBoom) return unchanged;
  let best: { back: THREE.Vector3; distance: number } | null = null;
  for (let i = 1; i <= FOLLOW.boomSteps; i++) {
    const sin = back.y + ((FOLLOW.lowestBoom - back.y) * i) / FOLLOW.boomSteps;
    const cos = Math.sqrt(1 - sin * sin);
    const candidate = new THREE.Vector3((back.x / flat) * cos, sin, (back.z / flat) * cos);
    const distance = followDistance(wanted, cast(candidate));
    // Good enough to stop early, but only when it actually beats the unlowered boom (a wall may limit both).
    if (distance >= FOLLOW.boomKeep * wanted && distance >= d0 + FOLLOW.boomGain) return { back: candidate, distance };
    if (!best || distance > best.distance) best = { back: candidate, distance };
  }
  return best && best.distance >= d0 + FOLLOW.boomGain ? best : unchanged;
}

/**
 * `back` rotated up by `raise` radians in its own vertical plane (yaw kept), written to `out` and returned.
 * The elevation never passes 85 degrees. `out` may be `back` itself.
 */
export function raisedBack(back: THREE.Vector3, raise: number, out: THREE.Vector3): THREE.Vector3 {
  const flat = Math.hypot(back.x, back.z);
  if (flat < 1e-6) return out.copy(back);
  const elevation = Math.min(Math.asin(Math.max(-1, Math.min(1, back.y))) + raise, (85 * Math.PI) / 180);
  const cos = Math.cos(elevation);
  return out.set((back.x / flat) * cos, Math.sin(elevation), (back.z / flat) * cos);
}

/** Local gate envelope test, including a sphere enclosing the camera and all near-plane corners. */
export function cameraGateConstraint(aisles: readonly CameraGateAisle[], feet: THREE.Vector3, position: THREE.Vector3, nominal: THREE.Vector3, pivot: THREE.Vector3, near: number, fov: number, aspect: number) {
  const radius = near * Math.hypot(1, Math.tan(THREE.MathUtils.degToRad(fov) / 2) * Math.hypot(1, aspect));
  const local = new THREE.Vector3();
  const gates = aisles.filter((gate) => {
    local.copy(feet).applyMatrix4(gate.worldToLocal);
    if (local.y < -0.1 || local.y > gate.envelope.max.y) return false;
    const inside = () => local.x >= gate.envelope.min.x - radius && local.x <= gate.envelope.max.x + radius
      && local.z >= gate.envelope.min.z - radius && local.z <= gate.envelope.max.z + radius;
    if (inside()) return true;
    local.copy(position).applyMatrix4(gate.worldToLocal);
    if (inside()) return true;
    local.copy(nominal).applyMatrix4(gate.worldToLocal);
    return inside();
  });
  if (!gates.length) return undefined;
  const clearPosition = (point: THREE.Vector3) => gates.every((gate) => {
    local.copy(point).applyMatrix4(gate.worldToLocal);
    return gate.cabinets.every((box) => box.distanceToPoint(local) > radius);
  });
  const clearBoom = (back: THREE.Vector3, distance: number) => gates.every((gate) => {
    const start = pivot.clone().applyMatrix4(gate.worldToLocal);
    const end = pivot.clone().addScaledVector(back, distance).applyMatrix4(gate.worldToLocal);
    const ray = new THREE.Ray(start, end.clone().sub(start).normalize());
    return gate.cabinets.every((box) => {
      const expanded = box.clone().expandByScalar(radius);
      const hit = ray.intersectBox(expanded, new THREE.Vector3());
      return !expanded.containsPoint(start) && (!hit || hit.distanceTo(start) > start.distanceTo(end));
    });
  });
  return { clearPosition, clearBoom, clearCandidate: (back: THREE.Vector3, distance: number) => clearPosition(pivot.clone().addScaledVector(back, distance)) };
}

/**
 * How far to raise the boom (radians above nominal, 0 = leave it) when it would be shortened below
 * `FOLLOW.comfortDistance`. `current` is the distance the unraised `back` already gets. Raised booms are tried
 * in equal steps up to `FOLLOW.maxRaise`, lowest first, and the first whose clear distance reaches the
 * comfortable one wins, so the camera looks over the shoulder from the least extra height. The clear distance
 * is not monotonic in the raise (a slab or a stair lip can block a middling angle yet clear a steeper one), so
 * every step is tried. If none is comfortable the longest raised boom is taken when it beats `current` by
 * `FOLLOW.raiseGain`, else 0 and the boom is shortened as before. Costs nothing when `current` is already
 * comfortable, else at most `FOLLOW.raiseSteps` casts. `scratch` receives the candidate direction (no allocation here).
 */
export function constrainedPitch(
  wanted: number,
  back: THREE.Vector3,
  current: number,
  cast: (back: THREE.Vector3) => readonly { distance: number; cameraOnly: boolean }[],
  scratch: THREE.Vector3,
  bodyHidden?: (back: THREE.Vector3, distance: number) => boolean,
): number {
  const comfort = Math.min(FOLLOW.comfortDistance, wanted);
  if (current >= comfort && !bodyHidden?.(back, current)) return 0;
  let best = 0;
  let bestDistance = current + FOLLOW.raiseGain;
  for (let i = 1; i <= FOLLOW.raiseSteps; i++) {
    const raise = (FOLLOW.maxRaise * i) / FOLLOW.raiseSteps;
    const distance = followDistance(wanted, cast(raisedBack(back, raise, scratch)));
    if (distance >= comfort && !bodyHidden?.(scratch, distance)) return raise;
    if (distance > bestDistance) { best = raise; bestDistance = distance; }
  }
  return current >= comfort ? 0 : best;
}

/** Eases `current` toward `target` with the camera's damping; `snap` jumps. Pure and allocation-free. */
export function easeRaise(current: number, target: number, dt: number, snap = false): number {
  if (snap) return target;
  const next = current + (target - current) * (1 - Math.exp(-Math.max(0, dt) * FOLLOW.raiseDamping));
  return Math.abs(next - target) < 1e-3 ? target : next;
}

/**
 * Solve the raised boom before smoothing it. If easing would leave the camera squeezed while the
 * solved raise clears the lip, use the solved pose now; walking must not linger below a slab either.
 * Body-driven raises ease without either jump; the caller also keeps position damping for them.
 * A placement/reduced-motion snap takes the complete solution immediately, including a zero raise.
 */
export function solveRaisedBoom(
  wanted: number,
  back: THREE.Vector3,
  cast: (back: THREE.Vector3) => readonly { distance: number; cameraOnly: boolean; stairwellBand?: boolean }[],
  currentRaise: number,
  dt: number,
  snap = false,
  bodyHidden?: (back: THREE.Vector3, distance: number) => boolean,
  bodyHold?: { seconds: number; target: number },
  gate?: ReturnType<typeof cameraGateConstraint>,
): { back: THREE.Vector3; distance: number; raise: number; bodyDriven: boolean } {
  // Bands still shorten the final boom, but cannot initiate or snap a pitch raise.
  const raiseCast = (b: THREE.Vector3) => cast(b).filter((hit) => !hit.stairwellBand);
  const base = followBoom(wanted, back, raiseCast);
  const scratch = new THREE.Vector3();
  let baseHidden = false;
  let bodyDriven = false;
  const checkBody = bodyHidden && ((b: THREE.Vector3, distance: number) => {
    const hidden = bodyHidden(b, distance);
    bodyDriven ||= hidden;
    if (b === base.back) baseHidden = hidden;
    return hidden;
  });
  let target = constrainedPitch(wanted, base.back, base.distance, raiseCast, scratch, checkBody);
  let gateHeld = false;
  if (gate && (!gate.clearCandidate(base.back, base.distance)
    || ((base.distance < Math.min(FOLLOW.comfortDistance, wanted) || currentRaise > 0)
      && !gate.clearBoom(base.back, wanted)))) {
    gateHeld = true;
    target = Math.max(target, currentRaise, FOLLOW.maxRaise);
    let bestDistance = -1;
    for (let degrees = THREE.MathUtils.radToDeg(target); degrees <= 75 + 1e-6; degrees += 5) {
      const raise = THREE.MathUtils.degToRad(degrees);
      const direction = raisedBack(base.back, raise, scratch);
      const distance = followDistance(wanted, raiseCast(direction));
      if (!gate.clearCandidate(direction, distance)) continue;
      if (distance > bestDistance) { target = raise; bestDistance = distance; }
      if (distance >= Math.min(FOLLOW.comfortDistance, wanted)) break;
    }
  }
  bodyDriven &&= target > 0;
  if (bodyHold) {
    if (snap) bodyHold.seconds = bodyHold.target = 0;
    if (baseHidden && target > 0) {
      bodyHold.seconds = 0.5;
      bodyHold.target = target;
    } else if (bodyHold.seconds > 0 && bodyHidden) {
      bodyHold.seconds = Math.max(0, bodyHold.seconds - dt);
      if (bodyHold.seconds > 0) {
        target = Math.max(target, bodyHold.target);
        bodyDriven = true;
      }
    } else {
      bodyHold.seconds = bodyHold.target = 0;
    }
  }
  let raise = easeRaise(currentRaise, target, dt, snap || gateHeld);
  if (bodyDriven && !snap) {
    const step = FOLLOW.bodyRaiseSpeed * Math.max(0, dt);
    raise = Math.max(currentRaise - step, Math.min(target, currentRaise + step));
  }
  let raised = raisedBack(base.back, raise, new THREE.Vector3());
  let distance = raise > 0 ? followDistance(wanted, raiseCast(raised)) : base.distance;
  if (!snap && !bodyDriven && target > raise && distance < Math.min(FOLLOW.comfortDistance, wanted)) {
    const solved = raisedBack(base.back, target, scratch);
    const clear = followDistance(wanted, raiseCast(solved));
    if (clear >= distance + FOLLOW.raiseGain) {
      raise = target;
      raised = solved.clone();
      distance = clear;
    }
  }
  return { back: raised, distance: followDistance(wanted, cast(raised)), raise, bodyDriven };
}

/**
 * Avatar opacity for a camera `distanceM` from the pivot: 1 at `fadeStart` or farther, `fadeMin` at
 * `minDistance` or closer, smooth and monotonic between. A pure function of distance; the avatar renders it as
 * a screen-door dither, so there is no transparency and no sort.
 */
export function avatarFade(distanceM: number): number {
  if (!(distanceM < FOLLOW.fadeStart)) return 1;
  const t = Math.min(1, Math.max(0, (FOLLOW.fadeStart - distanceM) / (FOLLOW.fadeStart - FOLLOW.minDistance)));
  return 1 - (1 - FOLLOW.fadeMin) * t * t * (3 - 2 * t);
}

/**
 * Pure time step for the distance-driven opacity target. Decreases apply immediately so the body never
 * stays opaque around the camera; recovery is capped at `FOLLOW.fadeRecoverPerS` (0.25 -> 1 in 0.5 s).
 * Placements/reduced motion and an uninitialised current value snap to target; stopped or reversed time
 * holds a recovering fade where it is (a zero-length frame must not pop the body back in).
 */
export function stepAvatarFade(current: number, target: number, dt: number, snap = false): number {
  if (snap || !Number.isFinite(current) || target <= current) return target;
  return Math.min(target, current + FOLLOW.fadeRecoverPerS * Math.max(0, dt));
}

/** QA-only held follow controls; absent fields leave the ordinary controls running. */
export interface CameraHold { yaw?: number; pitch?: number; distance?: number }

/** Merge finite QA controls, using the ordinary pitch limits and allowing a close inspection pose. Null releases. */
export function patchCameraHold(current: CameraHold, patch: CameraHold | null): CameraHold {
  if (patch === null) return {};
  const next = { ...current };
  if (Number.isFinite(patch.yaw)) next.yaw = patch.yaw;
  if (Number.isFinite(patch.pitch)) next.pitch = Math.max(-1.1, Math.min(0.5, patch.pitch!));
  if (Number.isFinite(patch.distance)) next.distance = Math.max(0, Math.min(9, patch.distance!));
  return next;
}

/** A QA fade override, or null to use the distance-driven fade again. */
export function fadeHold(value: number | null): number | null {
  return value === null || !Number.isFinite(value) ? null : Math.max(0, Math.min(1, value));
}

/** Whether the upcoming route sign is close to the walker and in front of the rendered camera. */
export function guideSignInView(avatar: THREE.Vector3, camera: THREE.Vector3, forward: THREE.Vector3, sign: THREE.Vector3): boolean {
  // Include the height of the overhead sign and allow for the approach before it fills the view.
  return avatar.distanceToSquared(sign) <= 18 * 18 && sign.clone().sub(camera).dot(forward) > 0;
}
