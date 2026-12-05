// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { enuToRenderer } from "../../../../packages/geo/src/index.ts";
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import * as THREE from "three";
import { expect, it, vi } from "vitest";
import manifest from "../../gteki/station.json";
import graph from "../../gteki/graph.json";
import pois from "../../gteki/pois.json";
import tenants from "../../gteki/tenants.json";
import { ikebukuroDepatoLayouts, previewBundle } from "./pilot.ts";
import { buildTobuInterior } from "./tobu-interior.ts";

it("keeps Tobu B1 preview geometry off every public B1 graph node", () => {
  const station = parseStationFiles(manifest, graph, pois, tenants);
  if (!station.ok) throw new Error("Ikebukuro station files failed validation");
  const plan = ikebukuroDepatoLayouts().find(p => p.input.store.id === "tobu-ikebukuro")!;
  const ctx = { THREE, bundle: previewBundle(station.bundle), enuToRenderer, quality: "low" } as SceneContext;
  const interior = buildTobuInterior(ctx, plan);
  vi.stubGlobal("document", {
    createElement: () => ({
      getContext: () => ({
        font: "",
        measureText(text: string) { return { width: text.length * Number(this.font.match(/([\d.]+)px/)![1]) }; },
        fillRect() {},
        fillText() {},
      }),
    }),
  });
  try {
    interior.setAvatar({ x: plan.stair.x, y: plan.height("B1"), z: plan.stair.to + 2 });
    interior.update(new THREE.PerspectiveCamera());
    const floor = interior.root.getObjectByName("retail-floor-B1") as THREE.Mesh;
    const shell = interior.root.getObjectByName("retail-shell-B1") as THREE.Mesh;
    const top = plan.height("1F") - 0.01;
    const ray = new THREE.Raycaster(undefined, new THREE.Vector3(0, -1, 0), 0, top - plan.height("B1") + 0.01);
    const surfaces: [string, THREE.Mesh[]][] = [
      ["floor", [floor]],
      ["shell", [shell]],
      ["walkable", interior.walkable],
      ["collider", interior.colliders],
    ];
    const overlaps = station.bundle.nodes.filter(node => node.floorId === "b1").flatMap(node => {
      const [x, , z] = enuToRenderer({ ...node.position, z: node.position.z! });
      ray.ray.origin.set(x, top, z);
      return surfaces.filter(([, meshes]) => ray.intersectObjects(meshes, false).length)
        .map(([kind]) => `${node.id}: ${kind}`);
    });
    expect(overlaps).toEqual([]);
  } finally {
    interior.dispose();
    vi.unstubAllGlobals();
  }
});
