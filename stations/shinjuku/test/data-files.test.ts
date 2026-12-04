// station.json `dataFiles` (#186): the non-code data the web bundle inlines is declared with the sources it is
// actually derived from. The expected sourceIds are computed here from the generators' inputs, so a declaration
// can neither miss a source a new input brings in nor keep one that no longer contributes.
//
// The two E27 resources are the only inputs to the NWD-derived parts; the street context comes from PLATEAU alone,
// filtered by the E27 exit nodes' positions. No file below is generated from OSM or field notes.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { enuToRenderer } from "@gteki/geo";
import { WALKER_BODY, type SceneContext } from "@gteki/scene-api";
import ikebukuroFloors from "../../ikebukuro/data/depato-floors.json";
import ikebukuroStation from "../../ikebukuro/gteki/station.json";
import ikebukuroGraph from "../../ikebukuro/gteki/graph.json";
import ikebukuroPois from "../../ikebukuro/gteki/pois.json";
import ikebukuroTenants from "../../ikebukuro/gteki/tenants.json";
import { parseStationFiles } from "@gteki/schema";
import { buildTobuInterior } from "../../ikebukuro/scene/depato/tobu-interior.ts";
import { ikebukuroDepatoLayouts, previewBundle as ikebukuroPreviewBundle } from "../../ikebukuro/scene/depato/pilot.ts";
import { sunshineBundle, sunshineLayouts } from "../../ikebukuro/scene/sunshine.ts";
import { buildDepatoInterior } from "../../ikebukuro/scene/depato/interior.ts";
import { readDepatoFloors, type DepatoLayout } from "../../ikebukuro/scene/depato/layout.ts";
import { loadShinjukuBundle } from "../data/bundle.ts";
import shinjukuFloors from "../data/depato-floors.json";
import { depatoPreviewBundle, layouts as shinjukuDepatoLayouts } from "../scene/depato.ts";

