import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { describe, expect, it, vi } from "vitest";
import { WALKER_BODY, WALKER_SPEED } from "@gteki/scene-api";
import { clearWalkElevation, Explorer } from "./explorer.ts";
import { CAT_SCALE, FOLLOW, FOLLOW_CAT_NEXT, escalatorPose, NO_SLOPE, SLOPE, descentAimDrop, followPose, type CameraHold } from "./followCamera.ts";
import { guideEscalatorHeight, guidePaceSpans, type PaceSpan } from "./guidePace.ts";
import { samplePolyline } from "./walker.ts";
import type { IdentityBoard } from "./identityBoards.ts";
import { explorerTargets } from "./raycast.ts";
import { loadGlbAvatar } from "./avatarGlb.ts";
import { CAT_AVATAR_HEIGHT_M } from "./avatarSelection.ts";

/** Exercise the real camera wiring with CPU raycasts; no renderer or browser is constructed. */
function cameraStand() {
  const pos = new THREE.Vector3();
  const avatar = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.5, 0.7));
  avatar.position.y = 0.25;
  const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 2000);
  const pose = followPose(new THREE.Vector3(0, 1.62, 0), 0, -0.12);
  camera.position.copy(pose.pivot).addScaledVector(pose.back, FOLLOW.defaultDistance);
  const state = {
    stairsFraming: { progress: 0, weight: 0 }, stairsLens: false, previewNext: false, escalatorProgress: 0, escalatorWeight: 0, escalatorAxis: new THREE.Vector3(0, 0, -1),
    pos, avatar, camera, slope: { ...NO_SLOPE }, slopeY: 0, firstPerson: false, mode: "walk",
    yaw: 0, guideYawRate: 0, pitch: -0.12, camDistance: FOLLOW.defaultDistance as number, boomRaise: 0, bodyRaiseHold: { seconds: 0, target: 0 },
    cameraTargets: [] as THREE.Object3D[], cameraSides: new Set<THREE.Object3D>(), blockerTargets: new Set<THREE.Object3D>(),
    ray: new THREE.Raycaster(), reducedMotion: false, squeezed: false,
    setFov: vi.fn(), avatarRig: { root: new THREE.Group(), setFade: vi.fn() },
    composer: { settings: { reflections: true }, setAvatarFade: vi.fn() },
    qaCamera: {} as CameraHold, qaCameraSnap: false, qaAvatarFade: null as number | null,
    boomActual: 0, cameraFade: 1, descentDrop: 0, fadeStale: false,
    guide: null as { s: number; spans: readonly PaceSpan[] } | null,
    // The station has no identity boards here, so guide starts never reframe the look.
    identityBoards: [] as IdentityBoard[], identityPlaced: false,
  };
  return Object.assign(Object.create(Explorer.prototype) as typeof state, state);
}

const place = (state: ReturnType<typeof cameraStand>, snap = false) => {
  (Explorer.prototype as unknown as { placeCamera(this: typeof state, dt: number, snap: boolean): void })
    .placeCamera.call(state, 1 / 60, snap);
};

const setTargets = (state: ReturnType<typeof cameraStand>, targets: THREE.Object3D[]) => {
  state.cameraTargets = targets;
  state.cameraSides = new Set(targets);
};

const pocket = () => {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1.05, 32, 24), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.position.copy(followPose(new THREE.Vector3(0, 1.62, 0), 0, -0.12).pivot);
  mesh.updateMatrixWorld(true);
  return mesh;
};

describe("Explorer follow camera wiring", () => {
  it("chooses the highest full-length free-walk elevation before a blocker", () => {
    const obstacle = new THREE.Mesh(new THREE.BoxGeometry(2, 0.7, 0.2), new THREE.MeshBasicMaterial());
    obstacle.position.set(0, 0.6, 1);
    obstacle.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(), 0, 2.4);
    const clear = (angle: number) => {
      ray.set(new THREE.Vector3(), new THREE.Vector3(0, Math.sin(angle), Math.cos(angle)));
      return ray.intersectObject(obstacle).length === 0;
    };
    const elevation = clearWalkElevation(0, 0.6, clear);
    expect(elevation).toBeGreaterThan(0);
    expect(elevation).toBeLessThan(0.6);
    expect(clear(elevation)).toBe(true);
    expect(clear(elevation + 1e-5)).toBe(false);
  });
  it("keeps modelled stair supports underfoot while the visible stairs block the camera", () => {
    const support = new THREE.Mesh(new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ visible: false }));
    support.userData.gtekiStairWalkSupport = true;
    support.userData.gteki_role = "walkable";
    const floor = new THREE.Mesh(support.geometry, support.material);
    const stairs = new THREE.Mesh(new THREE.BoxGeometry(10, 0.2, 10), new THREE.MeshBasicMaterial());
    stairs.position.y = -0.1;
    stairs.userData.gtekiCameraTargetOnly = true;
    stairs.updateMatrixWorld(true);
    const targets = explorerTargets([support, floor], [], [stairs, support]);
    expect(targets.ground).toContain(support);
    expect(targets.sky).toContain(support);
    expect(targets.camera).toEqual([floor, stairs]);
    expect(targets.blockers.has(support)).toBe(false);
    expect(support.userData.gteki_role).toBe("walkable");
    const state = cameraStand();
    state.cameraTargets = targets.camera;
    state.cameraSides = new Set(targets.camera);
    place(state, true);
    expect(state.camera.position.y).toBeGreaterThanOrEqual(0);
  });
  it.each(["flat", "stairs", "default escalator", "next escalator"])("checks body casts on %s", (mode) => {
    const state = Object.assign(cameraStand(), { catAvatar: true, previewNext: mode === "next escalator", escalatorProgress: mode === "next escalator" ? 1 : 0 });
    if (mode === "stairs" || mode === "default escalator") {
      state.mode = "guide";
      state.guide = { s: 1, spans: [{ fromS: 0, toS: 10, maxMps: 0.9, scales: true, mode: mode === "stairs" ? "stairs" : "escalator" }] };
      Object.assign(state.guide, { pts: [new THREE.Vector3(), new THREE.Vector3(0, -4, -20)], cum: [0, Math.sqrt(416)] });
    }
    const target = new THREE.Mesh(new THREE.PlaneGeometry(1, 1));
    target.position.set(100, 100, 100);
    target.updateMatrixWorld(true);
    setTargets(state, [target]);
    const casts = vi.spyOn(state.ray, "set");
    place(state);
    // The preview sweeps the centre and bottom of the lens. Default stairs also select a pitch.
    expect(casts).toHaveBeenCalledTimes(mode === "next escalator" ? 2 : mode === "stairs" ? 7 : 4);
    if (mode === "next escalator") expect(state.escalatorWeight).toBeGreaterThan(0);
  });
  it.each([false, true].flatMap((floor) => [
    { motion: "walk", speed: 1.4, turn: 0, floor },
    { motion: "run", speed: WALKER_SPEED.runMps, turn: 0, floor },
    { motion: "walk with steady yaw", speed: 1.4, turn: 0.3, floor },
  ]))("keeps the boom steady for 10 seconds of $motion with floor=$floor", ({ speed, turn, floor, motion }) => {
    const state = cameraStand();
    if (floor) {
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial());
      ground.position.y = -0.01;
      ground.updateMatrixWorld(true);
      setTargets(state, [ground]);
    }
    place(state, true);
    const steady: number[] = [];
    for (let frame = 1; frame <= 600; frame++) {
      state.yaw += turn / 60;
      state.pos.x -= Math.sin(state.yaw) * speed / 60;
      state.pos.z -= Math.cos(state.yaw) * speed / 60;
      place(state);
      // Check every frame, including startup: locomotion must never accumulate boom length.
      expect(state.boomActual).toBeLessThanOrEqual(FOLLOW.defaultDistance + 1e-9);
      expect(Math.abs(state.boomActual - FOLLOW.defaultDistance)).toBeLessThan(0.05);
      if (frame >= 120) steady.push(state.boomActual);
    }
    expect(Math.max(...steady) - Math.min(...steady)).toBeLessThan(0.001);
    console.info(`${motion}, floor=${floor}: steady boom ${Math.min(...steady).toFixed(6)}..${Math.max(...steady).toFixed(6)} m; at 10 s ${state.boomActual.toFixed(6)} m`);
  });

  it("ramps the rendered avatar fade after an occluder appears and remains on its near side", () => {
    const state = cameraStand();
    place(state, true);
    setTargets(state, [pocket()]);
    const pivot = followPose(new THREE.Vector3(0, 1.62, 0), 0, -0.12).pivot;
    let distance = state.camera.position.distanceTo(pivot);
    let fade = 1;
    let rampFrames = 0;
    for (let i = 0; i < 60; i++) {
      place(state);
      const next = state.camera.position.distanceTo(pivot);
      const nextFade = state.avatarRig.setFade.mock.lastCall![0] as number;
      expect(next).toBeLessThanOrEqual(distance + 1e-9);
      expect(next).toBeLessThan(1.05 - state.camera.near);
      expect(nextFade).toBeLessThanOrEqual(fade + 1e-9);
      if (nextFade < fade - 1e-9) rampFrames++;
      expect(state.composer.setAvatarFade.mock.lastCall![1]).toBe(nextFade);
      distance = next;
      fade = nextFade;
    }
    expect(rampFrames).toBeGreaterThanOrEqual(3);
    expect(fade).toBeLessThan(1);
    expect(distance).toBeLessThanOrEqual(1.05 - FOLLOW.clearance + 1e-9);
  });

  it.each(["placement", "reduced motion"])("snaps the boom for %s", (reason) => {
    const state = cameraStand();
    setTargets(state, [pocket()]);
    state.reducedMotion = reason === "reduced motion";
    place(state, reason === "placement");
    const first = state.camera.position.clone();
    place(state);
    expect(state.camera.position.distanceTo(first)).toBeLessThan(1e-9);
  });
});

