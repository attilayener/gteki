import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createRouter, DEFAULT_PROFILE, describeRoute, routeBetween, routePolyline } from "@gteki/navigation";
import { parseStationFiles } from "@gteki/schema";
import shinjukuGraph from "../../../../stations/shinjuku/gteki/graph.json";
import shinjukuPois from "../../../../stations/shinjuku/gteki/pois.json";
import shinjukuStation from "../../../../stations/shinjuku/gteki/station.json";
import { navmeshPaths, previewBundle } from "../../../../stations/shinjuku/gteki/scene.ts";
import { buildCrowd } from "../../../../stations/ikebukuro/scene/crowd.ts";
import { Explorer } from "./explorer.ts";
import { guidePaceSpans } from "./guidePace.ts";
import { castAll } from "./raycast.ts";
import { angleDelta, cumulativeLengths } from "./walker.ts";
import { applyEscalatorCombPose, CAT_SCALE, escalatorCombEase } from "./followCamera.ts";
import { GUIDE_YAW, steerYaw, FOLLOW_CAT_NEXT, ESCALATOR_SHOT, escalatorPose, followLens, stepEscalatorLock, guideSignInView, CAT_RAISE_AIM, DESCENT, FOLLOW, FOV, NO_SLOPE, SLOPE, aimAtRaisedCat, cameraGateConstraint, approachBoom, approachFov, avatarFade, catShoulder, boomSqueezed, clampDistance, descentAimDrop, fadeHold, constrainedPitch, easeRaise, followBoom, followDistance, followPose, patchCameraHold, raisedBack, solveRaisedBoom, stepAvatarFade, stepSlope, targetFov, viewDirection } from "./followCamera.ts";

describe("guided yaw easing (#1331)", () => {
  const degrees = (radians: number) => radians * 180 / Math.PI;

  it.each([100, 120])("eases a %s degree corner within the frame and settling limits", (turn) => {
    for (const hz of [60, 30, 20]) {
      const dt = 1 / hz;
      const target = turn * Math.PI / 180;
      let state = { yaw: 0, rate: 0 };
      let peak = 0;
      let first = 0;
      let overshoot = 0;
      let errorAtDeadline = 0;
      for (let frame = 1; frame <= 3 * hz; frame++) {
        const next = steerYaw(state.yaw, state.rate, target, dt);
        const move = Math.abs(degrees(next.yaw - state.yaw));
        peak = Math.max(peak, move);
        if (frame === 1) first = move;
        overshoot = Math.max(overshoot, degrees(next.yaw - target));
        expect(move).toBeLessThanOrEqual(180 * dt + 1e-9);
        expect(Math.abs(next.rate)).toBeLessThanOrEqual(GUIDE_YAW.maxRate);
        state = next;
        if (frame === Math.round(1.4 * hz)) errorAtDeadline = Math.abs(degrees(target - state.yaw));
      }
      if (hz === 60) expect(first).toBeLessThan(1);
      expect(errorAtDeadline).toBeLessThanOrEqual(2);
      expect(overshoot).toBeLessThanOrEqual(2);
      console.info(JSON.stringify({ turn, hz, first, peak, errorAt1_4s: errorAtDeadline, overshoot }));
    }
  });

  it("takes the short way across the +/-pi boundary", () => {
    for (const sign of [1, -1]) {
      const start = sign * 179 * Math.PI / 180;
      const target = -start;
      let state = { yaw: start, rate: 0 };
      for (let frame = 0; frame < 84; frame++) {
        const next = steerYaw(state.yaw, state.rate, target, 1 / 60);
        expect(sign * (next.yaw - state.yaw)).toBeGreaterThanOrEqual(0);
        state = next;
      }
      expect(Math.abs(degrees(state.yaw - start))).toBeLessThanOrEqual(2);
      expect(Math.abs(degrees(Math.atan2(Math.sin(target - state.yaw), Math.cos(target - state.yaw))))).toBeLessThan(0.1);
    }
  });
});

describe("escalator comb camera", () => {
  it("eases in and out within 1.2 s, 30°/s and the pose limits", () => {
    const camera = new THREE.PerspectiveCamera(65, 0.45);
    const feet = new THREE.Vector3();
    const origin = new THREE.Vector3(0, 1, 2);
    const angles = new THREE.Euler();
    const dt = 0.001;
    let previous = 0;
    for (let frame = -700; frame <= 700; frame++) {
      const seconds = frame * dt;
      camera.position.copy(origin);
      camera.rotation.set(0, 0, 0);
      applyEscalatorCombPose(camera, feet, escalatorCombEase(seconds), 0);
      angles.setFromQuaternion(camera.quaternion, "YXZ");
      const pitch = THREE.MathUtils.radToDeg(angles.x);
      expect(Math.abs(pitch - previous) / dt).toBeLessThanOrEqual(30 + 1e-8);
      expect(Math.abs(pitch)).toBeLessThanOrEqual(8 + 1e-8);
      expect(angles.y).toBe(0);
      expect(camera.position.z).toBeGreaterThanOrEqual(1.5);
      expect(camera.position.y).toBeLessThanOrEqual(1.3);
      expect(camera.fov).toBe(65);
      if (Math.abs(seconds) >= 0.6) {
        expect(camera.position.equals(origin)).toBe(true);
        expect(Math.abs(pitch)).toBe(0);
      }
      previous = pitch;
    }
    expect(escalatorCombEase(0)).toEqual({ shorten: 0.25, raise: 0.3, pitch: THREE.MathUtils.degToRad(-8) });
  });

  it("keeps main’s pitch at the same ride fraction outside the comb ease, even with clearance", () => {
    const axis = new THREE.Vector3(0, -0.5, -Math.sqrt(0.75));
    for (const aspect of [0.45, 1.6]) {
      const camera = new THREE.PerspectiveCamera(70, aspect);
      for (const fraction of [0.01, 0.25, 0.5, 0.75, 0.99]) {
        const feet = axis.clone().multiplyScalar(34 * fraction);
        const main = escalatorPose(feet, axis, 0.2, 1, 0, 0, aspect, camera.fov);
        camera.position.copy(main.position);
        camera.lookAt(main.target);
        const baselinePitch = Math.asin(camera.getWorldDirection(new THREE.Vector3()).y);
        const secondsFromComb = 34 / 0.5 * Math.min(fraction, 1 - fraction);
        applyEscalatorCombPose(camera, feet, escalatorCombEase(secondsFromComb), 0.3);
        const pitch = Math.asin(camera.getWorldDirection(new THREE.Vector3()).y);
        expect(pitch).toBeCloseTo(baselinePitch, 12);
      }
    }
  });
});

