// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { enuToRenderer } from "../../../../packages/geo/src/index.ts";
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import * as THREE from "three";
import { expect, it, vi } from "vitest";
import * as portalCut from "../../../../apps/web/src/explorer/portalCut.ts";
import graph from "../../gteki/graph.json";
import pois from "../../gteki/pois.json";
import manifest from "../../gteki/station.json";
import tenants from "../../gteki/tenants.json";
import { buildPilotScene, previewBundle } from "./pilot.ts";

it("keeps every station rollout room and door cut out of public passages and storefronts", async () => {
  const station = parseStationFiles(manifest, graph, pois, tenants);
  if (!station.ok) throw new Error("Ikebukuro station files failed validation");
  const ctx = { THREE, bundle: previewBundle(station.bundle), enuToRenderer, quality: "low" } as SceneContext;
  const shellReached = new Error("Station shell cuts captured");
  const cut = vi.spyOn(portalCut, "cutRegions").mockImplementationOnce(() => { throw shellReached; });
  try {
    const base = () => ({ root: new THREE.Group(), walkable: [], dispose() {} });
    await expect(buildPilotScene(ctx, base, [])).rejects.toBe(shellReached);
    const [, regions] = cut.mock.calls[0]!;
    // The Seibu room/entrance and the Tobu escalator landing are separate cuts.
    const rollout = regions.slice(2, -1);
    const isCut = (point: THREE.Vector3) => rollout.some(region =>
      region.bounds.containsPoint(point) && region.planes.every(plane => plane(point) >= 0));
    expect(isCut(new THREE.Vector3(89, 28.45, -119)), "PARCO B1 store interior").toBe(true);

    const overlaps = (box: THREE.Box3) => rollout.some(region =>
      !region.bounds.clone().intersect(box).getSize(new THREE.Vector3()).toArray().some(size => size <= 0));
    const conflicts = station.bundle.edges.flatMap(edge => {
      if (edge.paid !== false || edge.closed || (edge.mode !== "walk" && edge.mode !== "stairs")) return [];
      const path = edge.geometry!.map(p => new THREE.Vector3(...enuToRenderer({ ...p, z: p.z! })));
      return path.slice(1).flatMap((end, i) => {
        const box = new THREE.Box3().setFromPoints([path[i]!, end]);
        box.min.sub(new THREE.Vector3(2, 0.1, 2));
        box.max.add(new THREE.Vector3(2, 3.65, 2));
        return overlaps(box) ? [`${edge.id} segment ${i + 1}`] : [];
      });
    });
    const northeast = new THREE.Box3(
      new THREE.Vector3(71.7, 28.35, -115.9), new THREE.Vector3(86.4, 32.1, -104.6),
    );
    if (overlaps(northeast)) conflicts.push("Northeast B1 passage and shopfronts");
    if (isCut(new THREE.Vector3(71.473, 30.249, -110.921))) conflicts.push("Northeast B1 wall beneath the exit sign");
    expect(conflicts).toEqual([]);
  } finally {
    cut.mockRestore();
  }
});