const qa = (state: ReturnType<typeof cameraStand>) => state as unknown as Explorer;
const wall = (z: number, side: THREE.Side = THREE.DoubleSide) => {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ side }));
  mesh.position.z = z;
  mesh.updateMatrixWorld(true);
  return mesh;
};

describe("Explorer wall fallback and QA controls", () => {
  it.each([THREE.FrontSide, THREE.BackSide, THREE.DoubleSide])("stays on the avatar side of a wall below the minimum, with material side %s", (side) => {
    const state = cameraStand();
    setTargets(state, [wall(0.2, side)]);
    place(state, true);
    expect(state.camera.position.z).toBeLessThanOrEqual(0.2 - state.camera.near - FOLLOW.nearEpsilon);
    expect(state.boomActual).toBeLessThan(FOLLOW.minDistance);
    expect(state.cameraFade).toBe(FOLLOW.fadeMin);
    expect(state.camera.position.toArray().every(Number.isFinite)).toBe(true);
    expect((state.cameraTargets[0] as THREE.Mesh).material).toHaveProperty("side", side);
  });

  it("checks the interpolated camera direction when yaw sweeps across a wall", () => {
    const state = cameraStand();
    setTargets(state, [wall(0.8)]);
    state.yaw = Math.PI / 2; // Solved boom is parallel to the wall; interpolated old position crosses it.
    place(state);
    expect(state.camera.position.z).toBeLessThan(0.8 - state.camera.near);
  });

  it("moves to the solved raise immediately while walking past a slab lip", () => {
    const state = cameraStand();
    const lip = new THREE.Mesh(new THREE.BoxGeometry(10, 1.97, 0.2), new THREE.MeshBasicMaterial());
    lip.position.set(0, 1.97 / 2, 0.6);
    lip.updateMatrixWorld(true);
    setTargets(state, [lip]);
    place(state);
    expect(state.boomRaise).toBeGreaterThan(0);
    expect(state.camera.position.y).toBeGreaterThan(1.97);
    expect(state.boomActual).toBeGreaterThanOrEqual(FOLLOW.comfortDistance);
  });

  it("damps a wall-clearing raise when a band still caps the boom at 0.5 m", () => {
    const state = cameraStand();
    const pose = followPose(new THREE.Vector3(0, 1.62, 0), state.yaw, state.pitch);
    const band = new THREE.Mesh(new THREE.SphereGeometry(0.8, 64, 48), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    band.position.copy(pose.pivot);
    band.userData.stairwellBandFaceStart = 0;
    band.updateMatrixWorld(true);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(10, 2.07, 0.2), new THREE.MeshBasicMaterial());
    lip.position.set(0, 2.07 / 2, 1.0);
    lip.updateMatrixWorld(true);
    state.camera.position.copy(pose.pivot).addScaledVector(pose.back, 0.5);
    state.boomActual = 0.5;
    setTargets(state, [band, lip]);
    const lerp = vi.spyOn(state.camera.position, "lerp");
    place(state);
    expect(state.boomRaise).toBeGreaterThan(0);
    expect(state.boomActual).toBeCloseTo(0.5, 2);
    expect(lerp.mock.lastCall![1]).toBeCloseTo(1 - Math.exp(-10 / 60), 12);
  });

  it("limits fade recovery when a raised boom clears a squeeze in one frame", () => {
    const state = cameraStand();
    setTargets(state, [pocket()]);
    place(state, true);
    const fade = state.cameraFade;
    expect(fade).toBeLessThan(1);
    expect(state.boomActual).toBeLessThan(FOLLOW.fadeStart);

    const lip = new THREE.Mesh(new THREE.BoxGeometry(10, 1.97, 0.2), new THREE.MeshBasicMaterial());
    lip.position.set(0, 1.97 / 2, 0.6);
    lip.updateMatrixWorld(true);
    setTargets(state, [lip]);
    place(state);
    expect(state.boomRaise).toBeGreaterThan(0);
    expect(state.boomActual).toBeGreaterThanOrEqual(FOLLOW.comfortDistance);
    expect(state.cameraFade).toBeGreaterThan(fade);
    expect(state.cameraFade - fade).toBeLessThanOrEqual(FOLLOW.fadeRecoverPerS / 60 + 1e-12);
    expect(state.avatarRig.setFade.mock.lastCall).toEqual([state.cameraFade]);
    expect(state.composer.setAvatarFade.mock.lastCall).toEqual([state.avatarRig.root, state.cameraFade]);
  });

  it.each(["placement", "reduced motion", "QA camera cut", "resuming after the overview"])("snaps fade recovery for %s", (reason) => {
    const state = cameraStand();
    setTargets(state, [pocket()]);
    place(state, true);
    expect(state.cameraFade).toBeLessThan(1);
    setTargets(state, []);
    state.reducedMotion = reason === "reduced motion";
    if (reason === "QA camera cut") qa(state).setCamera({ distance: FOLLOW.defaultDistance });
    state.fadeStale = reason === "resuming after the overview";
    place(state, reason === "placement");
    expect(state.cameraFade).toBe(1);
    expect(state.avatarRig.setFade.mock.lastCall).toEqual([1]);
    expect(state.composer.setAvatarFade.mock.lastCall).toEqual([state.avatarRig.root, 1]);
    expect(state.fadeStale).toBe(false);
  });

  it("fades immediately on entry to first person", () => {
    const state = cameraStand();
    place(state, true);
    state.firstPerson = true;
    place(state);
    expect(state.cameraFade).toBe(FOLLOW.fadeMin);
    expect(state.avatarRig.setFade.mock.lastCall).toEqual([FOLLOW.fadeMin]);
    expect(state.composer.setAvatarFade.mock.lastCall).toEqual([state.avatarRig.root, FOLLOW.fadeMin]);
  });

  it("leaves ordinary controls alone until called, holds the requested pose, then releases it", () => {
    const state = cameraStand();
    state.yaw = 0.4;
    place(state, true);
    expect(state.yaw).toBe(0.4);
    qa(state).setCamera({ yaw: 1, pitch: -0.5, distance: 2 });
    place(state);
    const held = state.camera.position.clone();
    state.yaw = -1; // Guide steering or pointer input between frames.
    state.pitch = 0.2;
    state.camDistance = 5;
    place(state);
    expect(state.camera.position.distanceTo(held)).toBeLessThan(1e-9);
    expect(qa(state).cameraInfo()).toEqual({
      lock: 0, fov: 50, far: 2000, slopeOn: false, boomWanted: 2, boomActual: 2,
      raise: 0, pitch: -0.5, yaw: 1, avatarFade: 1, reflections: true, mode: "walk",
    });
    qa(state).setCamera(null);
    state.yaw = 0.6;
    place(state);
    expect(state.yaw).toBe(0.6);
  });

  it("holds the same fade in the body and postprocessing and releases immediately", () => {
    const state = cameraStand();
    place(state, true);
    qa(state).holdAvatarFade(0.5);
    place(state);
    expect(qa(state).cameraInfo().avatarFade).toBe(0.5);
    expect(state.avatarRig.setFade.mock.lastCall).toEqual([0.5]);
    expect(state.composer.setAvatarFade.mock.lastCall).toEqual([state.avatarRig.root, 0.5]);
    qa(state).holdAvatarFade(null);
    expect(qa(state).cameraInfo().avatarFade).toBe(1);
    expect(state.avatarRig.setFade.mock.lastCall).toEqual([1]);
  });

  it("reports reflections only when the postprocessing pass is active", () => {
    const state = cameraStand();
    expect(qa(state).cameraInfo().reflections).toBe(true);
    state.composer.settings.reflections = false;
    expect(qa(state).cameraInfo().reflections).toBe(false);
    Object.assign(state, { composer: null }); // Low quality has no composer.
    expect(qa(state).cameraInfo().reflections).toBe(false);
  });
});

