// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { createRouter } from "@gteki/navigation";
import { expect, it } from "vitest";
import { loadShinjukuBundle } from "../data/bundle.ts";
import rollout from "../data/depato-rollout.json";
import { previewBundle } from "../gteki/scene.ts";

it("guides from the station to public depato doors while keeping interior circulation illustrative", async () => {
  const bundle = await previewBundle(loadShinjukuBundle().bundle);
  const router = createRouter(bundle);
  const station = "n:9ff85d09ae4e40469ec227099d95c775";
  const stores = [
    "lumine-est-shinjuku", "lumine-1-shinjuku", "lumine-2-shinjuku", "newoman-shinjuku",
    "isetan-shinjuku-main", "isetan-shinjuku-mens", "keio-shinjuku", "odakyu-shinjuku",
  ];

  for (const id of stores) {
    const { entrance } = rollout.stores.find(row => row.id === id)!;
    const prefix = `depato-${id}-`;
    const doorId = `${prefix}1F-door0`;
    expect(router.route([station], [doorId]), id).toMatchObject({ ok: true });
    const door = bundle.edges.find(edge => edge.from === entrance.outsideNode && edge.to === doorId)!;
    expect(door.verification, id).toBe(entrance.source ? "verified" : "geometry_only");
    expect(door.accessEvidence?.method, id).toBe(entrance.source || undefined);
    const interiorNodes = new Set(bundle.nodes.filter(node => node.floorId.startsWith(prefix)).map(node => node.id));
    const interior = bundle.edges.filter(edge => interiorNodes.has(edge.from) && interiorNodes.has(edge.to));
    expect(interior.every(edge => edge.verification === "geometry_only"), id).toBe(true);
  }

  for (const { id, entrance } of rollout.stores) {
    const door = bundle.edges.find(edge => edge.from === entrance.outsideNode && edge.to === `depato-${id}-1F-door0`)!;
    if (door.verification !== "verified") continue;
    const ids = door.accessEvidence?.sourceIds ?? [];
    expect(ids.length > 0 && ids.every(sourceId => bundle.sources.some(source =>
      source.id === sourceId && Boolean(source.datasetDate) &&
      (source.url === entrance.source || source.downloadUrls?.includes(entrance.source)))), id).toBe(true);
  }
});
