// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import * as THREE from "three";
import { expect, it } from "vitest";
import { enuToRenderer } from "../../../../packages/geo/src/index.ts";
import graph from "../../gteki/graph.json";
import pois from "../../gteki/pois.json";
import manifest from "../../gteki/station.json";
import tenants from "../../gteki/tenants.json";
import { buildDepatoInterior } from "./interior.ts";
import { depatoFrontages } from "./layout.ts";
import { ikebukuroDepatoLayouts, previewBundle } from "./pilot.ts";

it("dresses the PARCO Main B1 arrival within the phone budget and clears public nodes", () => {
  const station = parseStationFiles(manifest, graph, pois, tenants);
  if (!station.ok) throw new Error("Ikebukuro station files failed validation");
  const bundle = previewBundle(station.bundle);
  const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
  const plan = ikebukuroDepatoLayouts().find(layout => layout.input.store.id === "ikebukuro-parco")!;
  const { root, setAvatar, update, colliders, dispose } = buildDepatoInterior(ctx, plan);
  const camera = new THREE.PerspectiveCamera();
  const pose = { x: 70.7, y: 28.45, z: -111.45 };
  try {
    setAvatar(pose);
    update(camera);
    let triangles = 0, draws = 0;
    root.traverseVisible(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const geometry = object.geometry;
      triangles += (geometry.index?.count ?? geometry.getAttribute("position").count) / 3 *
        (object instanceof THREE.InstancedMesh ? object.count : 1);
      draws += 1;
    });
    console.info(`PARCO Main B1 arrival: ${triangles} triangles / ${draws} draws`);
    expect(triangles).toBeGreaterThan(0);
    expect(triangles).toBeLessThanOrEqual(32_000);
    expect(draws).toBeLessThanOrEqual(26);

    // At each public node, check the built solids above foot level on all three modeled plates.
    const ray = new THREE.Raycaster(undefined, new THREE.Vector3(0, -1, 0), 0, 2.45);
    const publicNodes = bundle.nodes.filter(node =>
      station.bundle.nodes.some(original => original.id === node.id) || node.id.startsWith("depato-ikebukuro-parco-"));
    for (const { id, position } of publicNodes) {
      if (position.z == null || !plan.floors.some(floor => Math.abs(plan.height(floor.level) - position.z!) < 1)) continue;
      ray.ray.origin.set(position.x, position.z + 2.5, -position.y);
      expect(ray.intersectObjects(colliders, false), id).toHaveLength(0);
    }

    const b1 = plan.floors.find(floor => floor.level === "B1")!;
    const { counters } = depatoFrontages(plan, b1, bundle, plan.counters);
    const endSigns: number[] = [];
    root.traverseVisible(object => {
      if (object.name === "retail-tenant-signs-B1" && object.getObjectByName("retail-tenant-end-signs-B1")) {
        endSigns.push(...object.userData.listings);
      }
    });
    const arrival = counters.filter(bay => bay.listing !== undefined && Math.hypot(bay.x - pose.x, bay.z - pose.z) < 15);
    expect(arrival.filter(bay => bay.kind && endSigns.includes(bay.listing!))
      .map(bay => [b1.tenants[bay.listing!]!.en, bay.kind])).toEqual([
      ["SNIDEL", "boutique"],
      ["Samantha Vega", "accessories"],
    ]);
  } finally {
    dispose();
  }
});