describe("Explorer placement snapping", () => {
  it.each([0, 9])("replaces stale boom length %s on placement and keeps it on the next frame", (stale) => {
    const state = cameraStand();
    state.boomActual = stale;
    state.pos.set(100, 5, -100);
    state.camera.position.set(-50, 20, 50);
    place(state, true);
    expect(state.boomActual).toBeCloseTo(FOLLOW.defaultDistance, 9);
    place(state);
    expect(state.boomActual).toBeCloseTo(FOLLOW.defaultDistance, 9);
  });

  it("eases the lens through a teleport placement and snaps it only for a pinned QA camera", () => {
    const state = cameraStand();
    state.setFov.mockImplementation((...args: unknown[]) => {
      (Explorer.prototype as unknown as { setFov(target: number, snap: boolean, dt: number): void })
        .setFov.apply(state, args as [number, boolean, number]);
    });
    state.camera.fov = 60; // Start guide left the overview lens.
    place(state, true);
    expect(state.camera.fov).toBeGreaterThan(50);
    expect(state.camera.fov).toBeLessThan(60);
    for (let frame = 0; frame < 120; frame++) place(state);
    expect(state.camera.fov).toBe(50);
    state.camera.fov = 60;
    qa(state).setCamera({ yaw: 0 });
    place(state);
    expect(state.camera.fov).toBe(50);
    qa(state).setCamera(null);
  });

  it("marks guide starts, seeks and restarts for the same solved camera snap", () => {
    const state = Object.assign(cameraStand(), { mode: "guide", lastAvatarPos: new THREE.Vector3(), teleported: false, bodyYaw: 0 });
    const route = [0, 2].map((x, i) => ({ x, y: 0, z: 0, zKnown: true, stepIndex: i, floorId: "b1" }));
    qa(state).startGuide(route);
    expect(state.teleported).toBe(true);
    state.teleported = false;
    qa(state).seekGuide(1);
    expect(state.teleported).toBe(true);
    expect(state.pos.x).toBe(1);
    state.camera.position.set(50, 50, 50);
    place(state, state.teleported);
    expect(state.boomActual).toBeCloseTo(FOLLOW.defaultDistance);
    state.teleported = false;
    qa(state).startGuide(route);
    expect(state.teleported).toBe(true);
    expect(state.pos.x).toBe(0);
    place(state, state.teleported);
    expect(state.boomActual).toBeCloseTo(FOLLOW.defaultDistance);
  });
});