describe("follow camera", () => {
  it("looks down Shinjuku Exit 1's guided descent in Stray mode (#1775)", async () => {
    const parsed = parseStationFiles(shinjukuStation, shinjukuGraph, shinjukuPois);
    if (!parsed.ok) throw new Error("Shinjuku station data failed validation");
    const bundle = await previewBundle(parsed.bundle);
    const exit = bundle.pois.find((poi) => poi.id === "poi:exit:1")!;
    const platform = bundle.pois.find((poi) => poi.id === "poi:platform:oedo")!;
    const route = routeBetween(createRouter(bundle), { kind: "poi", poi: exit }, platform, DEFAULT_PROFILE);
    if (!route.ok) throw new Error(route.message);
    const nav = (await navmeshPaths())!;
    const polyline = routePolyline(bundle, route, undefined, nav.edges, nav.joins);
    const spans = guidePaceSpans(polyline, route.steps, describeRoute(bundle, route, "en", platform, exit));
    // Exit 1 has three descending flights before the B1 concourse.
    const stepIndexes = route.steps.flatMap((step, index) => step.mode === "stairs" ? [index] : []).slice(0, 3);
    expect(stepIndexes).toHaveLength(3);
    const routePoints = polyline.map((point) => new THREE.Vector3(point.x, point.z, -point.y));
    const distances = cumulativeLengths(routePoints);
    const flights = stepIndexes.map((index) => {
      const first = polyline.findIndex((point) => point.stepIndex === index) - 1;
      const last = polyline.findLastIndex((point) => point.stepIndex === index);
      const a = routePoints[first]!, b = routePoints[last]!;
      return { fromS: distances[first]!, toS: distances[last]!, heading: Math.atan2(a.x - b.x, a.z - b.z) };
    });
    const camera = new THREE.PerspectiveCamera(60, 2880 / 1800, 0.05);
    const explorer = Object.assign(Object.create(Explorer.prototype) as {
      startGuide: Explorer["startGuide"];
      stepGuide(dt: number): void;
      placeCamera(dt: number, snap?: boolean): void;
      guide: { s: number };
    }, {
      camera, pos: new THREE.Vector3(), lastAvatarPos: new THREE.Vector3(), ray: new THREE.Raycaster(),
      cameraSides: new Set(), cameraTargets: [], escalatorAxis: new THREE.Vector3(),
      catAvatar: true, previewNext: true, mode: "guide", tier: "run", qaCamera: {},
      slope: NO_SLOPE, slopeY: 0, descentDrop: 0, escalatorProgress: 0, stairsFraming: { progress: 0 },
      pitch: CAT_SCALE.pitch, camDistance: CAT_SCALE.distance, events: {},
      input: { consumeLook: () => ({ dx: 0, dy: 0, zoom: 0 }), move: () => ({ x: 0, y: 0 }) },
      ensureAudio() {}, setOpeningShot() {}, setMode() {}, frameInitialIdentity() { return false; },
      setCameraFocus() {}, applyAvatarFade() {},
    });
    // The CPU replay uses the real guide and camera solvers without rendered geometry or UI.
    explorer.startGuide(polyline, 0, [], spans, route.nodeIds, platform.id);
    explorer.placeCamera(0, true);
    const end = flights.at(-1)!.toS;
    let peak = 0;
    for (let frame = 0; frame < 60 * 60 && explorer.guide.s < end; frame++) {
      explorer.stepGuide(1 / 60);
      explorer.placeCamera(1 / 60);
      const flight = flights.find(({ fromS, toS }) => explorer.guide.s >= fromS && explorer.guide.s < toS);
      if (!flight) continue;
      const look = camera.getWorldDirection(new THREE.Vector3());
      peak = Math.max(peak, Math.abs(angleDelta(flight.heading, Math.atan2(-look.x, -look.z))));
    }
    expect(explorer.guide.s).toBeGreaterThanOrEqual(end);
    // A 30-degree bound keeps the descent near the center of the desktop view.
    expect(THREE.MathUtils.radToDeg(peak)).toBeLessThanOrEqual(30);
  });

  it("keeps the phone camera clear of commuters at Shinjuku's 74.48 m landing", () => {
    const crowd = buildCrowd(THREE, [{
      id: "e:b56c4b8d15ec46118120e3430388d9f0", from: "west", to: "east", verification: "verified",
      geometry: [{ x: -25.06, y: 179.99, z: -7.8 }, { x: -21.74, y: 181.07, z: -7.8 }],
    }], (x, y, z) => new THREE.Vector3(x, z, -y), 1, new THREE.Texture());
    const mesh = crowd.group.children[0] as THREE.InstancedMesh;
    const camera = new THREE.PerspectiveCamera(50, 393 / 727, 0.05);
    const rendered = new THREE.Vector3(-26.447, -7.094, -179.425);
    const landing = new THREE.Vector3(-24.187, -7.127, -180.160);
    const aim = new THREE.Vector3(0.9504, -0.0343, -0.3092);
    camera.position.copy(rendered);
    camera.lookAt(rendered.clone().add(aim));
    camera.updateMatrixWorld();
    mesh.onBeforeRender(null!, new THREE.Scene(), camera, mesh.geometry, mesh.material as THREE.Material, null!);

    const ray = new THREE.Raycaster(undefined, undefined, 0, 0.3);
    let nearHits = 0;
    for (let frame = 1; frame <= 180; frame++) {
      crowd.update(1 / 60, frame / 60, camera.position);
      camera.position.lerpVectors(rendered, landing, Math.min(frame / 42, 1));
      camera.lookAt(camera.position.clone().add(aim));
      camera.updateMatrixWorld();
      ray.setFromCamera(new THREE.Vector2(), camera);
      nearHits += castAll(ray, [mesh]).length;
    }
    crowd.dispose();
    expect(nearHits).toBe(0);
  });

  it("scales the cat shoulder for portrait aspect", () => {
    expect(catShoulder(0.49)).toBeCloseTo(0.098);
    expect(catShoulder(1.6)).toBeCloseTo(0.2);
  });

  it("stays under a 2.6 m ceiling at the default pitch and distance", () => {
    const head = new THREE.Vector3(0, 1.62, 0);
    const { pivot, back } = followPose(head, 0, -0.12);
    const cam = pivot.clone().addScaledVector(back, FOLLOW.defaultDistance);
    expect(cam.y).toBeLessThan(2.5);
    expect(cam.z).toBeGreaterThan(2.5); // behind a walker facing -Z
  });

  it("puts the pivot over the right shoulder for any yaw", () => {
    for (const yaw of [0, 1, -2.4]) {
      const head = new THREE.Vector3(3, 1.62, -4);
      const { pivot } = followPose(head, yaw, 0);
      const d = viewDirection(yaw, 0);
      // right = forward × up
      const right = d.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
      expect(pivot.clone().sub(head).dot(right)).toBeCloseTo(FOLLOW.shoulder, 5);
    }
  });

  it("keeps clearance before an obstruction even when the preferred minimum is blocked", () => {
    expect(clampDistance(3, null)).toBe(3);
    expect(clampDistance(3, 2)).toBeCloseTo(2 - FOLLOW.clearance);
    expect(clampDistance(3, 0.1)).toBe(0);
    expect(clampDistance(3, 0.7)).toBeCloseTo(0.4);
  });
});

