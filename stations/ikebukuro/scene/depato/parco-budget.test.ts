// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import * as THREE from "three";
import { expect, it } from "vitest";
import { enuToRenderer } from "../../../../packages/geo/src/index.ts";
import floorData from "../../data/depato-floors.json";
import graph from "../../gteki/graph.json";
import pois from "../../gteki/pois.json";
import manifest from "../../gteki/station.json";
import tenants from "../../gteki/tenants.json";
import { buildDepatoInterior } from "./interior.ts";
import { depatoFrontages } from "./layout.ts";
import { ikebukuroDepatoLayouts, previewBundle } from "./pilot.ts";

it("places the sourced PARCO Main tenants within the standing and riding phone budgets and clears public nodes", () => {
  const station = parseStationFiles(manifest, graph, pois, tenants);
  if (!station.ok) throw new Error("Ikebukuro station files failed validation");
  const bundle = previewBundle(station.bundle);
  const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
  const plan = ikebukuroDepatoLayouts().find(layout => layout.input.store.id === "ikebukuro-parco")!;
  const { root, setAvatar, update, colliders, dispose } = buildDepatoInterior(ctx, plan);
  const camera = new THREE.PerspectiveCamera();
  const pose = { x: 70.7, y: 28.45, z: -111.45 };
  const source = floorData.stores.find(store => store.id === "ikebukuro-parco")!;
  const { x, from, to } = plan.stair;
  try {
    for (const [level, next] of [["B2", "B1"], ["B1", "1F"], ["1F", undefined]] as const) {
      const height = plan.height(level);
      for (const riding of next ? [false, true] : [false]) {
        const state = riding ? `${level} to ${next} ride` : `${level} standing`;
        setAvatar(riding ? { x: x - 0.95, y: (height + plan.height(next!)) / 2, z: (from + to) / 2 } :
          level === "B1" ? pose : { x: x - 4, y: height, z: to + 2 });
        update(camera);
        let triangles = 0, draws = 0;
        const listings: number[] = [];
        root.traverseVisible(object => {
          if (!(object instanceof THREE.Mesh)) return;
          const geometry = object.geometry;
          triangles += (geometry.index?.count ?? geometry.getAttribute("position").count) / 3 *
            (object instanceof THREE.InstancedMesh ? object.count : 1);
          draws += 1;
          if (object.name === `retail-tenant-signs-${level}`) listings.push(...object.userData.listings);
        });
        const sourced = source.floors.find(floor => floor.level === level)!.tenants;
        console.info(`PARCO Main ${state}: ${triangles} triangles / ${draws} draws / ${listings.length} of ${sourced.length} names`);
        expect(triangles, state).toBeGreaterThan(0);
        expect(triangles, state).toBeLessThanOrEqual(riding ? 40_000 : 32_000);
        expect(draws, state).toBeLessThanOrEqual(riding ? 29 : 26);
        if (!riding) expect(listings.sort((a, b) => a - b), state).toEqual(sourced.map((_, i) => i));
      }
    }
    const b2 = plan.floors.find(floor => floor.level === "B2")!;
    const b2Bays = depatoFrontages(plan, b2, bundle, plan.counters).counters;
    expect(b2Bays.filter(bay => bay.dressed).map(bay => b2.tenants[bay.listing!]!.en)).toEqual([
      "POMME d 'AMOUR TOKYO", "SYLVANIAN MORINO KITCHEN",
    ]);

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
    setAvatar(pose);
    update(camera);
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

it("places the P'PARCO tenant fascias within the standing and riding phone budgets and clears public nodes", () => {
  const station = parseStationFiles(manifest, graph, pois, tenants);
  if (!station.ok) throw new Error("Ikebukuro station files failed validation");
  const bundle = previewBundle(station.bundle);
  const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
  const plan = ikebukuroDepatoLayouts().find(layout => layout.input.store.id === "ikebukuro-pparco")!;
  const { root, setAvatar, update, colliders, dispose } = buildDepatoInterior(ctx, plan);
  const source = floorData.stores.find(store => store.id === plan.input.store.id)!;
  const camera = new THREE.PerspectiveCamera();
  const { x, from, to } = plan.stair;
  try {
    for (const [level, next] of [["B2", "B1"], ["B1", "1F"], ["1F", undefined]] as const) {
      const height = plan.height(level);
      const sourced = source.floors.find(floor => floor.level === level)!.tenants;
      for (const riding of next ? [false, true] : [false]) {
        const state = riding ? `${level} to ${next} ride` : `${level} standing`;
        setAvatar(riding ? { x: x - 0.95, y: (height + plan.height(next!)) / 2, z: (from + to) / 2 } :
          level === "1F" ? { x: 86.4, y: height, z: -198.2 } : { x: x - 0.95, y: height, z: from - 2 });
        update(camera);
        let triangles = 0, draws = 0;
        const listings: number[] = [];
        root.traverseVisible(object => {
          if (!(object instanceof THREE.Mesh)) return;
          const geometry = object.geometry;
          triangles += (geometry.index?.count ?? geometry.getAttribute("position").count) / 3 *
            (object instanceof THREE.InstancedMesh ? object.count : 1);
          draws++;
          if (object.name === `retail-tenant-signs-${level}` && object.getObjectByName(`retail-tenant-end-signs-${level}`)) {
            listings.push(...object.userData.listings);
          }
        });
        console.info(`P'PARCO ${state}: ${triangles} triangles / ${draws} draws / ${listings.length} of ${sourced.length} names`);
        expect(triangles, state).toBeLessThanOrEqual(riding ? 40_000 : 22_000);
        expect(draws, state).toBeLessThanOrEqual(riding ? 29 : 23);
        expect(listings.sort((a, b) => a - b), state).toEqual(sourced.map((_, i) => i));
      }
    }

    const ray = new THREE.Raycaster(undefined, new THREE.Vector3(0, -1, 0), 0, 2.45);
    const originalNodes = new Set(station.bundle.nodes.map(node => node.id));
    for (const { id, position } of bundle.nodes) {
      if (!originalNodes.has(id) && !id.startsWith("depato-ikebukuro-pparco-") && id !== "depato-pparco-street") continue;
      if (position.z == null || !plan.floors.some(floor => Math.abs(plan.height(floor.level) - position.z!) < 1)) continue;
      ray.ray.origin.set(position.x, position.z + 2.5, -position.y);
      expect(ray.intersectObjects(colliders, false), id).toHaveLength(0);
    }
  } finally {
    dispose();
  }
});
