// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { readFileSync } from "node:fs";
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import * as THREE from "three";
import { expect, it, vi } from "vitest";
import { enuToRenderer } from "../../../packages/geo/src/index.ts";
import { buildDepatoInterior } from "../../ikebukuro/scene/depato/interior.ts";
import { depatoFrontages } from "../../ikebukuro/scene/depato/layout.ts";
import { buildTenantSigns } from "../../ikebukuro/scene/depato/tenant-signs.ts";
import graph from "../gteki/graph.json";
import pois from "../gteki/pois.json";
import manifest from "../gteki/station.json";
import tenants from "../gteki/tenants.json";
import { depatoPreviewBundle, layouts } from "./depato.ts";

it("fits the sourced OFFICINE UNIVERSELLE BULY sign on both faces at word boundaries", () => {
  const name = "OFFICINE UNIVERSELLE BULY";
  const lines: string[] = [];
  const widths: [number, number][] = [];
  const paint = {
    font: "",
    measureText(text: string) {
      return { width: text.length * Number.parseFloat(this.font.split(" ")[1]!) * 0.75 };
    },
    fillText(text: string, _x: number, _y: number, width: number) {
      lines.push(text);
      widths.push([this.measureText(text).width, width]);
    },
  };
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => paint }) });
  try {
    const [sign] = buildTenantSigns(THREE, "1F", 2, 4, [{ x: 0, z: 0, facing: 1, kind: "fragrance", listing: 0 }],
      [{ ja: name, en: name }], 2, 2, true, false, true);
    expect(lines).toEqual(["OFFICINE", "UNIVERSELLE BULY", "OFFICINE", "UNIVERSELLE BULY"]);
    for (const [measured, available] of widths) expect(measured).toBeLessThanOrEqual(available);
    const endSignWidth = new THREE.Box3().setFromObject(sign!.children[0]!).getSize(new THREE.Vector3()).x;
    expect(endSignWidth).toBeLessThanOrEqual(0.79);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("places all sourced NEWoMan 1F names on dressed frontages within the phone-low budget", () => {
  const station = parseStationFiles(manifest, graph, pois, tenants);
  if (!station.ok) throw new Error("Shinjuku station files failed validation");
  const bundle = depatoPreviewBundle(station.bundle);
  const plan = layouts.find(layout => layout.input.store.id === "newoman-shinjuku")!;
  const floor = plan.floors.find(floor => floor.level === "1F")!;
  const source = readFileSync(new URL("../data/depato-tenants/newoman-shinjuku.tsv", import.meta.url), "utf8");
  const sourcedNames = source.split("\n").map(row => row.split("\t"))
    .filter(([level]) => level === "1F").map(([, name]) => name).sort();
  const frontages = depatoFrontages(plan, floor, bundle, plan.counters).counters;
  const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
  const { root, setAvatar, update, dispose } = buildDepatoInterior(ctx, plan);
  const door = plan.input.entrances[0]!;
  const [x, z] = door.point;
  const [dx, dz] = door.inward!;
  try {
    setAvatar({ x: x + 4 * dx, y: plan.height(door.level), z: z + 4 * dz });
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
    const dressed = new Set(frontages.filter(bay => bay.dressed || bay.kind).map(bay => bay.listing));
    const names = signed.filter(index => dressed.has(index)).map(index => floor.tenants[index]!.ja).sort();
    console.info(`NEWoMan 1F: ${triangles} triangles / ${draws} draws / ${names.length} of ${sourcedNames.length} dressed names`);
    expect(names).toEqual(sourcedNames);
    expect(triangles).toBeLessThanOrEqual(32_000);
    expect(draws).toBeLessThanOrEqual(26);
  } finally {
    dispose();
  }
});