describe("followBoom", () => {
  type Hit = { distance: number; cameraOnly: boolean };
  /** A horizontal slab `height` above the pivot, hit by any boom that rises. */
  const slab = (height: number, cameraOnly: boolean) => (b: THREE.Vector3): Hit[] => (b.y > 1e-9 ? [{ distance: height / b.y, cameraOnly }] : []);
  const merge = (...casts: ((b: THREE.Vector3) => Hit[])[]) => (b: THREE.Vector3) => casts.flatMap((c) => c(b)).sort((a, c) => a.distance - c.distance);
  const back = (sin: number) => new THREE.Vector3(0, sin, Math.sqrt(1 - sin * sin));
  const wanted = FOLLOW.defaultDistance;

  it("leaves a boom with no hits unchanged", () => {
    const b = back(0.3);
    const out = followBoom(wanted, b, () => []);
    expect(out.back).toBe(b);
    expect(out.distance).toBe(wanted);
  });

  it("does not lower the boom when a wall limits the camera", () => {
    const b = back(0.3);
    let calls = 0;
    const cast = (): Hit[] => {
      calls++;
      return [{ distance: 1.5, cameraOnly: false }];
    };
    const out = followBoom(wanted, b, cast);
    expect(calls).toBe(1);
    expect(out.back).toBe(b);
    expect(out.distance).toBe(followDistance(wanted, cast()));
  });

  it("ignores a blocker behind a nearer wall that already limits the camera more", () => {
    const b = back(0.3);
    const cast = () => [{ distance: 1, cameraOnly: false }, { distance: 2, cameraOnly: true }];
    const out = followBoom(wanted, b, cast);
    expect(out.back).toBe(b);
    expect(out.distance).toBe(followDistance(wanted, cast()));
  });

  it("still slides under a blocker that is the nearest hit when a wall sits just behind it (stair mouth under the street slab, #70)", () => {
    // Shinjuku 056410 facing uphill at z -1.68: street surface 0.19 m up the boom, a wall 0.31 m, both clear below 0.05.
    const b = back(0.25);
    const cast = (c: THREE.Vector3): Hit[] => c.y > 0.05
      ? [{ distance: 0.06 / c.y, cameraOnly: true }, { distance: 0.31, cameraOnly: false }].sort((p, q) => p.distance - q.distance)
      : [];
    expect(followDistance(wanted, cast(b))).toBe(0);
    const out = followBoom(wanted, b, cast);
    expect(out.distance).toBeGreaterThanOrEqual(FOLLOW.comfortDistance);
    expect(out.back.y).toBeLessThan(b.y);
  });

  it("keeps the unlowered boom when a wall limits a lowered one to no better than it (near-equal blocker and wall)", () => {
    // Blocker 3.40 m, wall 3.42 m on the nominal boom; every lowered boom meets a wall at 2.95 m (>= boomKeep * wanted).
    const b = back(0.25);
    const cast = (c: THREE.Vector3): Hit[] => c.y >= b.y - 1e-9
      ? [{ distance: 3.4, cameraOnly: true }, { distance: 3.42, cameraOnly: false }]
      : [{ distance: 2.95, cameraOnly: false }];
    const d0 = followDistance(wanted, cast(b));
    expect(2.95).toBeGreaterThanOrEqual(FOLLOW.boomKeep * wanted);
    const out = followBoom(wanted, b, cast);
    expect(out.back).toBe(b);
    expect(out.distance).toBe(d0);
  });

  it("slides under a hanging blocker instead of pulling the camera in", () => {
    const b = back(0.5);
    const cast = slab(0.6, true);
    const pulledIn = followDistance(wanted, cast(b));
    expect(pulledIn).toBeLessThan(FOLLOW.boomKeep * wanted);
    const out = followBoom(wanted, b, cast);
    expect(out.back.y).toBeLessThan(b.y);
    expect(out.distance).toBeGreaterThanOrEqual(FOLLOW.boomKeep * wanted);
    expect(out.distance).toBe(followDistance(wanted, cast(out.back)));
    expect(out.back.length()).toBeCloseTo(1, 9);
    // Same horizontal heading.
    expect(out.back.x).toBeCloseTo(0, 9);
    expect(out.back.z).toBeGreaterThan(0);
  });

  it("takes the least-lowered boom that keeps enough distance", () => {
    const b = back(0.5);
    const cast = slab(0.6, true);
    const out = followBoom(wanted, b, cast);
    // The previous (less lowered) step must not have qualified.
    const stepSin = (i: number) => b.y + ((FOLLOW.lowestBoom - b.y) * i) / FOLLOW.boomSteps;
    const i = Math.round(((b.y - out.back.y) * FOLLOW.boomSteps) / (b.y - FOLLOW.lowestBoom));
    expect(out.back.y).toBeCloseTo(stepSin(i), 9);
    if (i > 1) expect(followDistance(wanted, cast(back(stepSin(i - 1))))).toBeLessThan(FOLLOW.boomKeep * wanted);
  });

  it("never raises the boom and never goes below the lowest elevation", () => {
    for (const sin of [0.9, 0.5, 0.14, 0.0, -0.05]) {
      const seen: number[] = [];
      const b = back(sin);
      // A sealed blocker everywhere: every candidate is tried.
      followBoom(wanted, b, (c) => {
        seen.push(c.y);
        return [{ distance: 0.5, cameraOnly: true }];
      });
      for (const y of seen) {
        expect(y).toBeLessThanOrEqual(sin + 1e-9);
        expect(y).toBeGreaterThanOrEqual(FOLLOW.lowestBoom - 1e-9);
      }
      expect(seen.length).toBe(sin > FOLLOW.lowestBoom ? 1 + FOLLOW.boomSteps : 1);
      if (sin > FOLLOW.lowestBoom) expect(seen[seen.length - 1]).toBeCloseTo(FOLLOW.lowestBoom, 9);
    }
  });

  it("skips lowering for a boom already at or below the lowest elevation, and for a vertical boom", () => {
    let calls = 0;
    const cast = (): Hit[] => {
      calls++;
      return [{ distance: 0.5, cameraOnly: true }];
    };
    const low = back(FOLLOW.lowestBoom - 0.05);
    expect(followBoom(wanted, low, cast).back).toBe(low);
    const up = new THREE.Vector3(0, 1, 0);
    expect(followBoom(wanted, up, cast).back).toBe(up);
    expect(calls).toBe(2);
  });

  it("keeps the boom when no lowering gains enough", () => {
    const b = back(0.5);
    // A blocker pocket all around the pivot: every direction is stopped at the same distance.
    const out = followBoom(wanted, b, () => [{ distance: 0.5, cameraOnly: true }]);
    expect(out.back).toBe(b);
    expect(out.distance).toBe(followDistance(wanted, [{ distance: 0.5, cameraOnly: true }]));
  });

  it("falls back to the best lowered boom when none keeps the full share, if it clearly gains", () => {
    const b = back(0.5);
    // A cap right above the pivot plus a floor 0.5 m below: only a near-horizontal boom has room, and the floor
    // then limits it to ~2.2 m (short of 0.85 * wanted).
    const floor = (b2: THREE.Vector3): Hit[] => (b2.y < -1e-9 ? [{ distance: 0.5 / -b2.y, cameraOnly: false }] : []);
    const cast = merge(slab(0.02, true), floor);
    const d0 = followDistance(wanted, cast(b));
    const out = followBoom(wanted, b, cast);
    expect(out.distance).toBeGreaterThanOrEqual(d0 + FOLLOW.boomGain);
    expect(out.distance).toBe(followDistance(wanted, cast(out.back)));
    // Never reports a distance past what is clear along the chosen boom.
    for (const h of cast(out.back)) expect(out.distance).toBeLessThanOrEqual(Math.max(0, h.distance - FOLLOW.clearance) + 1e-9);
  });
});

