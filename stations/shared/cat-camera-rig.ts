// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors

type CameraPoint = Readonly<{ x: number; y: number; z: number }>;

/** Distances in metres, pitch in radians, FOV in degrees, and spring rate in inverse seconds. */
export interface CatCameraPreset {
  readonly height: number;
  readonly idleDistance: number;
  readonly runDistance: number;
  readonly idleFovDeg: number;
  readonly runFovDeg: number;
  readonly runSpeed: number;
  readonly lookAhead: number;
  readonly pitch: number;
  readonly springRate: number;
  readonly strideLength: number;
  readonly bobAmplitude: number;
}

export const CAT_CAMERA_PRESETS = {
  stray: {
    height: 0.52,
    idleDistance: 1.55,
    runDistance: 1.85,
    idleFovDeg: 50,
    runFovDeg: 56,
    runSpeed: 3,
    lookAhead: 2,
    pitch: Math.PI / 40,
    springRate: 12,
    strideLength: 0.55,
    bobAmplitude: 0.012,
  },
} as const satisfies Record<string, CatCameraPreset>;

export interface CatCameraInput {
  /** Cat's feet in renderer coordinates (Y up). */
  readonly catPos: CameraPoint;
  /** Heading in radians, with zero facing -Z and positive yaw turning toward -X. */
  readonly yaw: number;
  /** Horizontal speed in metres per second. */
  readonly speed: number;
  readonly reducedMotion?: boolean;
  /** Set for the first frame after a teleport or zone switch. */
  readonly snap?: boolean;
}

export interface CatCameraState {
  readonly position: CameraPoint;
  readonly lookAt: CameraPoint;
  readonly fovDeg: number;
  readonly positionVelocity: CameraPoint;
  readonly lookAtVelocity: CameraPoint;
  readonly fovVelocity: number;
  readonly stridePhase: number;
  readonly bobOffset: number;
}

function desiredPose(input: CatCameraInput, preset: CatCameraPreset) {
  const { catPos, yaw, speed, reducedMotion } = input;
  const speedWeight = Math.max(0, Math.min(1, speed / preset.runSpeed));
  const distance = preset.idleDistance + (preset.runDistance - preset.idleDistance) * speedWeight;
  const forwardX = -Math.sin(yaw);
  const forwardZ = -Math.cos(yaw);
  const height = catPos.y + preset.height;
  return {
    position: { x: catPos.x - forwardX * distance, y: height, z: catPos.z - forwardZ * distance },
    lookAt: {
      x: catPos.x + forwardX * preset.lookAhead,
      y: height + Math.tan(preset.pitch) * (distance + preset.lookAhead),
      z: catPos.z + forwardZ * preset.lookAhead,
    },
    fovDeg: preset.idleFovDeg + (reducedMotion ? 0 : (preset.runFovDeg - preset.idleFovDeg) * speedWeight),
    speedWeight,
  };
}

export function createCatCameraState(input: CatCameraInput, preset: CatCameraPreset = CAT_CAMERA_PRESETS.stray): CatCameraState {
  const { position, lookAt, fovDeg } = desiredPose(input, preset);
  return {
    position, lookAt, fovDeg,
    positionVelocity: { x: 0, y: 0, z: 0 },
    lookAtVelocity: { x: 0, y: 0, z: 0 },
    fovVelocity: 0,
    stridePhase: 0,
    bobOffset: 0,
  };
}

/** With a fixed goal the closed-form critical spring composes across frame subdivisions. */
export function stepCatCameraRig(
  state: CatCameraState,
  input: CatCameraInput,
  dt: number,
  preset: CatCameraPreset = CAT_CAMERA_PRESETS.stray,
): CatCameraState {
  if (input.snap) return createCatCameraState(input, preset);

  const goal = desiredPose(input, preset);
  const rate = preset.springRate;
  const decay = Math.exp(-rate * dt);
  const timeDecay = dt * decay;
  const spring = (value: number, velocity: number, target: number) => {
    const offset = value - target;
    const momentum = velocity + rate * offset;
    return {
      value: value + offset * (decay - 1) + momentum * timeDecay,
      velocity: velocity * decay - rate * momentum * timeDecay,
    };
  };
  const springPoint = (point: CameraPoint, velocity: CameraPoint, target: CameraPoint) => {
    const x = spring(point.x, velocity.x, target.x);
    const y = spring(point.y, velocity.y, target.y);
    const z = spring(point.z, velocity.z, target.z);
    return {
      value: { x: x.value, y: y.value, z: z.value },
      velocity: { x: x.velocity, y: y.velocity, z: z.velocity },
    };
  };

  // Apply the bob after damping so it never feeds back into the spring.
  const base = { ...state.position, y: state.position.y - state.bobOffset };
  const position = springPoint(base, state.positionVelocity, goal.position);
  const lookAt = springPoint(state.lookAt, state.lookAtVelocity, goal.lookAt);
  const fov = input.reducedMotion ? { value: goal.fovDeg, velocity: 0 } : spring(state.fovDeg, state.fovVelocity, goal.fovDeg);
  const stridePeriod = preset.strideLength / (goal.speedWeight * preset.runSpeed);
  const stridePhase = input.reducedMotion || goal.speedWeight === 0 ? 0 : (state.stridePhase + (dt % stridePeriod) / stridePeriod) % 1;
  const bobOffset = Math.sin(stridePhase * 2 * Math.PI) * preset.bobAmplitude * goal.speedWeight;

  return {
    position: { ...position.value, y: position.value.y + bobOffset },
    lookAt: lookAt.value,
    fovDeg: fov.value,
    positionVelocity: position.velocity,
    lookAtVelocity: lookAt.velocity,
    fovVelocity: fov.velocity,
    stridePhase,
    bobOffset,
  };
}

/** Use the first hit along the cat-to-camera ray, in metres, or null for an unobstructed ray. */
export function clampCameraAgainstObstacle(catPos: CameraPoint, desiredCamPos: CameraPoint, hitDistance: number | null, minClearance: number): CameraPoint {
  if (hitDistance === null) return desiredCamPos;
  const dx = desiredCamPos.x - catPos.x;
  const dy = desiredCamPos.y - catPos.y;
  const dz = desiredCamPos.z - catPos.z;
  const length = Math.hypot(dx, dy, dz);
  const safeDistance = Math.max(0, hitDistance - minClearance);
  if (safeDistance >= length) return desiredCamPos;
  const scale = safeDistance / length;
  return { x: catPos.x + dx * scale, y: catPos.y + dy * scale, z: catPos.z + dz * scale };
}