describe("Explorer descending framing", () => {
  it.each([0.5, Math.tan(Math.PI / 6)].flatMap((grade) => [-0.12, 0.2].map((pitch) => ({ grade, pitch }))))("keeps feet above the bottom eight percent at 60 degrees, descending at grade=$grade, pitch=$pitch", ({ grade, pitch }) => {
    const state = cameraStand();
    state.pitch = pitch;
    // Run the real FOV transition as well as the camera placement, without a renderer.
    state.setFov.mockImplementation((...args: unknown[]) => {
      (Explorer.prototype as unknown as { setFov(target: number, snap: boolean, dt: number): void })
        .setFov.apply(state, args as [number, boolean, number]);
    });
    place(state, true);
    const runMps = 0.9 / Math.hypot(1, grade);
    for (let frame = 0; frame < 120; frame++) {
      state.pos.z -= runMps / 60;
      state.pos.y -= runMps * grade / 60;
      place(state);
    }
    expect(state.camera.fov).toBe(60);
    state.camera.updateMatrixWorld(true);
    const footY = state.pos.clone().project(state.camera).y;
    // Negative control: the unchanged boom with the original pure aim target. At an upward-looking
    // pitch it reproduces the reported crop; the default pitch already clears -0.84 before the fix.
    const original = state.camera.clone();
    original.lookAt(followPose(state.pos.clone().add(new THREE.Vector3(0, WALKER_BODY.eyeM, 0)), state.yaw, pitch).target);
    original.updateMatrixWorld(true);
    const beforeY = state.pos.clone().project(original).y;
    process.stdout.write(`descending grade=${grade.toFixed(6)}, pitch=${pitch}: foot NDC ${beforeY.toFixed(6)} -> ${footY.toFixed(6)}\n`);
    if (pitch > 0) expect(beforeY).toBeLessThan(-0.84);
    expect(footY).toBeGreaterThan(-0.84);
    expect(footY).toBeGreaterThan(beforeY);
  });

  it.each([0, 0.5])("preserves the pure pose on level/up-stairs at grade=%s", (grade) => {
    const state = cameraStand();
    state.reducedMotion = true; // Compare the solved pose directly, without positional damping.
    for (let frame = 0; frame < 120; frame++) {
      state.pos.z -= 0.9 / 60;
      state.pos.y += grade * 0.9 / 60;
      place(state);
      const pose = followPose(state.pos.clone().add(new THREE.Vector3(0, WALKER_BODY.eyeM, 0)), state.yaw, state.pitch);
      const expected = new THREE.PerspectiveCamera();
      expected.position.copy(pose.pivot).addScaledVector(pose.back, FOLLOW.defaultDistance);
      expected.lookAt(pose.target);
      expect(state.descentDrop).toBe(0);
      expect(state.camera.position.distanceTo(expected.position)).toBeLessThan(1e-12);
      expect(state.camera.quaternion.angleTo(expected.quaternion)).toBeLessThan(1e-7);
    }
  });

  it("eases descending aim in and out, and snaps for reduced motion and placements", () => {
    const state = cameraStand();
    place(state, true);
    for (let frame = 0; frame < 30; frame++) {
      state.pos.y -= 0.4 / 60;
      place(state);
    }
    expect(state.descentDrop).toBeGreaterThan(0);
    expect(state.descentDrop).toBeLessThan(descentAimDrop(state.slope));
    state.reducedMotion = true;
    state.pos.y -= 0.4 / 60;
    place(state);
    expect(state.descentDrop).toBe(descentAimDrop(state.slope));
    state.reducedMotion = false;
    const descending = state.descentDrop;
    for (let frame = 0; frame < 30; frame++) place(state);
    expect(state.descentDrop).toBeGreaterThan(0);
    expect(state.descentDrop).toBeLessThan(descending);
    for (let frame = 0; frame < 90; frame++) place(state);
    expect(state.descentDrop).toBe(0);
    state.descentDrop = descending;
    place(state, true);
    expect(state.descentDrop).toBe(0);
    expect(state.slope).toEqual(NO_SLOPE);
  });
});