describe("follow camera FOV", () => {
  it("narrows third person only; first person and overview keep 60", () => {
    expect(targetFov("walk", false)).toBe(FOV.follow);
    expect(targetFov("guide", false)).toBe(FOV.follow);
    expect(FOV.follow).toBe(50);
    expect(targetFov("walk", true)).toBe(60);
    expect(targetFov("guide", true)).toBe(60);
    expect(targetFov("overview", false)).toBe(60);
    expect(targetFov("overview", true)).toBe(60);
  });

  it("eases the same over one second at 30, 60 and 144 Hz", () => {
    const after = (hz: number, seconds: number) => {
      let f = 60;
      for (let i = 0; i < Math.round(hz * seconds); i++) f = approachFov(f, 50, 1 / hz);
      return f;
    };
    const at60 = after(60, 0.2);
    expect(after(30, 0.2)).toBeCloseTo(at60, 6);
    expect(after(144, 0.2)).toBeCloseTo(at60, 1);
    // One time constant covers about 63% of the way.
    expect(after(60, FOV.settle)).toBeCloseTo(50 + 10 * Math.exp(-1), 1);
  });

  it("never overshoots and lands exactly on the target", () => {
    for (const [from, to] of [[60, 50], [50, 60]] as const) {
      let f: number = from;
      for (let i = 0; i < 240; i++) {
        const next = approachFov(f, to, 1 / 60);
        expect(Math.abs(next - to)).toBeLessThanOrEqual(Math.abs(f - to));
        expect(Math.sign(next - to) * Math.sign(from - to)).toBeGreaterThanOrEqual(0);
        f = next;
      }
      expect(f).toBe(to);
    }
  });

  it("holds still for a zero or negative frame time", () => {
    expect(approachFov(55, 50, 0)).toBe(55);
    expect(approachFov(55, 50, -1)).toBe(55);
  });
});

describe("slope lens", () => {
  it("widens third person to 60 on a slope; overview is unchanged", () => {
    expect(targetFov("guide", false, true)).toBe(FOV.firstPerson);
    expect(targetFov("walk", false, true)).toBe(FOV.firstPerson);
    expect(targetFov("guide", false, false)).toBe(FOV.follow);
    expect(targetFov("overview", false, true)).toBe(FOV.overview);
  });

  it("widens third person when the boom is squeezed", () => {
    expect(targetFov("guide", false, true)).toBe(60);
  });

  const run = (state: typeof NO_SLOPE, vy: number, seconds: number, dt = 1 / 60) => {
    for (let i = 0; i < Math.round(seconds / dt); i++) state = stepSlope(state, vy * dt, dt);
    return state;
  };

  it("turns on for a climb or descent and off on level ground after the hold", () => {
    let s = run(NO_SLOPE, 0.8, 0.5);
    expect(s.on).toBe(true);
    s = run(s, -0.8, 0.5);
    expect(s.on).toBe(true);
    s = run(s, 0, SLOPE.hold * 0.5);
    expect(s.on).toBe(true);
    s = run(s, 0, 1.5);
    expect(s.on).toBe(false);
  });

  it("ignores slow drift and a single step-height blip", () => {
    expect(run(NO_SLOPE, 0.1, 5).on).toBe(false);
    const blip = stepSlope(NO_SLOPE, 0.15, 1 / 60);
    expect(stepSlope(run(NO_SLOPE, 0, 1), 0.02, 1 / 60).on).toBe(false);
  });

  it("keeps the teleport threshold above a frame of climbing", () => {
    expect(SLOPE.jump).toBeGreaterThanOrEqual(0.3);
    expect(stepSlope(NO_SLOPE, 0.05, 0.1).on).toBe(false);
    expect(run(NO_SLOPE, 0.5, 0.3).on).toBe(true);
  });

  it("does not flutter when a landing dips just under the exit speed briefly", () => {
    let s = run(NO_SLOPE, 0.8, 0.5);
    s = run(s, 0, 0.3);
    s = run(s, 0.8, 0.3);
    expect(s.on).toBe(true);
    expect(s.level).toBe(0);
  });

  it("is frame-rate independent", () => {
    const at = (hz: number) => run(NO_SLOPE, 0.5, 0.3, 1 / hz).speed;
    expect(at(30)).toBeCloseTo(at(144), 1);
  });

  it("keeps signed direction separately so reversing does not cancel the absolute-speed detector", () => {
    let s = run(NO_SLOPE, -0.4, 1);
    expect(s.velocity).toBeLessThan(-0.39);
    s = run(s, 0.4, 0.15);
    expect(s.velocity).toBeGreaterThan(0);
    expect(s.speed).toBeGreaterThan(0.39);
    expect(s.on).toBe(true);
  });

  it("recognises an explicit stair span even on a snap and keeps the ordinary landing hold", () => {
    let s = stepSlope(NO_SLOPE, 0, 0, true);
    expect(s.on).toBe(true);
    for (let frame = 0; frame < 120; frame++) s = stepSlope(s, 0.05 / 60, 1 / 60, true);
    expect(s.speed).toBeLessThan(SLOPE.enter);
    s = run(s, 0, SLOPE.hold - 1 / 60);
    expect(s.on).toBe(true);
    s = run(s, 0, 2 / 60);
    expect(s.on).toBe(false);
  });
});

describe("descent aim", () => {
  it("leaves level/upward motion and non-slope drift unchanged", () => {
    expect(descentAimDrop(NO_SLOPE)).toBe(0);
    expect(descentAimDrop({ ...NO_SLOPE, on: true, velocity: 0.5 })).toBe(0);
    expect(descentAimDrop({ ...NO_SLOPE, velocity: -0.1 })).toBe(0);
  });

  it("builds a bounded downward aim smoothly with descent speed", () => {
    let previous = 0;
    for (let speed = 0; speed <= 2; speed += 0.01) {
      const drop = descentAimDrop({ ...NO_SLOPE, on: true, velocity: -speed });
      expect(drop).toBeGreaterThanOrEqual(previous);
      expect(drop).toBeLessThanOrEqual(DESCENT.maxDrop);
      previous = drop;
    }
    expect(descentAimDrop({ ...NO_SLOPE, on: true, velocity: -0.001 })).toBeLessThan(0.001);
  });
});

describe("squeeze lens", () => {
  it("uses hysteresis around the comfortable boom distance", () => {
    expect(boomSqueezed(false, FOLLOW.comfortDistance)).toBe(false);
    expect(boomSqueezed(false, 1.59)).toBe(true);
    expect(boomSqueezed(true, 1.7)).toBe(true);
    expect(boomSqueezed(true, 1.91)).toBe(false);
    expect(boomSqueezed(false, 1.7)).toBe(false);
  });
});

