// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { enuToRenderer } from "../../../../packages/geo/src/index.ts";
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import * as THREE from "three";
import { expect, it, vi } from "vitest";
import { loadShinjukuBundle } from "../../../shinjuku/data/bundle.ts";
import { depatoPreviewBundle, layouts as shinjukuLayouts } from "../../../shinjuku/scene/depato.ts";
import floorData from "../../data/depato-floors.json";
import manifest from "../../gteki/station.json";
import graph from "../../gteki/graph.json";
import pois from "../../gteki/pois.json";
import tenants from "../../gteki/tenants.json";
import { sunshineBundle, sunshineLayouts } from "../sunshine.ts";
import { buildDepatoInterior } from "./interior.ts";
import { ikebukuroDepatoLayouts, previewBundle } from "./pilot.ts";
import { buildTobuInterior } from "./tobu-interior.ts";

it("builds tenant board atlases for every department-store preview", () => {
  const ik = parseStationFiles(manifest, graph, pois, tenants);
  if (!ik.ok) throw new Error("Ikebukuro station files failed validation");
  const previews = [
    { bundle: depatoPreviewBundle(loadShinjukuBundle().bundle), layouts: shinjukuLayouts },
    { bundle: sunshineBundle(previewBundle(ik.bundle)), layouts: [...ikebukuroDepatoLayouts(), ...sunshineLayouts()] },
  ];

  // Node has no canvas. Use full-em glyph widths to exercise the real packers conservatively.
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
    const camera = new THREE.PerspectiveCamera();
    for (const { bundle, layouts } of previews) {
      const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
      for (const layout of layouts) {
        const store = layout.input.store.id;
        const build = store === "tobu-ikebukuro" ? buildTobuInterior : buildDepatoInterior;
        const interior = build(ctx, layout);
        try {
          const { level, point: [x, z] } = layout.input.entrances[0]!;
          interior.setAvatar({ x, y: layout.height(level), z });
          expect(() => interior.update(camera), store).not.toThrow();
          expect(interior.root.userData.depato, `${store} finished building`).toBeDefined();
        } finally {
          interior.dispose();
        }
      }
    }
  } finally {
    vi.unstubAllGlobals();
  }
}, 30_000);

it("keeps Lumine standing and riding phone-low within budget with every sourced fascia and clear public nodes", () => {
  const station = parseStationFiles(manifest, graph, pois, tenants);
  if (!station.ok) throw new Error("Ikebukuro station files failed validation");
  const bundle = previewBundle(station.bundle);
  const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
  const plan = ikebukuroDepatoLayouts().find(layout => layout.input.store.id === "lumine-ikebukuro")!;
  const source = floorData.stores.find(store => store.id === plan.input.store.id)!;
  const { root, setAvatar, update, colliders, dispose } = buildDepatoInterior(ctx, plan);
  const camera = new THREE.PerspectiveCamera();
  const { x, from, to } = plan.stair;
  const [doorX, doorZ] = plan.input.entrances[0]!.point;
  try {
    for (const { state, level, avatar, maxTriangles, maxDraws } of [
      { state: "B1 standing", level: "B1", avatar: { x: x + 0.95, y: plan.height("B1"), z: to + 1 }, maxTriangles: 32_000, maxDraws: 26 },
      { state: "1F standing", level: "1F", avatar: { x: doorX, y: plan.height("1F"), z: doorZ }, maxTriangles: 22_000, maxDraws: 23 },
      { state: "B1 to 1F ride", level: "B1", avatar: { x: x - 0.95, y: (plan.height("B1") + plan.height("1F")) / 2, z: (from + to) / 2 }, maxTriangles: 40_000, maxDraws: 29 },
    ]) {
      const sourced = source.floors.find(floor => floor.level === level)!.tenants;
      setAvatar(avatar);
      update(camera);
      let triangles = 0, draws = 0;
      const listings: number[] = [];
      root.traverseVisible(object => {
        if (!(object instanceof THREE.Mesh)) return;
        const geometry = object.geometry;
        triangles += (geometry.index?.count ?? geometry.getAttribute("position").count) / 3 *
          (object instanceof THREE.InstancedMesh ? object.count : 1);
        draws++;
        if (object.name === `retail-tenant-signs-${level}` &&
            (level === "B1" ? object.material instanceof THREE.MeshBasicMaterial && object.material.transparent :
              object.getObjectByName("retail-tenant-end-signs-1F"))) {
          listings.push(...object.userData.listings);
        }
      });
      console.info(`Lumine ${state} phone-low: ${triangles} triangles / ${draws} draws / ${listings.length} of ${sourced.length} names`);
      expect(listings.sort((a, b) => a - b), state).toEqual(sourced.map((_, i) => i));
      expect(triangles, state).toBeLessThanOrEqual(maxTriangles);
      expect(draws, state).toBeLessThanOrEqual(maxDraws);
    }

    const ray = new THREE.Raycaster(undefined, new THREE.Vector3(0, -1, 0), 0, 2.45);
    const publicIds = new Set(station.bundle.nodes.map(node => node.id));
    for (const { id, position } of bundle.nodes) {
      if (!publicIds.has(id) && !id.startsWith("depato-lumine")) continue;
      if (position.z == null || !plan.floors.some(floor => Math.abs(position.z! - plan.height(floor.level)) < 1) ||
          !plan.contains([position.x, -position.y])) continue;
      ray.ray.origin.set(position.x, position.z + 2.5, -position.y);
      expect(ray.intersectObjects(colliders, false), id).toHaveLength(0);
    }
  } finally {
    dispose();
  }
});