describe("default cat stair framing", () => {
  it("keeps the cat in view below the upper landing of the second Shinjuku escalator", () => {
    // J6 default reel, s = 163.028 m: the previous tread still sits on the upper landing.
    const pts = [new THREE.Vector3(-31.93, -23.74, -151.94), new THREE.Vector3(-22.07, -42.87, -117.78)];
    const steps = [-1, 0];
    const total = pts[0]!.distanceTo(pts[1]!);
    const axis = pts[1]!.clone().sub(pts[0]!).setY(0).normalize();
    const state = Object.assign(cameraStand(), { catAvatar: true, mode: "guide", camDistance: 2.4, pitch: 0,
      station: { key: "shinjuku" }, firstEscalatorStep: -1 });
    state.camera.aspect = 1.6;
    state.yaw = Math.atan2(-axis.x, -axis.z);
    state.guide = { s: 2.418, spans: [{ fromS: 0, toS: total, mode: "escalator", maxMps: 0.75, scales: true }] };
    Object.assign(state.guide, { pts, cum: [0, total], steps });
    const sample = samplePolyline(pts, [0, total], state.guide.s);
    state.pos.set(sample.x, guideEscalatorHeight(sample, pts, steps), sample.z);
    state.avatar.scale.y = CAT_AVATAR_HEIGHT_M / 0.5;
    state.avatar.position.copy(state.pos).y += CAT_AVATAR_HEIGHT_M / 2;
    state.avatar.updateMatrixWorld(true);

    const tread = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.04, 0.35));
    tread.position.copy(pts[0]!).addScaledVector(axis, 0.65).y -= 0.02;
    tread.rotation.y = state.yaw;
    tread.updateMatrixWorld(true);
    place(state, true);

    const box = new THREE.Box3().setFromObject(state.avatar);
    const centre = box.getCenter(new THREE.Vector3());
    const points = [centre];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      points.push(new THREE.Vector3(x, y, z).lerp(centre, 0.2));
    }
    const visible = points.filter(point => {
      const toCat = point.clone().sub(state.camera.position);
      const distance = toCat.length();
      const ray = new THREE.Raycaster(state.camera.position, toCat.normalize(), 0, distance);
      return !ray.intersectObject(tread).length;
    });
    expect(visible.length).toBeGreaterThanOrEqual(5);
  });

  it.each([1.6, 412 / 839])("keeps the camera and cat sightline above the eased Shinjuku treads at aspect %s", (aspect) => {
    // Journey frames 024-029: the second descending escalator, e:ac906cd95e89401b9b11858e02f20895.
    const pts = [new THREE.Vector3(-31.93, -23.74, -151.94), new THREE.Vector3(-22.07, -42.87, -117.78)];
    const steps = [-1, 0], total = pts[0]!.distanceTo(pts[1]!);
    const state = Object.assign(cameraStand(), { catAvatar: true, mode: "guide", camDistance: 2.4, pitch: 0,
      station: { key: "shinjuku" }, firstEscalatorStep: -1 });
    state.camera.aspect = aspect;
    state.yaw = Math.atan2(-(pts[1]!.x - pts[0]!.x), -(pts[1]!.z - pts[0]!.z));
    state.guide = { s: 0, spans: [{ fromS: 0, toS: total, mode: "escalator", maxMps: 0.75, scales: true }] };
    Object.assign(state.guide, { pts, cum: [0, total], steps });
    for (const f of [0.067, 0.142, 0.217, 0.292, 0.367, 0.442]) {
      state.guide.s = f * total;
      const point = samplePolyline(pts, [0, total], state.guide.s);
      point.y = guideEscalatorHeight(point, pts, steps);
      state.pos.set(point.x, point.y, point.z);
      state.avatar.position.copy(state.pos).y += 0.25;
      state.avatar.updateMatrixWorld(true);
      place(state, true);
      const centre = state.pos.clone().add(new THREE.Vector3(0, 0.25, 0));
      for (let i = 0; i <= 20; i++) {
        const sight = centre.clone().lerp(state.camera.position, i / 20);
        const treadY = guideEscalatorHeight({ ...sight, segment: 0 }, pts, steps);
        expect(sight.y - treadY).toBeGreaterThan(state.camera.near);
      }
    }
  });

  it.each([1.6, 0.7])("keeps stair framing across a 1.5 m landing at aspect %s", (aspect) => {
    const state = Object.assign(cameraStand(), { catAvatar: true, mode: "guide", camDistance: 2.4, pitch: 0 });
    state.camera.aspect = aspect;
    // The first flight also contains a 1.2 m flat between descending segments.
    const pts = [new THREE.Vector3(), new THREE.Vector3(0, -0.5, -1), new THREE.Vector3(0, -0.5, -2.2),
      new THREE.Vector3(0, -2, -5.2), new THREE.Vector3(0, -2, -6.7), new THREE.Vector3(0, -4, -10.7)];
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + pts[i]!.distanceTo(pts[i - 1]!));
    const spans: PaceSpan[] = [1, 2, 3, 5].map(i => ({ fromS: cum[i - 1]!, toS: cum[i]!, maxMps: 0.9, scales: true, mode: "stairs" }));
    state.guide = { s: 0, spans };
    Object.assign(state.guide, { pts, cum });
    for (const s of [cum[1]! + 0.6, cum[3]! + 0.75, cum[4]! + 1]) {
      state.guide.s = s;
      const p = samplePolyline(pts, cum, s);
      state.pos.set(p.x, p.y, p.z);
      state.avatar.position.copy(state.pos).y += 0.25;
      place(state, true);
      expect(state.stairsLens).toBe(true);
      expect(state.stairsFraming.weight).toBe(1);
      expect(state.setFov.mock.lastCall?.[0]).toBe(aspect >= 1 ? 55 : 65);
      const centre = state.pos.clone().add(new THREE.Vector3(0, 0.25, 0));
      const offset = state.camera.position.clone().sub(centre);
      expect(Math.atan2(offset.y, Math.hypot(offset.x, offset.z))).toBeGreaterThanOrEqual(Math.atan(0.5) + THREE.MathUtils.degToRad(8) - 1e-7);
    }
  });

  it.each([1.6, 0.7])("uses D2 framing on guide stairs at aspect %s", (aspect) => {
    const state = Object.assign(cameraStand(), { catAvatar: true, mode: "guide", camDistance: 2.4, pitch: 0 });
    state.camera.aspect = aspect;
    state.guide = { s: 1, spans: [{ fromS: 0, toS: 10, maxMps: 0.9, scales: true, mode: "stairs" }] };
    const axis = new THREE.Vector3(0, 4, -20).normalize();
    Object.assign(state.guide, { pts: [new THREE.Vector3(), axis.clone().multiplyScalar(20)], cum: [0, 20] });
    for (let i = 0; i < 120; i++) place(state);
    const pose = followPose(new THREE.Vector3(0, 0.42, 0), 0, 0, 0.2 * Math.min(1, aspect), 0.218, 0);
    expect(state.camera.position.distanceTo(pose.pivot.clone().addScaledVector(pose.back, aspect >= 1 ? 2.25 : 2.4))).toBeLessThan(0.001);
    expect(state.camDistance).toBe(2.4);
    expect(state.setFov.mock.lastCall?.[0]).toBe(aspect >= 1 ? 55 : 65);
  });

  it("retains main's walk camera numbers and skips default body-clearance casts", () => {
    const state = Object.assign(cameraStand(), { catAvatar: true, camDistance: 2.4, pitch: 0 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2));
    floor.position.y = -0.01;
    floor.updateMatrixWorld(true);
    setTargets(state, [floor]);
    const casts = vi.spyOn(state.ray, "set");
    place(state, true);
    // Includes the final boom collision cast, with no default body-clearance casts.
    expect(casts).toHaveBeenCalledTimes(4);
    expect(state.camera.position.x).toBeCloseTo(0.2, 10);
    expect(state.camera.position.y).toBeCloseTo(0.705948529, 8);
    expect(state.camera.position.z).toBeCloseTo(2.382904412, 8);
    expect(state.camera.getWorldDirection(new THREE.Vector3()).y).toBeCloseTo(-0.03870215274656784, 10);
    expect(state.setFov.mock.lastCall?.[0]).toBe(50);
  });

  it.each([1.6, 0.7].flatMap(aspect => [0.2, 0.5, Math.tan(Math.PI / 6)].map(grade => ({ aspect, grade }))))(
    "clears descending tread nosings by slope + 8 degrees at aspect=$aspect, grade=$grade", ({ aspect, grade }) => {
      const state = Object.assign(cameraStand(), { catAvatar: true, mode: "guide", camDistance: 2.4, pitch: 0 });
      state.camera.aspect = aspect;
      state.guide = { s: 1, spans: [{ fromS: 0, toS: 10, maxMps: 0.9, scales: true, mode: "stairs" }] };
      Object.assign(state.guide, { pts: [new THREE.Vector3(), new THREE.Vector3(0, -20 * grade, -20)], cum: [0, Math.hypot(20, 20 * grade)] });
      for (let i = 0; i < 120; i++) {
        place(state);
        const offset = state.camera.position.clone().sub(new THREE.Vector3(0, 0.25, 0));
        expect(Math.atan2(offset.y, Math.hypot(offset.x, offset.z))).toBeGreaterThanOrEqual(Math.atan(grade) + THREE.MathUtils.degToRad(8) - 1e-7);
      }
      const pivot = new THREE.Vector3(0.2 * Math.min(1, aspect), 0.42, 0);
      expect(state.camera.position.distanceTo(pivot)).toBeCloseTo(aspect >= 1 ? 2.25 : 2.4, 3);
      if (aspect >= 1 && grade >= 0.5) {
        state.camera.updateMatrixWorld(true);
        const feet = (1 - state.pos.clone().project(state.camera).y) / 2;
        expect(feet).toBeGreaterThanOrEqual(0.80);
        expect(feet).toBeLessThanOrEqual(0.86);
      }
    });

  it.each([1.6, 0.7])("leaves a QA-pinned stair distance unscaled at aspect %s", (aspect) => {
    const state = Object.assign(cameraStand(), { catAvatar: true, mode: "guide", camDistance: 2.4, pitch: 0 });
    state.camera.aspect = aspect;
    state.guide = { s: 1, spans: [{ fromS: 0, toS: 10, maxMps: 0.9, scales: true, mode: "stairs" }] };
    Object.assign(state.guide, { pts: [new THREE.Vector3(), new THREE.Vector3(0, -4, -20)], cum: [0, Math.sqrt(416)] });
    place(state, true);
    qa(state).setCamera({ distance: 3 });
    place(state);
    expect(state.boomActual).toBeCloseTo(3, 10);
    expect(state.stairsLens).toBe(false);
    const pose = followPose(new THREE.Vector3(0, 0.42, 0), 0, 0, 0.2 * Math.min(1, aspect), 0.12, 0);
    expect(state.camera.position.distanceTo(pose.pivot.clone().addScaledVector(pose.back, 3))).toBeLessThan(1e-9);
  });

  it.each([1.6, 0.7])("releases descending stair aim without a one-frame snap at aspect %s", (aspect) => {
    const state = Object.assign(cameraStand(), { catAvatar: true, mode: "guide", camDistance: 2.4, pitch: 0 });
    state.camera.aspect = aspect;
    state.guide = { s: 1, spans: [{ fromS: 0, toS: 10, maxMps: 0.9, scales: true, mode: "stairs" }] };
    Object.assign(state.guide, { pts: [new THREE.Vector3(), new THREE.Vector3(0, -10, -20)], cum: [0, Math.sqrt(500)] });
    for (let i = 0; i < 120; i++) place(state);
    state.guide.s = 12.4; // The boom has cleared the stairs and its landing carry-over.
    for (let i = 0; i < 180; i++) {
      const before = state.camera.quaternion.clone();
      place(state);
      expect(THREE.MathUtils.radToDeg(before.angleTo(state.camera.quaternion))).toBeLessThanOrEqual(3);
    }
    const pose = followPose(new THREE.Vector3(0, 0.42, 0), 0, 0, 0.2 * Math.min(1, aspect), 0.12, 0);
    const expected = new THREE.PerspectiveCamera();
    expected.position.copy(pose.pivot).addScaledVector(pose.back, 2.4);
    expected.lookAt(pose.target);
    expect(state.camera.quaternion.angleTo(expected.quaternion)).toBeLessThan(1e-7);
  });

  it.each(["flat", "free walk", "escalator"])("preserves %s framing", (mode) => {
    const state = Object.assign(cameraStand(), { catAvatar: true, mode: mode === "free walk" ? "walk" : "guide", camDistance: 2.4, pitch: 0 });
    const spanMode = mode === "escalator" ? "escalator" : "walk";
    state.guide = { s: 1, spans: [{ fromS: 0, toS: 10, maxMps: 0.9, scales: true, mode: spanMode }] };
    for (let i = 0; i < 120; i++) place(state);
    const pose = followPose(new THREE.Vector3(0, 0.42, 0), 0, 0, 0.2, 0.12, 0);
    expect(state.camera.position.distanceTo(pose.pivot.clone().addScaledVector(pose.back, 2.4))).toBeLessThan(0.001);
    expect(state.setFov.mock.lastCall?.[0]).toBe(mode === "escalator" ? 60 : 50);
  });

  it.each([1.6, 0.7])("eases view direction and lens on stairs at aspect %s", (aspect) => {
    const state = Object.assign(cameraStand(), { catAvatar: true, mode: "guide", camDistance: 2.4, pitch: 0 });
    state.guide = { s: 13, spans: [{ fromS: 0, toS: 10, maxMps: 0.9, scales: true, mode: "stairs" }] };
    Object.assign(state.guide, { pts: [new THREE.Vector3(), new THREE.Vector3(0, 4, -20)], cum: [0, Math.sqrt(416)] });
    state.camera.aspect = aspect;
    const stairFov = aspect >= 1 ? 55 : 65;
    state.setFov.mockImplementation((...args: unknown[]) => {
      (Explorer.prototype as unknown as { setFov(target: number, snap: boolean, dt: number): void }).setFov.apply(state, args as [number, boolean, number]);
    });
    place(state, true);
    for (const s of [1, 13]) {
      state.guide.s = s;
      for (let i = 0; i < 180; i++) {
        const before = state.camera.quaternion.clone(), fov = state.camera.fov;
        place(state);
        expect(THREE.MathUtils.radToDeg(before.angleTo(state.camera.quaternion))).toBeLessThanOrEqual(3);
        const target = s === 1 ? stairFov : state.slope.on ? 60 : 50;
        expect(state.setFov.mock.lastCall?.[0]).toBe(target);
        expect(Math.abs(state.camera.fov - target)).toBeLessThanOrEqual(Math.abs(fov - target) + 1e-9);
        expect(state.camera.fov).toBeLessThanOrEqual(Math.max(60, stairFov));
        expect(state.stairsLens).toBe(s === 1);
      }
      expect(state.camera.fov).toBe(s === 1 ? stairFov : 50);
    }
  });
});