describe("constrainedPitch", () => {
  type Hit = { distance: number; cameraOnly: boolean };
  const wanted = FOLLOW.defaultDistance;
  const back0 = new THREE.Vector3(0, 0.14, 1).normalize();
  /** A wall `wallAt` m behind the pivot, `wallTop` above it, and a slab `slabAt` above. Counts casts. */
  const scene = (wallAt: number, wallTop: number, slabAt: number) => {
    const calls = { n: 0 };
    const cast = (b: THREE.Vector3): Hit[] => {
      calls.n++;
      const hits: Hit[] = [];
      const flat = Math.hypot(b.x, b.z);
      const wallD = wallAt / flat;
      if (b.y * wallD < wallTop) hits.push({ distance: wallD, cameraOnly: false });
      if (b.y > 1e-9) hits.push({ distance: slabAt / b.y, cameraOnly: true });
      return hits.sort((a, c) => a.distance - c.distance);
    };
    return { cast, calls };
  };

  it("raises the boom over a wall 0.5 m behind with a slab above, reaching the comfortable distance", () => {
    const { cast, calls } = scene(0.5, 0.25, 1.9);
    const current = followDistance(wanted, cast(back0));
    expect(current).toBeLessThan(FOLLOW.comfortDistance);
    calls.n = 0;
    const raise = constrainedPitch(wanted, back0, current, cast, new THREE.Vector3());
    expect(raise).toBeGreaterThan(0);
    expect(raise).toBeLessThanOrEqual(FOLLOW.maxRaise + 1e-9);
    expect(calls.n).toBeLessThanOrEqual(FOLLOW.raiseSteps);
    const raised = raisedBack(back0, raise, new THREE.Vector3());
    expect(raised.length()).toBeCloseTo(1, 6);
    expect(followDistance(wanted, cast(raised))).toBeGreaterThanOrEqual(FOLLOW.comfortDistance);
    // the smallest step that works: the one below it does not reach
    const step = FOLLOW.maxRaise / FOLLOW.raiseSteps;
    if (raise > step + 1e-9) {
      const lower = raisedBack(back0, raise - step, new THREE.Vector3());
      expect(followDistance(wanted, cast(lower))).toBeLessThan(FOLLOW.comfortDistance);
    }
  });

  it("pulls in at stairwell bands without raising, while a wall behind still raises", () => {
    const band = { distance: 0.8, cameraOnly: false, stairwellBand: true };
    const onlyBand = solveRaisedBoom(wanted, back0, () => [band], 0, 1 / 60);
    expect(onlyBand.raise).toBe(0);
    expect(onlyBand.back.distanceTo(back0)).toBeLessThan(1e-12);
    expect(onlyBand.distance).toBeCloseTo(0.8 - FOLLOW.clearance);
    const wall = (b: THREE.Vector3) => b.y < 0.4 ? [{ distance: 1.0, cameraOnly: false }] : [];
    const withoutBand = solveRaisedBoom(wanted, back0, wall, 0, 1 / 60);
    const withBand = solveRaisedBoom(wanted, back0, (b) => [band, ...wall(b)], 0, 1 / 60);
    expect(withoutBand.raise).toBeGreaterThan(0);
    expect(withBand.raise).toBe(withoutBand.raise);
    expect(withBand.distance).toBeCloseTo(0.8 - FOLLOW.clearance);
  });

  it("leaves an open boom alone and casts no extra rays", () => {
    let n = 0;
    const cast = (): Hit[] => (n++, []);
    expect(constrainedPitch(wanted, back0, wanted, cast, new THREE.Vector3())).toBe(0);
    expect(n).toBe(0);
  });

  it("takes the best shortened raised boom when a tall wall prevents comfortable distance", () => {
    const { cast, calls } = scene(0.5, 5, 5); // a tall wall: no pitch gets over it
    const current = followDistance(wanted, cast(back0));
    calls.n = 0;
    const raise = constrainedPitch(wanted, back0, current, cast, new THREE.Vector3());
    expect(raise).toBeCloseTo(FOLLOW.maxRaise, 12);
    expect(calls.n).toBe(FOLLOW.raiseSteps);
    const distance = followDistance(wanted, cast(raisedBack(back0, raise, new THREE.Vector3())));
    expect(distance).toBeGreaterThan(current + FOLLOW.raiseGain);
    expect(distance).toBeLessThan(FOLLOW.comfortDistance);
  });

  /** Elevation raise (radians) of a candidate boom over `back0`. */
  const raiseOf = (b: THREE.Vector3) => Math.asin(b.y) - Math.asin(back0.y);
  const deg = (r: number) => (r * 180) / Math.PI;

  it("raises a comfortable boom only to the first body-clear step", () => {
    const hidden = (b: THREE.Vector3) => deg(raiseOf(b)) < 19;
    expect(deg(constrainedPitch(wanted, back0, wanted, () => [], new THREE.Vector3(), hidden))).toBeCloseTo(20);
    expect(constrainedPitch(wanted, back0, wanted, () => [], new THREE.Vector3(), () => true)).toBe(0);
  });

  it("skips a comfortable raised boom that still hides the body", () => {
    const hidden = (b: THREE.Vector3) => deg(raiseOf(b)) < 19;
    expect(deg(constrainedPitch(wanted, back0, 0.7, () => [], new THREE.Vector3(), hidden))).toBeCloseTo(20);
  });

  it("holds the body raise target after it clears, and clears the hold on snap", () => {
    const hold = { seconds: 0, target: 0 };
    const hidden = (b: THREE.Vector3) => deg(raiseOf(b)) < 19;
    const raised = solveRaisedBoom(wanted, back0, () => [], 0, 0.1, false, hidden, hold);
    const held = solveRaisedBoom(wanted, back0, () => [], raised.raise, 0.1, false, () => false, hold);
    expect(held.raise).toBeGreaterThan(raised.raise);
    expect(hold.seconds).toBeCloseTo(0.4);
    expect(solveRaisedBoom(wanted, back0, () => [], held.raise, 0.1, true, () => false, hold).raise).toBe(0);
    expect(hold.seconds).toBe(0);
  });

  it("keeps body-driven boom elevation changes below 3 degrees per 60 Hz frame, including a lip", () => {
    const hidden = (b: THREE.Vector3) => deg(raiseOf(b)) < 49;
    const lip = (b: THREE.Vector3): Hit[] => deg(raiseOf(b)) < 19 ? [{ distance: 0.8, cameraOnly: false }] : [];
    for (const cast of [() => [], lip]) {
      let raise = 0;
      let previous = back0;
      for (let frame = 0; frame < 60; frame++) {
        const solved = solveRaisedBoom(wanted, back0, cast, raise, 1 / 60, false, hidden);
        expect(solved.bodyDriven).toBe(true);
        expect(deg(solved.back.angleTo(previous))).toBeLessThanOrEqual(3);
        if (frame < 18) expect(solved.raise).toBeLessThan(FOLLOW.maxRaise);
        previous = solved.back;
        raise = solved.raise;
      }
      expect(deg(raise)).toBeCloseTo(50);
    }
  });

  it("keeps a held body target eased when a geometry lip appears", () => {
    const hold = { seconds: 0, target: 0 };
    const first = solveRaisedBoom(wanted, back0, () => [], 0, 1 / 60, false,
      (b) => deg(raiseOf(b)) < 49, hold);
    const lip = (b: THREE.Vector3): Hit[] => deg(raiseOf(b)) < 19 ? [{ distance: 0.8, cameraOnly: false }] : [];
    const held = solveRaisedBoom(wanted, back0, lip, first.raise, 1 / 60, false, () => false, hold);
    expect(held.bodyDriven).toBe(true);
    expect(deg(held.back.angleTo(first.back))).toBeLessThanOrEqual(3);
    expect(held.distance).toBeLessThan(FOLLOW.comfortDistance);
  });

  it("finds a raise that clears only at a steep angle (distance is not monotonic in the raise)", () => {
    let n = 0;
    // blocked at every middling angle, clear only in a 44-51 degree window
    const cast = (b: THREE.Vector3): Hit[] => {
      n++;
      const r = deg(raiseOf(b));
      return [{ distance: r > 44 && r < 51 ? 6 : 1.0, cameraOnly: false }];
    };
    const raise = constrainedPitch(wanted, back0, 0.74, cast, new THREE.Vector3());
    expect(deg(raise)).toBeGreaterThanOrEqual(45 - 1e-6);
    expect(deg(raise)).toBeLessThanOrEqual(50 + 1e-6);
    expect(n).toBeLessThanOrEqual(FOLLOW.raiseSteps);
  });

  it("takes the longest raised boom when none is comfortable, if it beats the unraised one", () => {
    // booms of 0.9, 1.1, 1.3 (best), 1.2, 1.0 m at 10..50 degrees; 0.7 m unraised
    const table = [0.9, 1.1, 1.3, 1.2, 1.0];
    const cast = (b: THREE.Vector3): Hit[] => {
      const step = Math.round(deg(raiseOf(b)) / 10);
      return [{ distance: table[step - 1]! + FOLLOW.clearance, cameraOnly: false }];
    };
    const raise = constrainedPitch(wanted, back0, 0.7, cast, new THREE.Vector3());
    expect(deg(raise)).toBeCloseTo(30, 6);
  });

  it("stays unraised when no raised boom beats the unraised one", () => {
    const cast = (): Hit[] => [{ distance: 0.5 + FOLLOW.clearance, cameraOnly: false }];
    expect(constrainedPitch(wanted, back0, 0.8, cast, new THREE.Vector3())).toBe(0);
  });

  it("eases the raise toward its target and snaps on request", () => {
    expect(easeRaise(0, 0.5, 0.016, true)).toBe(0.5);
    const a = easeRaise(0, 0.5, 0.016);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(0.5);
    expect(easeRaise(a, 0.5, 10)).toBe(0.5);
  });
});

