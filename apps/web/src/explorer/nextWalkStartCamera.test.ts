// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";
import { expect, it } from "vitest";
import { Explorer } from "./explorer.ts";
import { CAT_SCALE, NO_SLOPE } from "./followCamera.ts";
import { DEFAULT_GUIDE_TIER, pacedDistance, type PaceSpan } from "./guidePace.ts";
import { boxCorners } from "./overviewFraming.ts";
import { cumulativeLengths, samplePolyline } from "./walker.ts";

// Exit 1 route prefix and the avatar's local AABB at the five checkpoints,
// measured on the J10 m2 replay at 1fae0658d (2026-12-04 JST).
const pts = [
  [-59.9, 0, -211.96], [-59.87, .01, -211.69], [-59.87, .01, -211.66],
  [-59.87, .01, -211.65], [-59.85, -.11, -211.42], [-59.8, -.36, -210.96],
  [-59.73, -.36, -210.23], [-59.7, -.54, -209.96], [-59.68, -.72, -209.69],
  [-59.65, -.90, -209.43], [-59.63, -1.08, -209.16], [-59.6, -1.26, -208.89],
].map(([x, y, z]) => new THREE.Vector3(x, y, z));
const cum = cumulativeLengths(pts);
const spans: PaceSpan[] = cum.slice(1).map((toS, i) => ({
  fromS: cum[i]!, toS, mode: "stairs", maxMps: .9, scales: true,
}));
const exitNode = "n:a06f3d191885497bac197b666c4daef9";
const boundsAtFrame = new Map([
  [0, [-.332, 0, -.333, .332, .345, .333]],
  [30, [-.325, -.037, -.330, .325, .380, .369]],
  [60, [-.330, -.142, -.330, .330, .453, .449]],
  [120, [-.328, -.008, -.333, .328, .353, .340]],
  [180, [-.330, -.162, -.330, .330, .462, .460]],
]);

it.each([
  { device: "desktop", aspect: 1440 / 900, opening: CAT_SCALE.opening.desktop },
  { device: "phone", aspect: 412 / 839, opening: CAT_SCALE.opening.phone },
])("keeps the cat clear and within one third of the $device frame after Walk", ({ aspect, opening }) => {
  const guide = { pts, cum, spans, s: 0, routeNodes: [exitNode] };
  const camera = new THREE.PerspectiveCamera(opening.fov, aspect, .05, 100);
  const explorer = Object.assign(Object.create(Explorer.prototype) as Explorer, {
    camera, guide, pos: pts[0]!.clone(), ray: new THREE.Raycaster(),
    previewNext: true, catAvatar: true, firstPerson: false, mode: "guide",
    openingState: "ended", openingOrigin: "poi:exit:1", arrivalState: "waiting",
    station: { key: "shinjuku", bundle: { pois: [{ id: "poi:exit:1", connectorNodeIds: [exitNode] }] } },
    qaCamera: {}, stairsFraming: { progress: 0, weight: 0 },
    slope: NO_SLOPE, slopeY: 0, descentDrop: 0,
    escalatorProgress: 0, escalatorAxis: new THREE.Vector3(),
    camDistance: CAT_SCALE.distance, pitch: CAT_SCALE.pitch,
    cameraTargets: [], cameraSides: new Set(), cameraFade: 1,
    avatar: new THREE.Group(), catVerbPhone: { matches: aspect < 1 },
  });
  const cameraDriver = explorer as unknown as {
    pos: THREE.Vector3;
    yaw: number;
    placeCamera(dt: number, snap: boolean): void;
  };
  for (let frame = 0; frame <= 180; frame++) {
    const dt = frame === 0 ? 0 : 1 / 60;
    guide.s += pacedDistance(guide.s, dt, DEFAULT_GUIDE_TIER, spans);
    const { x, y, z, tx, tz } = samplePolyline(pts, cum, guide.s);
    cameraDriver.pos.set(x, y, z);
    cameraDriver.yaw = Math.atan2(-tx, -tz);
    cameraDriver.placeCamera(dt, frame === 0);
    const local = boundsAtFrame.get(frame);
    if (!local) continue;

    const box = new THREE.Box3(new THREE.Vector3().fromArray(local), new THREE.Vector3().fromArray(local, 3))
      .translate(explorer["pos"]);
    const time = `at ${frame / 60} s`;
    expect.soft(box.distanceToPoint(camera.position), time).toBeGreaterThan(.08);
    camera.updateMatrixWorld();
    const corners = boxCorners(box).map((p) => p.project(camera));
    const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const area = (maxX - minX) * (maxY - minY);
    const share = area / 4;
    expect.soft(share, time).toBeLessThanOrEqual(1 / 3);

    const centre = box.getCenter(new THREE.Vector3()).applyMatrix4(camera.matrixWorldInverse);
    expect.soft(centre.z, `cat is in front of the camera ${time}`).toBeLessThan(0);
    expect.soft(Math.abs((minX + maxX) / 2), `projected centre x ${time}`).toBeLessThanOrEqual(1);
    expect.soft(Math.abs((minY + maxY) / 2), `projected centre y ${time}`).toBeLessThanOrEqual(1);
    const visibleWidth = Math.max(0, Math.min(1, maxX) - Math.max(-1, minX));
    const visibleHeight = Math.max(0, Math.min(1, maxY) - Math.max(-1, minY));
    expect.soft(visibleWidth * visibleHeight / area, `on-screen share ${time}`).toBeGreaterThanOrEqual(0.8);
  }
});
