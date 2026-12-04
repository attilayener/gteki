// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { readFileSync } from "node:fs";
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import * as THREE from "three";
import { expect, it } from "vitest";
import { enuToRenderer } from "../../../packages/geo/src/index.ts";
import { buildDepatoInterior } from "../../ikebukuro/scene/depato/interior.ts";
import { depatoFrontages } from "../../ikebukuro/scene/depato/layout.ts";
import graph from "../gteki/graph.json";
import pois from "../gteki/pois.json";
import manifest from "../gteki/station.json";
import tenants from "../gteki/tenants.json";
import { depatoPreviewBundle, layouts } from "./depato.ts";

it("builds all sourced Lumine Est 1F frontages within the standing phone budget", () => {
  const station = parseStationFiles(manifest, graph, pois, tenants);
  if (!station.ok) throw new Error("Shinjuku station files failed validation");
  const bundle = depatoPreviewBundle(station.bundle);
  const plan = layouts.find(layout => layout.input.store.id === "lumine-est-shinjuku")!;
  const floor = plan.floors.find(row => row.level === plan.input.entrances[0]!.level)!;
  const sourced = readFileSync(new URL("../data/depato-tenants/lumine-est-shinjuku.tsv", import.meta.url), "utf8")
    .trimEnd().split("\n").map(row => row.split("\t"))
    .filter(([level]) => level === "1F").map(([, name]) => name);
  const frontage = depatoFrontages(plan, floor, bundle, plan.counters);
  const firstAisle = frontage.counters.filter(bay => bay.z >= -489.5 && bay.z <= -476);
  const facingPairs = firstAisle.filter(bay => bay.facing === 1).flatMap(left =>
    firstAisle.filter(right => right.facing === -1 && right.z === left.z)
      .map(right => ({ left: left.x + 0.55, right: right.x - 0.55 })));
  expect(facingPairs).toHaveLength(4);
  for (const { left, right } of facingPairs) {
    expect(right - left).toBeGreaterThanOrEqual(3);
    expect(right - left).toBeLessThanOrEqual(5);
    expect((left + right) / 2).toBeCloseTo(161);
  }
  const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
  const { root, setAvatar, update, dispose } = buildDepatoInterior(ctx, plan);
  try {
    setAvatar({ x: 166, y: plan.height("1F"), z: -472 });
    update(new THREE.PerspectiveCamera());
    let triangles = 0, draws = 0;
    const signed: number[] = [];
    root.traverseVisible(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const geometry = object.geometry;
      triangles += (geometry.index?.count ?? geometry.getAttribute("position").count) / 3 *
        (object instanceof THREE.InstancedMesh ? object.count : 1);
      draws++;
      if (object.name === "retail-tenant-signs-1F") signed.push(...object.userData.listings);
    });
    const names = signed.sort((a, b) => a - b).map(index => floor.tenants[index]!.ja);
    console.info(`Lumine Est 1F: ${triangles} triangles / ${draws} draws / ${names.length} of ${sourced.length} names`);
    expect(names).toEqual(sourced);
    expect(frontage.counters.filter(bay => bay.dressed).map(bay => floor.tenants[bay.listing!]!.ja).sort())
      .toEqual([...sourced.slice(0, 3), "Pacific BAKE HOUSE"].sort());
    expect(triangles).toBeLessThanOrEqual(32_000);
    expect(draws).toBeLessThanOrEqual(26);
  } finally {
    dispose();
  }
});
