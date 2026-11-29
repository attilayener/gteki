// station.json `dataFiles` (#186): the non-code data the web bundle inlines is declared with the sources it is
// actually derived from. The expected sourceIds are computed here from the generators' inputs, so a declaration
// can neither miss a source a new input brings in nor keep one that no longer contributes.
//
// The two E27 resources are the only inputs to the NWD-derived parts; the street context comes from PLATEAU alone,
// filtered by the E27 exit nodes' positions. No file below is generated from OSM or field notes.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { enuToRenderer } from "@gteki/geo";
import { WALKER_BODY, type SceneContext } from "@gteki/scene-api";
import ikebukuroFloors from "../../ikebukuro/data/depato-floors.json";
import { ikebukuroDepatoLayouts } from "../../ikebukuro/scene/depato/pilot.ts";
import { sunshineLayouts } from "../../ikebukuro/scene/sunshine.ts";
import { buildDepatoInterior } from "../../ikebukuro/scene/depato/interior.ts";
import { readDepatoFloors, type DepatoLayout } from "../../ikebukuro/scene/depato/layout.ts";
import { loadShinjukuBundle } from "../data/bundle.ts";
import shinjukuFloors from "../data/depato-floors.json";
import { depatoPreviewBundle, layouts as shinjukuDepatoLayouts } from "../scene/depato.ts";

it("reads version-1 depato tenant metadata and prints the preview floor inventory", () => {
  const [store] = shinjukuFloors.stores;
  const [floor] = store!.floors;
  const { tenant_coverage: _coverage, ...original } = floor!;
  const tenant = { ...original.tenants[0]!, category: "cosmetics", zone_text: "Main entrance" };
  const section = { ...original, section_id: "annex", tenant_coverage: "partial", tenants: [tenant] };
  const [enriched] = readDepatoFloors({ ...shinjukuFloors, stores: [{ ...store!, floors: [original, section] }] });
  expect(enriched!.floors).toMatchObject([
    { level: original.level, tenant_coverage: "unknown" },
    { level: original.level, section_id: "annex", tenant_coverage: "partial", tenants: [tenant] },
  ]);

  const layouts = [...shinjukuDepatoLayouts, ...ikebukuroDepatoLayouts(), ...sunshineLayouts()];
  // The adapters retain each source label object, even when they slice a tenant list.
  // The renderer cycles once through that list before reusing a name on another counter.
  const shown = new Map(layouts.flatMap(plan => plan.floors.map(floor =>
    [floor.label, Math.min(floor.tenants.length, ("floorBays" in plan ? plan.floorBays?.[floor.level]?.positions.length : undefined) ?? plan.counters.length)] as const)));
  const inventory = [shinjukuFloors, ikebukuroFloors].flatMap(data =>
    readDepatoFloors(data).flatMap(store => store.floors.map(floor => [
      store.id, floor.level, floor.section_id ?? floor.label.en, floor.tenants.length,
      floor.tenant_coverage, shown.get(floor.label) ?? 0,
    ].join("\t"))));
  console.log(["Store\tFloor\tSection or label\tListings\tCoverage\tShown (?next=1)", ...inventory].join("\n"));
});

