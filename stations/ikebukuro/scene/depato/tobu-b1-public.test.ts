// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { enuToRenderer } from "../../../../packages/geo/src/index.ts";
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import * as THREE from "three";
import { expect, it } from "vitest";
import manifest from "../../gteki/station.json";
import graph from "../../gteki/graph.json";
import pois from "../../gteki/pois.json";
import tenants from "../../gteki/tenants.json";
import { ikebukuroDepatoLayouts, previewBundle } from "./pilot.ts";
import { buildTobuInterior } from "./tobu-interior.ts";

it("shows shoppers alongside the low-quality Tobu counters on every floor", () => {
  const result = parseStationFiles(manifest, graph, pois, tenants);
  if (!result.ok) throw new Error("Ikebukuro station files failed validation");
  const plan = ikebukuroDepatoLayouts().find(layout => layout.input.store.id === "tobu-ikebukuro")!;
  const scene = buildTobuInterior({ THREE, bundle: previewBundle(result.bundle), enuToRenderer, quality: "low" } as SceneContext, plan);
  try {
    const camera = new THREE.PerspectiveCamera();
    for (const { level } of plan.floors) {
      const bank = plan.bank(level);
      scene.setAvatar({ x: bank.x, y: plan.height(level), z: bank.from - 2 });
      scene.update(camera);
      const shoppers: THREE.InstancedMesh[] = [];
      let compact = false;
      scene.root.traverseVisible(object => {
        if (!(object instanceof THREE.InstancedMesh)) return;
        if (object.parent?.name === "ikebukuro_crowd") shoppers.push(object);
        if (object.geometry instanceof THREE.CircleGeometry) compact = true;
      });
      expect(compact, level).toBe(true);
      expect(shoppers.some(mesh => mesh.count > 0), level).toBe(true);
    }
  } finally {
    scene.dispose();
  }
});