describe("avatarFade", () => {
  it("is opaque from 1.0 m out, fadeMin at the closest camera distance, and never below that", () => {
    expect(avatarFade(FOLLOW.defaultDistance)).toBe(1);
    expect(avatarFade(FOLLOW.fadeStart)).toBe(1);
    expect(avatarFade(FOLLOW.minDistance)).toBeCloseTo(FOLLOW.fadeMin, 9);
    expect(avatarFade(0)).toBeCloseTo(FOLLOW.fadeMin, 9);
  });

  it("is monotonic non-decreasing with distance", () => {
    let last = -Infinity;
    for (let d = 0; d <= 4; d += 0.01) {
      const f = avatarFade(d);
      expect(f).toBeGreaterThanOrEqual(last - 1e-12);
      last = f;
    }
  });
});

describe("stepAvatarFade", () => {
  it("applies decreases immediately, including while recovering", () => {
    expect(stepAvatarFade(1, 0.479, 1 / 60)).toBe(0.479);
    const recovering = stepAvatarFade(0.479, 1, 1 / 60);
    expect(stepAvatarFade(recovering, FOLLOW.fadeMin, 1 / 60)).toBe(FOLLOW.fadeMin);
  });

  it.each([0.479, FOLLOW.fadeMin])("recovers from %s over multiple 60 Hz frames within half a second", (start) => {
    let fade = stepAvatarFade(start, 1, 1 / 60);
    expect(fade).toBeCloseTo(start + FOLLOW.fadeRecoverPerS / 60, 12);
    expect(fade).toBeLessThan(1);
    let frames = 1;
    while (fade < 1 && frames < 30) {
      const next = stepAvatarFade(fade, 1, 1 / 60);
      expect(next - fade).toBeLessThanOrEqual(FOLLOW.fadeRecoverPerS / 60 + 1e-12);
      fade = next;
      frames++;
    }
    expect(fade).toBe(1);
    expect(frames / 60).toBeCloseTo((1 - start) / FOLLOW.fadeRecoverPerS, 1);
  });

  it("snaps on request and holds a recovery while time does not advance", () => {
    expect(stepAvatarFade(0.25, 1, 1 / 60, true)).toBe(1);
    expect(stepAvatarFade(0.25, 1, 0)).toBe(0.25);
    expect(stepAvatarFade(0.25, 1, -1)).toBe(0.25);
    expect(stepAvatarFade(1, 0.25, 0)).toBe(0.25);
  });

  it.each([1 / 60, 0.5, 10])("never overshoots the target with dt=%s", (dt) => {
    expect(stepAvatarFade(0.49, 0.5, dt)).toBe(0.5);
    expect(stepAvatarFade(0.5, 0.5, dt)).toBe(0.5);
  });

  it.each([NaN, Infinity, -Infinity])("replaces a non-finite current value %s immediately", (current) => {
    expect(stepAvatarFade(current, 0.6, 1 / 60)).toBe(0.6);
  });
});

describe("solved raise after a slab squeeze", () => {
  const back = new THREE.Vector3(0, 0.14, 1).normalize();
  // A slab lip behind the walker: the shallow boom hits its edge, the steeper boom clears it.
  const cast = (b: THREE.Vector3) => b.y / b.z < 0.6 ? [{ distance: 0.8, cameraOnly: false }] : [];

  it("takes the solved raise on the first seek/restart frame, independent of the old pose", () => {
    for (const oldRaise of [0, FOLLOW.maxRaise]) {
      const solved = solveRaisedBoom(FOLLOW.defaultDistance, back, cast, oldRaise, 1 / 60, true);
      expect(solved.raise).toBeGreaterThan(0);
      expect(solved.distance).toBe(FOLLOW.defaultDistance);
      expect(solved.back.y / solved.back.z).toBeGreaterThanOrEqual(0.6);
    }
  });

  it("does not ease through the lip while walking when the solved raised boom clears it", () => {
    const solved = solveRaisedBoom(FOLLOW.defaultDistance, back, cast, 0, 1 / 60);
    expect(solved.distance).toBe(FOLLOW.defaultDistance);
    expect(solved.raise).toBeGreaterThan(0);
    expect(cast(solved.back)).toEqual([]);
    expect(solved.bodyDriven).toBe(false);
    const bodyClear = solveRaisedBoom(FOLLOW.defaultDistance, back, cast, 0, 1 / 60, false, () => false);
    expect(bodyClear.raise).toBe(solved.raise);
    expect(bodyClear.bodyDriven).toBe(false);
  });

  it("clears stale raise immediately on a seek to open space and eases it during walking", () => {
    expect(solveRaisedBoom(3, back, () => [], 0.5, 1 / 60, true).raise).toBe(0);
    const walking = solveRaisedBoom(3, back, () => [], 0.5, 1 / 60);
    expect(walking.raise).toBeGreaterThan(0);
    expect(walking.raise).toBeLessThan(0.5);
  });
});