it("gives Isetan Main 1F listings separate reachable signed frontages", () => {
  const storeId = "isetan-shinjuku-main";
  const layout: DepatoLayout = shinjukuDepatoLayouts.find(plan => plan.input.store.id === storeId)!;
  const floor = layout.floors.find(floor => floor.level === "1F")!;
  const listings = floor.tenants;
  expect(listings).toHaveLength(191);
  const bays = layout.floorBays?.[floor.level]?.positions ??
    layout.counters.map(([x, z]) => ({ x, z, facing: x < layout.aisleX ? 1 : -1 }));
  const bundle = depatoPreviewBundle(loadShinjukuBundle().bundle);
  const scene = buildDepatoInterior({ THREE, bundle, enuToRenderer, quality: "low" } as SceneContext, layout);
  try {
    const y = layout.height(floor.level);
    const boxes = scene.colliders.map(mesh => new THREE.Box3().setFromObject(mesh))
      .filter(box => Math.abs(box.min.y - y) < 1e-4 && box.max.y < y + WALKER_BODY.bodyTopM);
    const footprints = bays.map(({ x, z }) => {
      const box = boxes.find(({ min, max }) =>
        Math.abs((min.x + max.x) / 2 - x) < 1e-4 && Math.abs((min.z + max.z) / 2 - z) < 1e-4);
      expect(box, `Missing counter collider at (${x}, ${z})`).toBeDefined();
      return box!;
    });
    const overlap = footprints.some(({ min, max }, i) => footprints.slice(i + 1).some(other =>
      Math.min(max.x, other.max.x) - Math.max(min.x, other.min.x) > 1e-4 &&
      Math.min(max.z, other.max.z) - Math.max(min.z, other.min.z) > 1e-4));
    expect(overlap, "Isetan Main 1F counter footprints overlap").toBe(false);

    // Flood the floor from the door, giving the walker room between grid centres.
    const step = 0.5;
    const clearance = WALKER_BODY.radiusM + step / 2;
    const cell = (x: number, z: number) => [Math.round(x / step), Math.round(z / step)] as const;
    const { point: [doorX, doorZ], inward } = layout.input.entrances.find(e => e.level === "1F")!;
    const [nx, nz] = inward!;
    const queue = [cell(doorX + nx, doorZ + nz)];
    const visited = new Set<string>();
    const reachable = new Set<string>();
    const ray = new THREE.Raycaster(undefined, new THREE.Vector3(0, -1, 0), 0, 0.1);
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
    for (let i = 0; i < queue.length; i++) {
      const [col, row] = queue[i]!;
      const key = `${col},${row}`;
      if (visited.has(key)) continue;
      visited.add(key);
      const x = col * step, z = row * step;
      if (boxes.some(({ min, max }) => x > min.x - clearance && x < max.x + clearance &&
          z > min.z - clearance && z < max.z + clearance)) continue;
      if (!directions.every(([dx, dz]) => {
        ray.ray.origin.set(x + dx * clearance, y + 0.05, z + dz * clearance);
        return ray.intersectObjects(scene.walkable, false).length > 0;
      })) continue;
      reachable.add(key);
      for (const [dx, dz] of directions) queue.push([col + dx, row + dz]);
    }

    // The renderer assigns the floor's signs in order, cycling if counters outnumber listings.
    const signs = new Map<number, { uses: number; reachable: boolean }>();
    bays.forEach(({ z, facing }, i) => {
      const index = i % floor.tenants.length;
      const tenant = floor.tenants[index], listing = listings[index];
      if (!tenant || !listing || tenant.ja !== listing.ja || tenant.en !== listing.en) return;
      const standX = facing > 0 ? footprints[i]!.max.x : footprints[i]!.min.x;
      signs.set(index, {
        uses: (signs.get(index)?.uses ?? 0) + 1,
        reachable: reachable.has(cell(standX + facing * (clearance + step), z).join(",")),
      });
    });
    const signedFrontages = [...signs.values()].filter(sign => sign.uses === 1 && sign.reachable).length;
    expect(signedFrontages, "reachably signed frontages assigned to one listing each").toBeGreaterThanOrEqual(listings.length);
  } finally {
    scene.dispose();
  }
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
const NWD = "mlit-hokonavi-e27-nwd";
const MAP = "mlit-hokonavi-e27-stationmap";
const PLATEAU = "plateau-13104-shinjuku-ku-2025";

interface Evidence { sourceIds: string[] }
interface Node { id: string; floorId: string; inOut: string; sourceRefs: { sourceId: string }[] }
interface Edge { from: string; to: string; verification: string; geometryEvidence?: Evidence; accessEvidence?: Evidence }
interface PlanLevel { spaces: unknown[] }
interface DataFile { id: string; path: string; sourceIds: string[]; modified: boolean; derivation?: string }

const station = read("gteki/station.json");
const graph = read("gteki/graph.json");
const plan = read("data/plan.json");
const nodes = new Map<string, Node>(graph.nodes.map((n: Node) => [n.id, n]));
const verified: Edge[] = graph.edges.filter((e: Edge) => e.verification === "verified");

/** tools/import-surface.ts bounds its PLATEAU selection by these street-level exit node positions. */
const surfaceExits = (): string[] =>
  graph.nodes
    .filter((n: Node) => ["toei-nwd-0", "toei-nwd-1"].includes(n.floorId) && n.inOut !== "inside")
    .flatMap((n: Node) => n.sourceRefs.map((r) => r.sourceId));

/** Every verified edge's geometry/access evidence and its end nodes — the lines the fare fences are traced along. */
const verifiedEdges = (): string[] =>
  verified.flatMap((e) => [
    ...(e.geometryEvidence?.sourceIds ?? []),
    ...(e.accessEvidence?.sourceIds ?? []),
    ...[e.from, e.to].flatMap((id) => nodes.get(id)!.sourceRefs.map((r) => r.sourceId)),
  ]);

/** data/plan.json carries the 構内地図 (stationmap) polygons, so the fare fences that follow them cite it. */
const planPolygons = (): string[] => {
  expect((plan.levels as PlanLevel[]).length).toBeGreaterThan(0);
  expect((plan.levels as PlanLevel[]).some((l) => l.spaces.length > 0)).toBe(true);
  return [MAP];
};

/** Stairwell recipes (#650) replay this bundle's cut. M08 evidence supplies no scene or graph geometry. */
const stairwellSources = (): string[] => {
  const cited = [
    ...graph.nodes.flatMap((n: Node) => n.sourceRefs.map((r) => r.sourceId)),
    ...graph.edges.flatMap((e: Edge) => [...(e.geometryEvidence?.sourceIds ?? []), ...(e.accessEvidence?.sourceIds ?? [])]),
    // The Odakyu preview graph is loaded separately from the scene used for the cut.
    ...(station.dataFiles as DataFile[]).filter((d) => !d.path.startsWith("scene/stairwell-cut.") && d.id !== "metro-m08" && d.path !== "data/rail/odakyu.json").flatMap((d) => d.sourceIds),
  ];
  return [...new Set(cited)];
};

const EXPECTED: Record<string, { script: string; sources: () => string[] }> = {
  "data/depato-floors.json": { script: "data/depato-floors.json", sources: () => [PLATEAU, "keio-shinjuku-shopsearch-2026-11", ...read("data/department-stores.json").stores.flatMap((s: { poiId: string }) => read("gteki/pois.json").pois.find((p: { id: string }) => p.id === s.poiId).evidence.sourceIds)] },
  "data/depato-rollout.json": { script: "data/depato-rollout.json", sources: () => [PLATEAU, "keio-shinjuku-shopsearch-2026-11", ...read("data/department-stores.json").stores.flatMap((s: { poiId: string }) => read("gteki/pois.json").pois.find((p: { id: string }) => p.id === s.poiId).evidence.sourceIds)] },
  "data/department-stores.json": { script: "tools/import-department-stores.ts", sources: () => [PLATEAU, ...read("data/department-stores.json").stores.flatMap((s: { poiId: string }) => read("gteki/pois.json").pois.find((p: { id: string }) => p.id === s.poiId).evidence.sourceIds)] },
  "data/rail/jr-yamanote.json": { script: "data/rail/jr-yamanote.json", sources: () => [NWD, MAP, "tokyo-s03-zip"] },
  "data/rail/metro-m08.json": { script: "data/rail/metro-m08.json", sources: () => ["metro-yardmap", "metro-timetable-snapshot", "tokyo-s03-zip", "tokyometro-shinjuku-accessibility-2026-10"] },
  "data/rail/odakyu.json": { script: "data/rail/odakyu.json", sources: () => ["tokyo-s03-zip", "odakyu-mlit-terminal", "odakyu-tokyo-lifts", "odakyu-tokyo-platforms"] },
  "scene/stairwell-cut.high.b64.txt": { script: "packages/godot/src/stairwell-bake.ts", sources: stairwellSources },
  "scene/stairwell-cut.low.b64.txt": { script: "packages/godot/src/stairwell-bake.ts", sources: stairwellSources },
  "scene/stairwell-cut.v2.high.b64.txt": { script: "packages/godot/src/stairwell-bake.ts", sources: () => [...stairwellSources(), "gteki-shinjuku-exit1-look"] },
  "scene/stairwell-cut.v2.low.b64.txt": { script: "packages/godot/src/stairwell-bake.ts", sources: () => [...stairwellSources(), "gteki-shinjuku-exit1-look"] },
  "scene/shop_bays.json": { script: "tools/shop-bays.ts", sources: () => [NWD, MAP] },
  "scene/shop_placements.json": { script: "scene/shop_placements.json", sources: () => ["gteki-kit-0-1-0"] },
  "scene/shop_kit.json": { script: "scene/shop_kit.json", sources: () => ["gteki-kit-0-1-0"] },
  "data/plan.json": { script: "tools/import-e27.ts", sources: () => [NWD, MAP] },
  "data/layout-bake-key.json": { script: "tools/bake-layout.ts", sources: () => [] },
  "data/layout-baked.bin": { script: "tools/bake-layout.ts", sources: () => [NWD, MAP] },
  "data/surface.json": { script: "tools/import-surface.ts", sources: () => [PLATEAU, ...surfaceExits()] },
  "scene/fare-restricted.generated.json": { script: "test/helpers/generate-restricted-fences.ts", sources: () => [...planPolygons(), ...verifiedEdges()] },
  // #121: derived from surface.json, the bundle and the plan together.
  "data/surface-baked.json": { script: "tools/bake-surface.ts", sources: () => [PLATEAU, ...surfaceExits(), NWD, MAP] },
  // #647: navmesh walk paths are baked from the scene and greybox; the verified graph's geometry is their input.
  "navmesh-paths.json": { script: "packages/godot/src/navmesh-fallback.ts", sources: () => [NWD] },
};

const declared: DataFile[] = station.dataFiles;

describe("shinjuku dataFiles", () => {
  it("declares exactly the data files the bundle inlines", () => {
    expect(declared.map((d) => d.path).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))("%s cites exactly the sources its generator reads", (path, { script, sources }) => {
    const d = declared.find((f) => f.path === path);
    expect(d, `${path} is not declared`).toBeDefined();
    expect(d!.sourceIds).toEqual([...new Set(sources())].sort());
    expect(d!.modified).toBe(true);
    expect(d!.derivation?.startsWith(`${script}`)).toBe(true);
  });

  it("declares nothing else and keeps unique ids", () => {
    const ids = declared.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(declared.map((d) => d.path).filter((p) => !(p in EXPECTED))).toEqual([]);
  });
});