it("imports an Isetan 1F category for an alternate printed name and fills the RF primary name", () => {
  const temp = mkdtempSync(join(tmpdir(), "gteki-depato-import-"));
  try {
    const storeIds = ["isetan-shinjuku-main", "isetan-shinjuku-mens"];
    const stores = structuredClone(shinjukuFloors.stores.filter(store => storeIds.includes(store.id)));
    const main1F = stores.find(store => store.id === storeIds[0])!.floors.find(floor => floor.level === "1F")!;
    const legacy = main1F.tenants.find(tenant => tenant.ja === "イヴ・サンローラン")!;
    Object.assign(legacy, { category: undefined });
    const mensRF = stores.find(store => store.id === storeIds[1])!.floors.find(floor => floor.level === "RF")!;
    const roof = mensRF.tenants.find(tenant => tenant.en === "SWING ISETAN GOLF SCHOOL")!;
    roof.ja = "";

    const data = join(temp, "stations/shinjuku/data");
    const importer = join(temp, "tools/depato/import-tenants.mjs");
    mkdirSync(join(data, "depato-tenants"), { recursive: true });
    mkdirSync(dirname(importer), { recursive: true });
    copyFileSync(join(ROOT, "../../tools/depato/import-tenants.mjs"), importer);
    for (const id of storeIds) {
      const path = `depato-tenants/${id}.tsv`;
      copyFileSync(join(ROOT, "data", path), join(data, path));
    }
    const output = join(data, "depato-floors.json");
    writeFileSync(output, JSON.stringify({ stores }));

    execFileSync(process.execPath, [importer]);

    const actual = JSON.parse(readFileSync(output, "utf8")) as typeof shinjukuFloors;
    const actualMain = actual.stores.find(store => store.id === storeIds[0])!.floors.find(floor => floor.level === "1F")!;
    expect(actualMain.tenants.find(tenant => tenant.ja === legacy.ja)).toMatchObject({ category: "化粧品" });
    const actualRoof = actual.stores.find(store => store.id === storeIds[1])!.floors.find(floor => floor.level === "RF")!;
    expect(actualRoof.tenants).toEqual([{ ...roof, ja: "SWING ISETAN GOLF SCHOOL" }]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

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

  const ik = parseStationFiles(ikebukuroStation, ikebukuroGraph, ikebukuroPois, ikebukuroTenants);
  if (!ik.ok) throw new Error("Ikebukuro station files failed validation");
  const sunshine = sunshineLayouts();
  const previews = [
    { bundle: depatoPreviewBundle(loadShinjukuBundle().bundle), plans: shinjukuDepatoLayouts, source: shinjukuFloors },
    { bundle: sunshineBundle(ikebukuroPreviewBundle(ik.bundle)), plans: [...ikebukuroDepatoLayouts(), ...sunshine], source: ikebukuroFloors },
  ];
  const camera = new THREE.PerspectiveCamera();
  const inventory = ["| Store | Floor | Listings | Signed frontages | Gap | Bays that fit | Reason |",
    "|---|---|---:|---:|---:|---:|---|"];
  let totalListings = 0, totalSigns = 0, totalGaps = 0;
  for (const { bundle, plans, source } of previews) for (const plan of plans) {
    const id = plan.input.store.id;
    const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
    const scene = id === "tobu-ikebukuro" ? buildTobuInterior(ctx, plan) :
      buildDepatoInterior(ctx, plan, undefined, sunshine.find(s => s === plan)?.plaza);
    try {
      const { level, point: [x, z] } = plan.input.entrances[0]!;
      scene.setAvatar({ x, y: plan.height(level), z });
      scene.update(camera);
      const floors = source.stores.find(s => s.id === id)!.floors;
      for (const { level, floorId, listings, bays, gap, reason } of scene.root.userData.depato.capacity) {
        const sourceFloors = floors.filter(f => f.level === level ||
          (id === "sunshine-city-world-import-mart" && level === "10F" && f.level === "RF"));
        const count = id === "newoman-shinjuku" || (id === "sunshine-city-world-import-mart" && level === "10F")
          ? sourceFloors.reduce((sum, f) => sum + f.tenants.length, 0)
          : sourceFloors[0]?.tenants.length ?? 0;
        const signs = tenantSigns(scene.root, level);
        expect(listings, floorId).toBe(count);
        expect(signs.length + gap, floorId).toBe(count);
        expect(new Set(signs.map(s => s.listing)).size, floorId).toBe(signs.length);
        if (id === "tobu-ikebukuro" || id === "isetan-shinjuku-main") expect(gap, floorId).toBe(0);
        if (gap) expect(reason, floorId).toBeTruthy();
        totalListings += count; totalSigns += signs.length; totalGaps += gap;
        inventory.push(`| ${id} | ${level} | ${count} | ${signs.length} | ${gap} | ${bays} | ${reason || "—"} |`);
      }
    } finally {
      scene.dispose();
    }
  }
  inventory.push(`| **Total** | | **${totalListings}** | **${totalSigns}** | **${totalGaps}** | | |`);
  console.log(inventory.join("\n"));
}, 30_000);

function tenantSigns(root: THREE.Object3D, level: string) {
  const signs: { listing: number; x: number; z: number; facing: number }[] = [];
  root.traverse(object => {
    if (!(object instanceof THREE.Mesh) || object.name !== `retail-tenant-signs-${level}`) return;
    const positions = object.geometry.getAttribute("position"), normals = object.geometry.getAttribute("normal");
    for (let i = 0; i < positions.count; i += 6) {
      // A non-indexed PlaneGeometry quad's first and last vertices are opposite corners.
      signs.push({ listing: object.userData.listings[i / 6],
        x: (positions.getX(i) + positions.getX(i + 5)) / 2,
        z: (positions.getZ(i) + positions.getZ(i + 5)) / 2, facing: normals.getX(i) });
    }
  });
  return signs;
}

it("gives Isetan Main 1F listings separate reachable signed frontages", () => {
  const storeId = "isetan-shinjuku-main";
  const layout: DepatoLayout = shinjukuDepatoLayouts.find(plan => plan.input.store.id === storeId)!;
  const floor = layout.floors.find(floor => floor.level === "1F")!;
  const listings = shinjukuFloors.stores.find(store => store.id === storeId)!.floors.find(f => f.level === "1F")!.tenants;
  expect(listings).toHaveLength(347);
  expect(floor.tenants).toMatchObject(listings.map(({ ja, en }) => ({ ja, en })));
  const bundle = depatoPreviewBundle(loadShinjukuBundle().bundle);
  const scene = buildDepatoInterior({ THREE, bundle, enuToRenderer, quality: "low" } as SceneContext, layout);
  try {
    const y = layout.height(floor.level);
    const { point: [doorX, doorZ], inward } = layout.input.entrances.find(e => e.level === "1F")!;
    const [nx, nz] = inward!;
    scene.setAvatar({ x: doorX + nx, y, z: doorZ + nz });
    scene.update(new THREE.PerspectiveCamera());
    const signs = tenantSigns(scene.root, floor.level);
    expect(signs.map(sign => sign.listing).sort((a, b) => a - b)).toEqual(listings.map((_, i) => i));
    const boxes = scene.colliders.map(mesh => new THREE.Box3().setFromObject(mesh))
      .filter(box => Math.abs(box.min.y - y) < 1e-4 && box.max.y < y + WALKER_BODY.bodyTopM);
    const footprints = signs.map(({ x, z }) => {
      const box = boxes.find(({ min, max }) => x > min.x && x < max.x && z > min.z && z < max.z);
      expect(box, `Missing counter collider under sign at (${x}, ${z})`).toBeDefined();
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

    const signedFrontages = signs.filter(({ z, facing }, i) => {
      const standX = facing > 0 ? footprints[i]!.max.x : footprints[i]!.min.x;
      return reachable.has(cell(standX + facing * (clearance + step), z).join(","));
    });
    expect(signedFrontages).toHaveLength(listings.length);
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