describe("Explorer guide stair lens", () => {
  it("uses cat-scale framing on a level preview guide", () => {
    const state = Object.assign(cameraStand(), { previewNext: true, catAvatar: true, mode: "guide", camDistance: CAT_SCALE.distance, pitch: CAT_SCALE.pitch });
    state.guide = { s: 1, spans: [{ fromS: 0, toS: 10, maxMps: 0.9, scales: true, mode: "walk" }] };
    place(state, true);
    expect(state.camera.position.y - state.pos.y).toBeCloseTo(0.33, 3);
    expect(state.camera.position.z - state.pos.z).toBeCloseTo(1.16, 3);
    expect(state.setFov.mock.lastCall?.[0]).toBe(55);
  });

  it("keeps the escalator shoulder inside a nearby right wall", () => {
    const state = Object.assign(cameraStand(), { previewNext: true, catAvatar: true, mode: "guide", lastAvatarPos: new THREE.Vector3(), teleported: false, bodyYaw: 0, pitch: 0, camDistance: CAT_SCALE.distance });
    state.camera.aspect = 1.6;
    const route = [
      { x: 0, y: 0, z: 0, zKnown: true, stepIndex: -1, floorId: "b1" },
      { x: 0, y: 10, z: -5, zKnown: true, stepIndex: 0, floorId: "b1" },
    ];
    const spans = guidePaceSpans(route, [{ mode: "escalator" }], []);
    qa(state).startGuide(route, 0, [], spans);
    state.guide!.s = 1;
    const side = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    side.rotation.y = Math.PI / 2;
    side.position.x = 0.08;
    side.updateMatrixWorld(true);
    setTargets(state, [side]);
    for (let i = 0; i < 120; i++) place(state);
    expect(qa(state).cameraInfo().lock).toBe(1);
    expect(state.camera.position.x).toBeLessThan(side.position.x);
    expect(state.squeezed).toBe(true);
  });

  it.each([false, true])("frames a descending cat escalator with previewNext=%s", (previewNext) => {
    const state = Object.assign(cameraStand(), { previewNext, catAvatar: true, mode: "guide", lastAvatarPos: new THREE.Vector3(), teleported: false, bodyYaw: 0, pitch: previewNext ? -0.5 : 0, camDistance: previewNext ? CAT_SCALE.distance : FOLLOW_CAT_NEXT.distance });
    state.camera.aspect = 1.6;
    state.camera.fov = previewNext ? 55 : 60;
    state.setFov = vi.fn((target: number, snap: boolean, dt: number) => {
      (Explorer.prototype as unknown as { setFov(target: number, snap: boolean, dt: number): void }).setFov.call(state, target, snap, dt);
    });
    const route = [
      { x: 0, y: 0, z: 0, zKnown: true, stepIndex: -1, floorId: "b1" },
      { x: 0, y: Math.sqrt(75), z: -5, zKnown: true, stepIndex: 0, floorId: "b1" },
      { x: 0, y: 20, z: -5, zKnown: true, stepIndex: 1, floorId: "b1" },
    ];
    const spans = guidePaceSpans(route, [{ mode: "escalator" }, { mode: "walk" }], []);
    qa(state).startGuide(route, 0, [], spans);
    state.guide!.s = 0.01;
    const axis = new THREE.Vector3(0, -0.5, -Math.sqrt(0.75));
    for (let i = 0; i < 120; i++) {
      state.guide!.s += 0.9 / 60;
      state.pos.addScaledVector(axis, 0.9 / 60);
      place(state);
      if (previewNext) {
        expect(state.camera.fov).toBeGreaterThanOrEqual(55);
        expect(state.camera.fov).toBeLessThanOrEqual(106);
      } else expect(state.camera.fov).toBe(60);
    }
    expect((state as unknown as Explorer).cameraInfo().lock).toBe(previewNext ? 1 : 0);
    if (previewNext) {
      expect(state.setFov.mock.lastCall?.[0]).toBe(106);
      expect(state.camera.fov).toBeGreaterThan(105);
      const offset = state.camera.position.clone().sub(state.pos);
      expect(offset.y).toBeCloseTo(0.65, 3);
      expect(offset.z).toBeGreaterThan(0);
      expect(Math.hypot(offset.x, offset.z)).toBeLessThan(CAT_SCALE.distance);
      const forward = state.camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
      expect(forward.dot(axis.clone().setY(0).normalize())).toBeGreaterThan(0.98);
    }
    state.guide!.s = spans[0]!.toS;
    const renderedPitch = () => THREE.MathUtils.radToDeg(Math.asin(state.camera.getWorldDirection(new THREE.Vector3()).y));
    for (let i = 0; i < 72; i++) {
      const before = renderedPitch();
      place(state);
      if (previewNext) expect(Math.abs(renderedPitch() - before)).toBeLessThanOrEqual(3);
    }
    expect((state as unknown as Explorer).cameraInfo().lock).toBe(0);
    if (previewNext) {
      expect(state.setFov.mock.lastCall?.[0]).toBeCloseTo(55, 1);
      expect(state.camera.position.y - state.pos.y).toBeCloseTo(0.33, 2);
      expect(state.camera.position.z - state.pos.z).toBeCloseTo(1.16, 2);
    } else expect(state.setFov.mock.lastCall?.[0]).toBe(50);
  });

  it("keeps the animated cat at walking scale after a portrait escalator ride", async () => {
    const asset = Uint8Array.from(readFileSync(new URL("../../public/avatars/cat.glb", import.meta.url)));
    // The Node runner needs the real mesh and animation, with no browser image decoding.
    const gltf = await new GLTFLoader().register(() => ({ name: "geometry-only", loadTexture: async () => new THREE.Texture() })).parseAsync(asset.buffer, "");
    const rig = await loadGlbAvatar("cat.glb", { quality: "low", heightM: CAT_AVATAR_HEIGHT_M, cat: true, loader: { loadAsync: async () => gltf } });
    const state = Object.assign(cameraStand(), {
      previewNext: true, catAvatar: true, mode: "guide", camDistance: CAT_SCALE.distance,
      escalatorProgress: 1, pitch: CAT_SCALE.pitch, avatarRig: rig, avatar: rig.root,
    });
    state.camera.aspect = 390 / 844;
    state.camera.fov = 105;
    state.setFov = vi.fn((target: number, snap: boolean, dt: number) => {
      (Explorer.prototype as unknown as { setFov(target: number, snap: boolean, dt: number): void }).setFov.call(state, target, snap, dt);
    });
    for (let i = 1; i <= 120; i++) {
      state.pos.z -= 3.4 / 60;
      state.avatar.position.copy(state.pos);
      rig.update(1 / 60, 3.4);
      place(state);
      if (i % 60 !== 0) continue;
      state.camera.updateMatrixWorld();
      state.avatar.updateMatrixWorld(true);
      const vertex = new THREE.Vector3();
      let top = -Infinity, bottom = Infinity;
      state.avatar.traverse((object) => {
        if (!(object instanceof THREE.SkinnedMesh)) return;
        object.skeleton.update();
        for (let v = 0; v < object.geometry.getAttribute("position").count; v++) {
          object.getVertexPosition(v, vertex).applyMatrix4(object.matrixWorld).project(state.camera);
          top = Math.max(top, vertex.y);
          bottom = Math.min(bottom, vertex.y);
        }
      });
      expect((top - bottom) / 2, `at ${i / 60} s`).toBeGreaterThanOrEqual(0.14);
      expect((top - bottom) / 2, `at ${i / 60} s`).toBeLessThanOrEqual(0.20);
    }
    rig.dispose();
  });

  it.each(["stairs", "escalator"] as const)("widens on shallow %s and holds across a short landing", (mode) => {
    const state = Object.assign(cameraStand(), { mode: "guide", lastAvatarPos: new THREE.Vector3(), teleported: false, bodyYaw: 0 });
    const route = [
      { x: 0, y: 0, z: 0, zKnown: true, stepIndex: -1, floorId: "b1" },
      { x: 0, y: 0.5, z: -10, zKnown: true, stepIndex: 0, floorId: "b1" },
      { x: 0, y: 0.5, z: -20, zKnown: true, stepIndex: 1, floorId: "b1" },
    ];
    const spans = guidePaceSpans(route, [{ mode }, { mode: "walk" }], []);
    qa(state).startGuide(route, 0, [], spans);
    place(state, true);
    expect(state.setFov.mock.lastCall?.[0]).toBe(60);
    for (let i = 0; i < 60; i++) {
      state.guide!.s += 0.9 / 60;
      state.pos.y += 0.045 / 60; // Far below SLOPE.enter.
      place(state);
    }
    expect(state.slope.speed).toBeLessThan(SLOPE.enter);
    expect(state.setFov.mock.lastCall?.[0]).toBe(60);
    state.guide!.s = spans[0]!.toS;
    for (let i = 0; i < SLOPE.hold * 60 - 1; i++) place(state);
    expect(state.setFov.mock.lastCall?.[0]).toBe(60);
    // Another stair flight before hold expires resets the landing timer.
    state.guide!.s = 1;
    place(state);
    state.guide!.s = spans[0]!.toS;
    for (let i = 0; i < SLOPE.hold * 60 + 1; i++) place(state);
    expect(state.setFov.mock.lastCall?.[0]).toBe(50);
  });

  it("keeps level walking at 50 even if an old guide has a stairs span", () => {
    const state = cameraStand();
    state.guide = { s: 1, spans: [{ fromS: 0, toS: 10, maxMps: 0.9, scales: true, mode: "stairs" }] };
    for (let i = 0; i < 120; i++) place(state);
    expect(state.slope.on).toBe(false);
    expect(state.setFov.mock.lastCall?.[0]).toBe(50);
  });
});


