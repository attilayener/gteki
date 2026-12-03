// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";
import { expect, it, vi } from "vitest";
import type { BuildScene, SceneContext } from "@gteki/scene-api";
import { Explorer } from "./explorer.ts";

it("forwards live cat feet and camera through the explorer's Ikebukuro preview frame update", async () => {
  const update = vi.fn();
  const passthrough = (ctx: SceneContext, build: BuildScene) => build(ctx);
  // Leave the station's public preview wrapper in place and replace the geometry builders.
  vi.doMock("../../../../stations/ikebukuro/scene/scene.ts", () => ({ buildScene: () => ({ root: new THREE.Group(), update }) }));
  vi.doMock("../../../../stations/ikebukuro/scene/depato/pilot.ts", () => ({ buildPilotScene: passthrough }));
  vi.doMock("../../../../stations/ikebukuro/scene/sunshine.ts", () => ({ buildSunshineScene: passthrough }));
  vi.doMock("../../../../stations/ikebukuro/scene/rail.ts", () => ({ buildRailScene: passthrough }));
  try {
    const { buildScene } = await import("../../../../stations/ikebukuro/gteki/scene.ts");
    for (const quality of ["high", "low"] as const) {
      const stationScene = await buildScene({ THREE, previewNext: true, quality } as SceneContext);
      const noop = () => {};
      const frame = Object.assign(Object.create(Explorer.prototype) as { step(dt: number, t: number): void }, {
        stationScene, quality, previewNext: true, catAvatar: true, mode: "walk", arrivalBeaconTime: null,
        routeGroup: new THREE.Group(), routeStairCat: new THREE.Vector4(), camera: new THREE.PerspectiveCamera(),
        pos: new THREE.Vector3(4, 2, -3), lastAvatarPos: new THREE.Vector3(), avatar: new THREE.Group(),
        yaw: 0, bodyYaw: 0, pawShadows: [], interactionController: { state: { phase: "idle" } },
        cameraCut: { update: noop }, stepWalk: noop, placeCamera: noop, updateGreyboxLegend: noop,
        updateStreetProbe: noop, classify: noop, updateZone: noop, street: { update: noop }, streetProbe: {},
        updateMinimapYield: noop, stepCatTap: noop, stepPaws: noop, updateShadows: noop,
      });
      for (let tick = 1; tick <= 2; tick++) {
        frame.pos.x += 1;
        frame.camera.position.copy(frame.pos).addScalar(1);
        frame.step(1 / 60, tick / 60);
        expect(update).toHaveBeenLastCalledWith(1 / 60, tick / 60, frame.camera, frame.pos);
      }
    }
  } finally {
    vi.doUnmock("../../../../stations/ikebukuro/scene/scene.ts");
    vi.doUnmock("../../../../stations/ikebukuro/scene/depato/pilot.ts");
    vi.doUnmock("../../../../stations/ikebukuro/scene/sunshine.ts");
    vi.doUnmock("../../../../stations/ikebukuro/scene/rail.ts");
  }
});
