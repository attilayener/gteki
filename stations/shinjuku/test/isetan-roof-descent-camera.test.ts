// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { enuToRenderer } from "@gteki/geo";
import type { SceneContext } from "@gteki/scene-api";
import * as THREE from "three";
import { expect, it } from "vitest";
import { catShoulder, FOLLOW, FOLLOW_CAT_NEXT, followPose, solveRaisedBoom } from "../../../apps/web/src/explorer/followCamera.ts";
import { castCamera, explorerTargets } from "../../../apps/web/src/explorer/raycast.ts";
import { buildDepatoInterior } from "../../ikebukuro/scene/depato/interior.ts";
import { loadShinjukuBundle } from "../data/bundle.ts";
import { depatoPreviewBundle, layouts } from "../scene/depato.ts";

it.each([
  { store: "main", level: "7F", stops: [[29.663, -515.031], [27.852, -510.850]] },
  { store: "mens", level: "8F", stops: [[35.485, -598.031], [32.767, -593.850], [31.520, -591.433]] },
] as const)("Isetan $store RF descent leaves the free-walk cat visible (#1698)", ({ store, level, stops }) => {
  const plan = layouts.find(l => l.input.store.id === `isetan-shinjuku-${store}`)!;
  const bundle = depatoPreviewBundle(loadShinjukuBundle().bundle);
  const blocked: string[] = [];
  const envMap = new THREE.Texture();
  for (const [quality, aspect] of [["high", 1600 / 1000], ["low", 390 / 844]] as const) {
    const interior = buildDepatoInterior({ THREE, bundle, quality, enuToRenderer } as SceneContext, plan, envMap);
    try {
      const targets = explorerTargets(interior.walkable, interior.colliders, interior.cameraBlockers);
      const sides = new Set(targets.camera);
      const ray = new THREE.Raycaster();
      const camera = new THREE.PerspectiveCamera(60, aspect);
      const rig = FOLLOW_CAT_NEXT;
      for (const [y, z] of stops) {
        // Settled free-walk rig at the recorded avatar positions, facing down the flight.
        const feet = new THREE.Vector3(plan.stair.x + 0.95, y, z);
        const head = feet.clone().setY(feet.y + rig.pivotY);
        const pose = followPose(head, -Math.PI, rig.pitch, catShoulder(aspect), rig.lift, rig.drop);
        const cast = (back: THREE.Vector3) => {
          ray.set(pose.pivot, back);
          ray.far = rig.distance + FOLLOW.clearance;
          return castCamera(ray, targets.camera, sides).map(hit => ({ distance: hit.distance, cameraOnly: targets.blockers.has(hit.object) }));
        };
        const catProbes = [0.08, 0.22, rig.pivotY].map(height => feet.clone().setY(feet.y + height));
        const rayTo = (from: THREE.Vector3, to: THREE.Vector3, margin = 0) => {
          const offset = to.clone().sub(from);
          ray.far = offset.length() - margin;
          ray.set(from, offset.normalize());
        };
        const solution = solveRaisedBoom(rig.distance, pose.back, cast, 0, 0, true, (back, distance) => {
          const from = pose.pivot.clone().addScaledVector(back, distance);
          return catProbes.filter(target => {
            rayTo(from, target, 0.05);
            return castCamera(ray, targets.camera, sides).length > 0;
          }).length >= 2;
        });
        camera.position.copy(pose.pivot).addScaledVector(solution.back, solution.distance);
        interior.setAvatar(feet);
        interior.update(camera);
        const flight = interior.root.getObjectByName(`retail-escalators-${level}`)!;
        for (const target of catProbes) {
          rayTo(camera.position, target);
          if (ray.intersectObject(flight, false).length > 0) blocked.push(`${quality} at ${z}, cat probe ${(target.y - y).toFixed(2)} m`);
        }
      }
    } finally {
      interior.dispose();
    }
  }
  envMap.dispose();
  expect(blocked).toEqual([]);
});