describe("guide yaw preview", () => {
  it.each([false, true])("keeps default steering and eases only with next=%s", (next) => {
    const target = 100 * Math.PI / 180;
    const state = Object.assign(cameraStand(), {
      previewNext: next, mode: "guide", arrivalState: "waiting", arrivalDestination: null,
      guideIdentityHoldS: 0, tier: "walk", events: {},
      guide: { pts: [new THREE.Vector3(), new THREE.Vector3(-10 * Math.sin(target), 0, -10 * Math.cos(target))], cum: [0, 10], steps: [0, 0], s: 0, paused: true, holding: false, stops: [], spans: [] },
      input: { consumeLook: vi.fn(() => ({ dx: 0, dy: 0, zoom: 0 })), move: () => ({ x: 0, y: 0 }) },
    });
    const step = () => (Explorer.prototype as any).stepGuide.call(state, 1 / 60);
    step();
    if (next) {
      expect(state.yaw).toBeGreaterThan(0);
      expect(state.yaw).toBeLessThan(Math.PI / 180);
      expect(state.guideYawRate).toBeGreaterThan(0);
      state.input.consumeLook.mockReturnValueOnce({ dx: 1, dy: 0, zoom: 0 });
      step();
      expect(state.guideYawRate).toBe(0);
    } else {
      expect(state.yaw).toBeCloseTo(target * (4 / 60), 12);
    }
  });
});