describe("boom contraction", () => {
  it("ramps distance and fade monotonically over multiple 60 Hz frames after a sudden occluder", () => {
    const hit = 1.05;
    const target = clampDistance(FOLLOW.defaultDistance, hit);
    let distance: number = FOLLOW.defaultDistance;
    let fade = avatarFade(distance);
    let rampFrames = 0;
    for (let frame = 0; frame < 60; frame++) {
      const next = approachBoom(distance, target, hit, 0.05, 1 / 60);
      const nextFade = avatarFade(next);
      expect(next).toBeLessThanOrEqual(distance);
      expect(next).toBeLessThanOrEqual(hit - 0.05 - FOLLOW.nearEpsilon + 1e-12);
      expect(nextFade).toBeLessThanOrEqual(fade);
      if (nextFade < fade) rampFrames++;
      if (frame > 0) expect(distance - next).toBeLessThanOrEqual(FOLLOW.contractSpeed / 60 + 1e-12);
      distance = next;
      fade = nextFade;
    }
    expect(rampFrames).toBeGreaterThanOrEqual(3);
    expect(distance).toBeCloseTo(target);
    expect(fade).toBeCloseTo(avatarFade(target));
  });

  it("only cuts to the safety margin first, then contracts at the bounded speed", () => {
    const first = approachBoom(3, 0.6, 0.9, 0.05, 1 / 60);
    expect(first).toBeCloseTo(0.83);
    expect(approachBoom(first, 0.6, 0.9, 0.05, 1 / 60)).toBeCloseTo(first - FOLLOW.contractSpeed / 60);
  });

  it.each([0.98, FOLLOW.defaultDistance])("settles at full clearance even when the caller's target is %s", (target) => {
    const hit = 1.05;
    let distance = approachBoom(FOLLOW.defaultDistance, target, hit, 0.05, 1 / 60);
    expect(distance).toBeCloseTo(hit - 0.05 - FOLLOW.nearEpsilon);
    for (let frame = 1; frame <= 60; frame++) {
      const next = approachBoom(distance, target, hit, 0.05, 1 / 60);
      expect(next).toBeLessThanOrEqual(distance);
      expect(distance - next).toBeLessThanOrEqual(FOLLOW.contractSpeed / 60 + 1e-12);
      distance = next;
    }
    expect(distance).toBeCloseTo(hit - FOLLOW.clearance, 9);
    expect(hit - distance).toBeGreaterThanOrEqual(FOLLOW.clearance - 1e-9);
  });

  it("snaps for reduced motion/placements, keeps extension damping, and ignores negative time", () => {
    expect(approachBoom(3, 0.75, 1.05, 0.05, 1 / 60, true)).toBe(0.75);
    expect(approachBoom(0.7, 0.8, null, 0.05, 1 / 60)).toBe(0.8);
    expect(approachBoom(0.9, 0.7, null, 0.05, -1)).toBe(0.9);
  });

  it("is independent of frame rate while contracting inside the safety band", () => {
    const run = (hz: number) => {
      let d = 0.98;
      for (let i = 0; i < hz / 5; i++) d = approachBoom(d, 0.6, 1.05, 0.05, 1 / hz);
      return d;
    };
    expect(run(30)).toBeCloseTo(run(60), 9);
    expect(run(60)).toBeCloseTo(run(120), 9);
  });
});

describe("close wall fallback", () => {
  it("permits a closer shoulder pose with near-plane clearance when the minimum is blocked", () => {
    for (const hit of [0.1, 0.4, 0.7]) {
      const target = followDistance(3, [{ distance: hit, cameraOnly: false }]);
      const actual = approachBoom(3, target, hit, 0.05, 1 / 60, true);
      expect(actual).toBeLessThan(FOLLOW.minDistance);
      expect(actual).toBeGreaterThanOrEqual(0);
      expect(hit - actual).toBeGreaterThanOrEqual(0.05 + FOLLOW.nearEpsilon);
    }
  });

  it("bounds the boom by a larger near plane as well as the preferred clearance", () => {
    expect(approachBoom(3, 0.5, 0.8, 0.4, 1 / 60, true)).toBeCloseTo(0.38);
    expect(approachBoom(3, 0, 0.01, 0.05, 1 / 60, true)).toBe(0);
  });
});

describe("QA camera holds", () => {
  it("merges only supplied finite controls, clamps them, and releases with null", () => {
    const initial = { yaw: 1, pitch: -0.2, distance: 2 };
    expect(patchCameraHold(initial, { pitch: -0.5 })).toEqual({ ...initial, pitch: -0.5 });
    expect(initial.pitch).toBe(-0.2);
    expect(patchCameraHold(initial, { yaw: NaN, pitch: Infinity, distance: -Infinity })).toEqual(initial);
    expect(patchCameraHold({}, { yaw: 10, pitch: 9, distance: -1 })).toEqual({ yaw: 10, pitch: 0.5, distance: 0 });
    expect(patchCameraHold({}, { pitch: -9, distance: 20 })).toEqual({ pitch: -1.1, distance: 9 });
    expect(patchCameraHold(initial, null)).toEqual({});
  });

  it("allows a reproducible mid fade and releases or sanitizes invalid overrides", () => {
    expect(fadeHold(0.5)).toBe(0.5);
    expect(fadeHold(0)).toBe(0);
    expect(fadeHold(-1)).toBe(0);
    expect(fadeHold(2)).toBe(1);
    expect(fadeHold(null)).toBeNull();
    expect(fadeHold(NaN)).toBeNull();
    expect(fadeHold(Infinity)).toBeNull();
  });
});

describe("cat aim under a raised boom", () => {
  const cat = new THREE.Vector3(3, 10, -4);
  const shot = (raise: number, boom: number, aspect = 16 / 10) => {
    const pivot = new THREE.Vector3(cat.x, cat.y + 0.42, cat.z);
    const camera = new THREE.PerspectiveCamera(FOV.follow, aspect, 0.05, 400);
    camera.position.set(pivot.x, pivot.y + Math.sin(raise) * boom, pivot.z + Math.cos(raise) * boom);
    const target = new THREE.Vector3(cat.x, pivot.y, cat.z - 2.5);
    const aimed = target.clone();
    aimAtRaisedCat(aimed, camera.position, cat, raise, camera.fov, aspect);
    camera.lookAt(aimed);
    camera.updateMatrixWorld(true);
    const y = (height: number) => new THREE.Vector3(cat.x, cat.y + height, cat.z).project(camera).y;
    return { target, aimed, feet: y(0), head: y(0.34) };
  };

  it("leaves the aim alone up to the start of the range", () => {
    for (const raise of [0, CAT_RAISE_AIM.start]) {
      const { target, aimed } = shot(raise, 2.4);
      expect(aimed.equals(target)).toBe(true);
    }
  });

  it("leaves the aim alone when the feet are already in frame", () => {
    const { target, aimed } = shot(0.35, 8);
    expect(aimed.equals(target)).toBe(true);
  });

  // The spots measured on the default-cat patrol (raise, boom), where the feet projected to NDC y -1.4 to -3.1.
  it.each([[0.52, 2.4], [0.7, 1.66], [0.87, 1.93], [0.87, 0.95]])("tilts only as far as the feet need at raise %f, boom %f", (raise, boom) => {
    const { feet, head } = shot(raise, boom);
    expect(feet).toBeCloseTo(-CAT_RAISE_AIM.feetNdc, 1);
    expect(head).toBeLessThan(1);
  });

  it("holds the feet higher in portrait, clear of the phone's bottom controls", () => {
    expect(shot(0.87, 1.93, 9 / 19.5).feet).toBeCloseTo(-CAT_RAISE_AIM.feetNdcPortrait, 1);
  });
});

it("protects an upcoming overhead sign at the 15 m approach", () => {
  const avatar = new THREE.Vector3(), camera = new THREE.Vector3(0, 0, 1), forward = new THREE.Vector3(0, 0, -1);
  expect(guideSignInView(avatar, camera, forward, new THREE.Vector3(0, 2.5, -15))).toBe(true);
  expect(guideSignInView(avatar, camera, forward, new THREE.Vector3(0, 0, -18.1))).toBe(false);
  expect(guideSignInView(avatar, camera, forward, new THREE.Vector3(0, 0, 2))).toBe(false);
});


