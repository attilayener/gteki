// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { describe, expect, it } from "vitest";
import {
  clampCameraAgainstObstacle,
  createCatCameraState,
  stepCatCameraRig,
  type CatCameraInput,
} from "./cat-camera-rig.ts";

const idle: CatCameraInput = { catPos: { x: 5, y: -4, z: 8 }, yaw: 0, speed: 0 };
const running: CatCameraInput = { ...idle, speed: 3 };

describe("cat camera rig", () => {
  it("frames from feline eye level, behind the cat and pitched gently upward", () => {
    const { position, lookAt, fovDeg } = createCatCameraState(idle);
    const height = position.y - idle.catPos.y;
    const trailing = position.z - idle.catPos.z;
    const pitch = Math.atan2(lookAt.y - position.y, position.z - lookAt.z) * 180 / Math.PI;
    expect(height).toBeGreaterThanOrEqual(0.45);
    expect(height).toBeLessThanOrEqual(0.60);
    expect(trailing).toBeGreaterThanOrEqual(1.5);
    expect(trailing).toBeLessThanOrEqual(1.9);
    expect(position.x).toBe(idle.catPos.x);
    expect(lookAt.z).toBeLessThan(idle.catPos.z);
    expect(pitch).toBeGreaterThan(0);
    expect(pitch).toBeLessThan(10);
    expect(Math.atan2(height, trailing) * 180 / Math.PI + pitch).toBeLessThan(fovDeg / 2);

    const turned = createCatCameraState({ ...idle, yaw: Math.PI / 2 });
    expect(turned.position.x - idle.catPos.x).toBeCloseTo(trailing);
    expect(turned.position.z).toBeCloseTo(idle.catPos.z);
    expect(turned.lookAt.x).toBeLessThan(idle.catPos.x);
  });

  it("gives the same motion in two 16 ms steps as in one 32 ms step", () => {
    const goal = { ...running, catPos: { x: 6, y: -3.6, z: 7 }, yaw: 0.6 };
    const start = stepCatCameraRig(createCatCameraState(idle), goal, 0.016);
    const split = stepCatCameraRig(stepCatCameraRig(start, goal, 0.016), goal, 0.016);
    const whole = stepCatCameraRig(start, goal, 0.032);
    for (const key of ["position", "lookAt", "positionVelocity", "lookAtVelocity"] as const) {
      for (const axis of ["x", "y", "z"] as const) {
        expect(split[key][axis]).toBeCloseTo(whole[key][axis], 10);
      }
    }
    expect(split.fovDeg).toBeCloseTo(whole.fovDeg, 10);
    expect(split.fovVelocity).toBeCloseTo(whole.fovVelocity, 10);
  });

  it("settles a fixed target without overshooting or jittering at rest", () => {
    const start = createCatCameraState(idle);
    const goal = { ...idle, catPos: { ...idle.catPos, x: idle.catPos.x + 1 } };
    const settled = createCatCameraState(goal);
    let state = start;
    for (let frame = 0; frame < 60; frame++) {
      const next = stepCatCameraRig(state, goal, 0.016);
      expect(next.position.x).toBeGreaterThanOrEqual(state.position.x);
      expect(next.position.x).toBeLessThanOrEqual(settled.position.x);
      expect(next.lookAt.x).toBeGreaterThanOrEqual(state.lookAt.x);
      expect(next.lookAt.x).toBeLessThanOrEqual(settled.lookAt.x);
      state = next;
    }
    expect(state.position.x).toBeCloseTo(settled.position.x, 2);
    expect(state.lookAt.x).toBeCloseTo(settled.lookAt.x, 2);
    expect(stepCatCameraRig(settled, goal, 0.016)).toEqual(settled);
  });

  it("snaps the pose and lens on a teleport or zone switch and clears momentum", () => {
    const moving = stepCatCameraRig(createCatCameraState(idle), running, 0.08);
    expect(moving.positionVelocity.z).toBeGreaterThan(0);
    const goal = { ...idle, catPos: { x: -120, y: -30, z: 200 }, yaw: -1 };
    const snapped = stepCatCameraRig(moving, { ...goal, snap: true }, 0);
    expect(snapped).toEqual(createCatCameraState(goal));
    expect(stepCatCameraRig(snapped, goal, 0.016)).toEqual(snapped);
  });

  it("widens and pulls back smoothly with speed, within the trailing range", () => {
    const start = createCatCameraState(idle);
    const trot = createCatCameraState({ ...idle, speed: 1.5 });
    const run = createCatCameraState(running);
    const transition = stepCatCameraRig(start, running, 0.016);
    expect(trot.fovDeg).toBeGreaterThan(start.fovDeg);
    expect(run.fovDeg).toBeGreaterThan(trot.fovDeg);
    expect(run.fovDeg - start.fovDeg).toBeLessThanOrEqual(8);
    expect(trot.position.z).toBeGreaterThan(start.position.z);
    expect(run.position.z).toBeGreaterThan(trot.position.z);
    expect(run.position.z - idle.catPos.z).toBeLessThanOrEqual(1.9);
    expect(transition.fovDeg).toBeGreaterThan(start.fovDeg);
    expect(transition.fovDeg).toBeLessThan(run.fovDeg);
    expect(transition.position.z).toBeGreaterThan(start.position.z);
    expect(transition.position.z).toBeLessThan(run.position.z);
  });

  it("adds a small running bob and immediately clears bob and lens breathing in reduced motion", () => {
    const start = createCatCameraState(running);
    const bobbed = stepCatCameraRig(start, running, 0.016);
    expect(Math.abs(bobbed.position.y - start.position.y)).toBeGreaterThan(0.001);
    expect(Math.abs(bobbed.position.y - start.position.y)).toBeLessThan(0.02);
    const reduced = { ...running, reducedMotion: true };
    const still = stepCatCameraRig(bobbed, reduced, 0);
    expect(still.position.y).toBe(start.position.y);
    expect(still.position.z).toBe(start.position.z);
    expect(still.fovDeg).toBe(createCatCameraState(idle).fovDeg);
    expect(stepCatCameraRig(still, reduced, 0.016)).toEqual(still);
  });

  it("keeps state finite at zero elapsed time and after a long frame", () => {
    const origin = { ...idle, catPos: { x: 0, y: 0, z: 0 } };
    const start = createCatCameraState(origin);
    const goal = { ...origin, speed: 3 };
    expect(stepCatCameraRig(start, goal, 0)).toEqual(start);
    const state = stepCatCameraRig(start, goal, 60);
    for (const value of Object.values(state)) {
      const components = typeof value === "number" ? [value] : Object.values(value);
      expect(components.every(Number.isFinite)).toBe(true);
    }
  });
});

describe("cat camera obstacle pull-in", () => {
  const cat = { x: 3, y: -2, z: 5 };
  const desired = { x: 3, y: -0.8, z: 6.6 };

  it("pulls along the original boom and leaves the requested clearance before the hit", () => {
    const camera = clampCameraAgainstObstacle(cat, desired, 1.2, 0.2);
    expect(camera.x).toBe(3);
    expect(camera.y).toBeCloseTo(-1.4);
    expect(camera.z).toBeCloseTo(5.8);
    expect(1.2 - Math.hypot(camera.y - cat.y, camera.z - cat.z)).toBeCloseTo(0.2);
  });

  it("handles a clear ray, a hit inside the clearance, and a zero-length boom", () => {
    expect(clampCameraAgainstObstacle(cat, desired, null, 0.2)).toEqual(desired);
    expect(clampCameraAgainstObstacle(cat, desired, 3, 0.2)).toEqual(desired);
    expect(clampCameraAgainstObstacle(cat, desired, 0.1, 0.2)).toEqual(cat);
    expect(clampCameraAgainstObstacle(cat, cat, 0, 0.2)).toEqual(cat);
  });
});