describe("guide arrival shot", () => {
  it.each([["active", false], ["ended", false], ["active", true]] as const)("releases and re-arms a %s shot after seeking back (immediate return: %s)", (initial, immediate) => {
    const state = Object.assign(cameraStand(), {
      previewNext: true, mode: "guide", arrivalState: initial, arrivalDestination: "poi:platform:oedo", arrivalElapsed: 1.2,
      arrivalStart: { yaw: 0, pitch: -0.12, distance: FOLLOW.defaultDistance }, guideIdentityHoldS: 0,
      guideAllStops: [], lastAvatarPos: new THREE.Vector3(), bodyYaw: 0,
      guide: { pts: [new THREE.Vector3(), new THREE.Vector3(0, 0, -10)], cum: [0, 10], steps: [0, 0], s: 10, paused: true, holding: false, stops: [], spans: [] },
      tier: "walk", events: {}, input: { consumeLook: () => ({ dx: 0, dy: 0, zoom: 0 }), move: () => ({ x: 0, y: 0 }) },
    });
    qa(state).seekGuide(1);
    expect(state.arrivalState).toBe("ended");
    if (immediate) qa(state).seekGuide(10);
    place(state);
    expect(state.arrivalElapsed).toBeLessThan(1.2);
    expect(state.arrivalState).toBe("ended");
    for (let i = 0; i < 75; i++) place(state);
    expect(state.arrivalState).toBe("waiting");
    qa(state).seekGuide(10);
    (Explorer.prototype as any).stepGuide.call(state, 1 / 60);
    expect(state.arrivalState).toBe("active");
  });

  it("hands movement the rendered shot direction", () => {
    const state = Object.assign(cameraStand(), {
      previewNext: true, mode: "guide", arrivalState: "active", arrivalDestination: "poi:platform:oedo", arrivalElapsed: 1.2,
      guideIdentityHoldS: 0, guide: {}, setMode: vi.fn(),
      input: { consumeLook: () => ({ dx: 0, dy: 0, zoom: 0 }), move: () => ({ x: 0, y: 1 }) },
    });
    const yaw = -THREE.MathUtils.degToRad(165), pitch = -0.1;
    state.camera.lookAt(new THREE.Vector3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)).add(state.camera.position));
    (Explorer.prototype as any).stepGuide.call(state, 1 / 60);
    expect(state.yaw).toBeCloseTo(yaw);
    expect(state.pitch).toBeCloseTo(pitch);
  });

  it("clears the shot when switching to overview and back to walk", () => {
    const state = Object.assign(cameraStand(), {
      mode: "guide", arrivalState: "active", arrivalDestination: "poi:platform:oedo", arrivalElapsed: 1.2,
      guideIdentityHoldS: 0, restoreZone: vi.fn(), orbit: { target: new THREE.Vector3(), enabled: false },
      avatar: { visible: true }, input: { enabled: true }, routeGroup: new THREE.Group(),
      setCameraFocus: vi.fn(), setRouteMarkersVisible: vi.fn(), street: { restore: vi.fn() },
      overviewLook: { set: vi.fn() }, events: {}, updateGreyboxLegend: vi.fn(),
    });
    (Explorer.prototype as any).setMode.call(state, "overview");
    (Explorer.prototype as any).setMode.call(state, "walk");
    expect(state.arrivalState).toBe("ended");
    expect(state.arrivalDestination).toBeNull();
    expect(state.arrivalElapsed).toBe(0);
    place(state, true);
    expect(state.setFov.mock.lastCall?.[0]).toBe(50);
  });
  it.each([[false, undefined], [true, undefined], [false, "day"]] as const)("checks one-shot arrival with next=%s and look=%s", (next, look) => {
    const state = Object.assign(cameraStand(), {
      previewNext: next, mode: "guide", arrivalState: "waiting", arrivalDestination: "poi:platform:oedo", arrivalElapsed: 0,
      station: { key: "shinjuku" }, requestedLook: look,
      guideIdentityHoldS: 0, tier: "walk", events: {},
      guide: { pts: [new THREE.Vector3(), new THREE.Vector3(0, 0, -1)], cum: [0, 1], steps: [0, 0], s: 1, paused: true, holding: false, stops: [], spans: [] },
      input: { consumeLook: vi.fn(() => ({ dx: 0, dy: 0, zoom: 0 })), move: vi.fn(() => ({ x: 0, y: 0, run: false })) },
    });
    const step = () => (Explorer.prototype as any).stepGuide.call(state, 1 / 60);
    step();
    expect(state.arrivalState).toBe(next || look ? "active" : "waiting");
    if (next || look) {
      state.input.consumeLook.mockReturnValueOnce({ dx: 1, dy: 0, zoom: 0 });
      step();
      expect(state.arrivalState).toBe("ended");
      for (let i = 0; i < 75; i++) place(state);
      expect(state.arrivalState).toBe("ended");
      step();
      expect(state.arrivalState).toBe("ended");
    }
  });
});