describe("D2 preview camera", () => {
  it("keeps the preview lens fixed across slopes and squeezed booms", () => {
    for (const mode of ["walk", "guide"] as const) for (const wide of [false, true]) {
      expect(followLens(mode, false, wide, true, 1.6)).toBe(55);
      expect(followLens(mode, false, wide, true, 0.46)).toBe(65);
      expect(followLens(mode, true, wide, true, 1.6)).toBe(60);
    }
    expect(followLens("overview", false, true, true, 1.6)).toBe(60);
  });

  it("frames the level cat 0.90 m high and 2.20 m behind", () => {
    const f = FOLLOW_CAT_NEXT;
    const pose = followPose(new THREE.Vector3(0, f.pivotY, 0), 0, f.pitch, f.shoulder, f.lift, f.drop);
    const camera = pose.pivot.addScaledVector(pose.back, f.distance);
    expect(camera.y).toBeCloseTo(0.90, 2);
    expect(camera.z).toBeCloseTo(2.20, 2);
  });

  it.each([-30, 30, 0])("frames a %s degree escalator", (degrees) => {
    for (const yaw of [0, -Math.PI / 2]) for (const [aspect, fov, shot] of [[1.6, 55, ESCALATOR_SHOT.desktop], [412 / 839, 65, ESCALATOR_SHOT.phone]] as const) {
      const axis = viewDirection(yaw, THREE.MathUtils.degToRad(degrees));
      const right = new THREE.Vector3(-axis.z, 0, axis.x).normalize();
      const feet = new THREE.Vector3(3, 2, 1);
      const pose = escalatorPose(feet, axis, 0.2, 1, yaw, 0, aspect, fov);
      const offset = pose.position.clone().sub(feet);
      const expected = axis.clone().multiplyScalar(-shot.boom).addScaledVector(right, 0.2).add(new THREE.Vector3(0, shot.height, 0));
      expect(offset.distanceTo(expected)).toBeLessThan(1e-6);
      const camera = new THREE.PerspectiveCamera(fov, aspect, 0.05, 2000);
      camera.position.copy(pose.position);
      camera.lookAt(pose.target);
      camera.updateMatrixWorld(true);
      expect((1 - feet.clone().project(camera).y) / 2).toBeCloseTo(shot.feet, 2);
      if (degrees === -30) {
        const farY = (1 - feet.clone().addScaledVector(axis, 30).project(camera).y) / 2;
        expect(farY).toBeGreaterThanOrEqual(aspect >= 1 ? 0.70 : 0.58);
        expect(farY).toBeLessThanOrEqual(aspect >= 1 ? 0.78 : 0.62);
      }
    }
  });

  it("enters and leaves monotonically over 0.9 s and snaps at once", () => {
    let progress = 0;
    for (const on of [true, false]) {
      let elapsed = 0;
      while (elapsed < 1.2 && progress !== Number(on)) {
        const next = stepEscalatorLock(progress, on, 1 / 60);
        expect(on ? next.progress >= progress : next.progress <= progress).toBe(true);
        progress = next.progress;
        elapsed += 1 / 60;
      }
      expect(progress).toBe(Number(on));
      expect(elapsed).toBeGreaterThanOrEqual(0.6);
      expect(elapsed).toBeLessThanOrEqual(1.2);
      expect(stepEscalatorLock(0.5, on, 0, true).weight).toBe(Number(on));
    }
  });
});


describe("authored arrival lifecycle", () => {
  it("starts once in next mode and ends on first input", async () => {
    const { arrivalShotState } = await import("./followCamera.ts");
    expect(arrivalShotState("waiting", false, "poi:platform:oedo", true, false)).toBe("waiting");
    expect(arrivalShotState("waiting", true, "poi:platform:oedo", true, false)).toBe("active");
    expect(arrivalShotState("active", true, "poi:platform:oedo", true, true)).toBe("ended");
    expect(arrivalShotState("ended", true, "poi:platform:oedo", true, false)).toBe("ended");
  });
});


describe("authored opening lifecycle", () => {
  it("holds only a known next origin and releases on guide start or input", async () => {
    const { openingShotState } = await import("./followCamera.ts");
    expect(openingShotState("waiting", false, "poi:exit:1", false, false)).toBe("waiting");
    expect(openingShotState("waiting", true, "unknown", false, false)).toBe("waiting");
    expect(openingShotState("waiting", true, "poi:exit:1", false, false)).toBe("active");
    expect(openingShotState("active", true, "poi:exit:1", true, false)).toBe("ended");
    expect(openingShotState("active", true, "poi:exit:1", false, true)).toBe("ended");
    expect(openingShotState("ended", true, "poi:exit:1", false, false)).toBe("ended");
  });
});

describe("Ikebukuro JR gate camera (#1378)", () => {
  it("clears cabinets and the near plane, frames the cat, and preserves the ordinary camera", async () => {
    const { gateCameraReplay } = await import("./test-fixtures/gateCameraReplay.ts");
    const replay = await gateCameraReplay();
    const metrics = [];
    const checks = [];
    for (const [heading, walking] of [[167, true], [167, false], [257, false], [347, true], [347, false]] as const) {
      const before = replay.run(heading, walking, true), after = replay.run(heading, walking);
      const exits = (frames: typeof after) => frames.filter((f) => f.probes.some((p) => Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || Math.abs(p.z) > 1)).length;
      metrics.push({ heading, walking, beforeIntrusions: before.filter((f) => f.inside).length,
        afterIntrusions: after.filter((f) => f.inside).length, beforeFrameExits: exits(before), afterFrameExits: exits(after),
        beforeLowY: Math.min(...before.map((f) => f.probes[0]!.y)), afterLowY: Math.min(...after.map((f) => f.probes[0]!.y)),
        afterExits: after.flatMap((f, frame) => f.probes.some((p) => Math.abs(p.y) > 1) ? [{ frame, raise: f.raise, camera: f.camera, probes: f.probes }] : []), maxRaiseDeg: Math.max(...after.map((f) => THREE.MathUtils.radToDeg(f.raise))) });
      checks.push({ heading, before, after, exits: exits(after) });
    }
    console.log("#1378 CPU before/after (2026-11-17 JST):", JSON.stringify(metrics));
    for (const { heading, before, after, exits } of checks) {
      expect(after.filter((f) => f.inside || f.nearInside), `${heading} cabinet/near-plane`).toHaveLength(0);
      expect(exits, `${heading} cat probes`).toBe(0);
      if (heading === 347) expect(after).toEqual(before);
    }
    expect(replay.run(167, false, false, true)).toEqual(replay.run(167, false, true, true));
    const fence = replay.targets.find((o) => o.userData.gteki_role === "access_fences_collider");
    expect(fence, "authored fence remains in the camera targets").toBeDefined();
    expect(metrics[0]!.beforeIntrusions).toBe(56);
    expect(metrics[0]!.beforeFrameExits).toBe(5);
    // Cabinet geometry must trigger avoidance even when ordinary casts keep the full boom.
    const aisle = replay.built.cameraGateAisles.find((g) => g.node === "g_jr_s")!;
    const localToWorld = aisle.worldToLocal.clone().invert();
    const nominal = aisle.cabinets[0]!.getCenter(new THREE.Vector3()).applyMatrix4(localToWorld);
    const back = new THREE.Vector3(0, 0, 1).transformDirection(localToWorld);
    const wanted = 2.4;
    const pivot = nominal.clone().addScaledVector(back, -wanted);
    const feet = pivot.clone().applyMatrix4(aisle.worldToLocal);
    feet.y = 0;
    feet.applyMatrix4(localToWorld);
    const gate = cameraGateConstraint([aisle], feet, pivot, nominal, pivot, .05, 60, 1024 / 640)!;
    expect(followDistance(wanted, [])).toBe(wanted);
    expect(gate.clearCandidate(back, wanted), "nominal full-length boom enters the loaded cabinet").toBe(false);
    const solved = solveRaisedBoom(wanted, back, () => [], 0, 1 / 60, false, undefined, undefined, gate);
    expect(solved.raise, "cabinet independently triggers a raise").toBeGreaterThan(0);
    expect(gate.clearCandidate(solved.back, solved.distance), "raised full-length boom clears the cabinet").toBe(true);
    replay.kit.dispose();
  }, 120_000);
});
