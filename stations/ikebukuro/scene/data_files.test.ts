/// <reference path="../../../apps/web/src/env.d.ts" />

// station.json `dataFiles` (#186): the scene data the web bundle inlines is declared with the sources it is actually
// derived from. The expected sourceIds are computed here from the generators' inputs, so a declaration can neither
// miss a source a new input brings in nor keep one that no longer contributes. Where a generator's exact inputs are
// hard to pin down the set is the wide one (all verified edges), as each entry's derivation says.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createRouter, DEFAULT_PROFILE } from "../../../packages/navigation/src/index.ts";
import type { StationBundle } from "../../../packages/schema/src/index.ts";
import { listStations } from "../../../apps/web/src/registry.ts";

vi.mock("virtual:gteki-stations", () => ({
  privateBuild: false,
  stations: [{
    dir: "ikebukuro",
    manifest: async () => read("gteki/station.json"),
    graph: async () => read("gteki/graph.json"),
    pois: async () => read("gteki/pois.json"),
    tenants: async () => read("gteki/tenants.json"),
    scene: () => import("../gteki/scene.ts"),
    assets: {},
  }],
}));

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
const PLATEAU = "plateau-ubld-13116";

interface Evidence { sourceIds: string[] }
interface Edge { from: string; to: string; verification: string; geometryEvidence?: Evidence; accessEvidence?: Evidence }
interface DataFile { id: string; path: string; sourceIds: string[]; modified: boolean; authored?: boolean; derivation?: string }

const src = read("data/graph.src.json");
const station = read("gteki/station.json");
const graph = read("gteki/graph.json");
const pois = new Map<string, { evidence: Evidence }>(read("gteki/pois.json").pois.map((p: { id: string }) => [p.id, p]));
const nodes = new Map<string, { sourceRefs: { sourceId: string }[] }>(graph.nodes.map((n: { id: string }) => [n.id, n]));
const verified: Edge[] = graph.edges.filter((e: Edge) => e.verification === "verified");

/** Sources of the routable coverage areas (their polygons bound the fences and the crowd lanes). */
const routableAreas = (): string[] =>
  src.coverage.areas.filter((a: { status: string; polygon?: unknown }) => a.status === "routable" && a.polygon)
    .flatMap((a: Evidence) => a.sourceIds);
/** Every verified edge's geometry and access evidence, and its end nodes' sourceRefs (the wide edge set). */
const verifiedEdges = (): string[] =>
  verified.flatMap((e) => [
    ...(e.geometryEvidence?.sourceIds ?? []),
    ...(e.accessEvidence?.sourceIds ?? []),
    ...[e.from, e.to].flatMap((id) => nodes.get(id)!.sourceRefs.map((r) => r.sourceId)),
  ]);
/** Evidence of every POI (exit, gate) a sign shows, front or back. */
function shownPois(): string[] {
  const ids = new Set<string>();
  const walk = (o: unknown): void => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === "object") {
      const id = (o as { id?: unknown }).id;
      if (typeof id === "string" && pois.has(id)) ids.add(id);
      Object.values(o).forEach(walk);
    }
  };
  walk(read("scene/signage.json").signs);
  expect(ids.size).toBeGreaterThan(0);
  return [...ids].flatMap((id) => pois.get(id)!.evidence.sourceIds);
}

/** Derived files name their generating script and cite the sources it reads; an authored file (GTEki's own config,
 *  #256) cites none and its derivation says it is GTEki-authored. */
const stairwellSources = (): string[] => [
  ...graph.nodes.flatMap((n: { sourceRefs: { sourceId: string }[] }) => n.sourceRefs.map((r) => r.sourceId)),
  ...graph.edges.flatMap((e: Edge) => [...(e.geometryEvidence?.sourceIds ?? []), ...(e.accessEvidence?.sourceIds ?? [])]),
  ...station.assets.filter((a: { id: string }) => a.id !== "ksj-n02-context").flatMap((a: Evidence) => a.sourceIds),
  ...station.dataFiles.filter((d: DataFile) => !d.path.startsWith("scene/stairwell-cut.")).flatMap((d: DataFile) => d.sourceIds),
];

const EXPECTED: Record<string, { script: string; sources: () => string[]; authored?: boolean }> = {
  "data/depato-rollout.json": { script: "2026-11-23 JST: PLATEAU", sources: () => ["parco-ikebukuro-floorguide-2026-11", "plateau-13116-bldg-53394576", "plateau-13116-bldg-53394577", "tobu-dept-ikebukuro-2026-10-B2F"] },
  "scene/landmark-ranges.json": { script: "pipeline/build_landmarks.mjs", sources: () => ["plateau-13116-bldg-53394576"] },
  "data/depato-floors.json": { script: "Names, floor labels", sources: () => ["sogo-seibu-ikebukuro-floorguide-2026-10"] },
  "data/depato-footprint.json": { script: "Southern wing", sources: () => ["plateau-13116-bldg-53394576", "plateau-13116-bldg-53394577"] },
  "scene/stairwell-cut.high.b64.txt": { script: "packages/godot/src/stairwell-bake.ts", sources: stairwellSources },
  "scene/stairwell-cut.low.b64.txt": { script: "packages/godot/src/stairwell-bake.ts", sources: stairwellSources },
  "scene/underfloor_backing.json": { script: "Hand-transcribed", sources: () => [PLATEAU] },
  "scene/walk_bridges.json": { script: "pipeline/build_walkfix.py", sources: () => [PLATEAU] },
  "scene/access_fences.json": { script: "pipeline/build_access.py", sources: () => [PLATEAU, ...routableAreas()] },
  "scene/crowd_lanes.json": { script: "pipeline/build_station.py", sources: () => [PLATEAU, ...routableAreas(), ...verifiedEdges()] },
  "scene/signage.json": { script: "pipeline/build_signage.py", sources: () => [PLATEAU, ...verifiedEdges(), ...shownPois()] },
  "scene/identity.json": { script: "pipeline/build_identity.py", sources: () => read("scene/identity.json").boards.flatMap((b: Evidence) => b.sourceIds) },
  "scene/finishes.json": { script: "GTEki-authored", sources: () => [], authored: true },
  "scene/kit/kit.json": { script: "GTEki-authored", sources: () => [], authored: true },
  "scene/columns.json": { script: "pipeline/extract_columns.py", sources: () => [PLATEAU] },
  "scene/shop_openings.json": { script: "pipeline/extract_shop_openings.py", sources: () => [PLATEAU] },
  // Curated shopfront picks: the openings come from the survey, ルミネ池袋's spot from its printed access line (R1).
  "scene/shop_placements.json": { script: "GTEki-authored", sources: () => ["lumine-ikebukuro-access-2026-10", PLATEAU] },
  "scene/central-kit-placements.json": { script: "GTEki-authored", sources: () => [PLATEAU] },
  // The catalog's ids, origins and tiers come from the survey anchors; the golden-route flag only selects flights.
  "scene/kit_placements.json": { script: "pipeline/build_kit_catalog.py", sources: () => [PLATEAU] },
  // The atlases pack the catalog pieces' own AO bakes; the catalog source carries their provenance.
  "scene/kit_catalog_atlas.json": { script: "tools/blender/ao_atlas.py", sources: () => ["gteki-ikb-catalog-0-1-0"] },
  // #647: navmesh walk paths are baked from the scene and greybox; the PLATEAU walk network is their input.
  "navmesh-paths.json": { script: "packages/godot/src/navmesh-fallback.ts", sources: () => [PLATEAU] },
};

const declared: DataFile[] = src.dataFiles;

describe("ikebukuro dataFiles", () => {
  it("station.json carries graph.src.json's dataFiles unchanged", () => {
    expect(station.dataFiles).toEqual(declared);
  });

  it.each(Object.entries(EXPECTED))("%s cites exactly the sources its generator reads", (path, { script, sources, authored }) => {
    const d = declared.find((f) => f.path === path);
    expect(d, `${path} is not declared`).toBeDefined();
    expect(d!.sourceIds).toEqual([...new Set(sources())].sort());
    expect(d!.modified).toBe(true);
    expect(d!.authored ?? false).toBe(authored ?? false);
    expect(d!.derivation?.startsWith(`${script}`)).toBe(true);
  });

  it("declares nothing else", () => {
    expect(declared.map((d) => d.path).filter((p) => !(p in EXPECTED))).toEqual([]);
  });
});

describe("Ikebukuro JR preview routing", () => {
  let baseline: StationBundle;
  let preview: StationBundle;

  beforeAll(async () => {
    const [station] = await listStations();
    baseline = (await station!.load()).bundle;
    preview = (await station!.load(true)).bundle;
  });

  it("routes between all five fare gates and all eight next-preview JR faces", () => {
    const router = createRouter(preview);
    const baselineRouter = createRouter(baseline);
    const gates = ["g_jr_c1", "g_jr_c2", "g_jr_s", "jr-north-public", "jr-metropolitan-public"];
    for (const number of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const platform = `jr-platform-${number}`;
      expect(baseline.pois.some(poi => poi.id === platform)).toBe(false);
      expect(baselineRouter.route(["c_mid"], [platform]).ok).toBe(false);
      for (const gate of gates) {
        for (const [from, to] of [[gate, platform], [platform, gate]] as const) {
          const route = router.route([from], [to]);
          expect(route.ok, `${from} to ${to}`).toBe(true);
          if (route.ok) {
            const crossings = route.steps.filter(step => step.mode === "gate");
            expect(crossings).toHaveLength(1);
            expect(crossings[0]!.edgeId).toContain(`rail:jr:${gate}__`);
          }
        }
      }
      for (const gate of ["g_jr_c1", "g_jr_s"]) {
        const route = router.route(gate, platform, { ...DEFAULT_PROFILE, stepFree: true });
        expect(route).toMatchObject({
          ok: true,
          steps: expect.arrayContaining([expect.objectContaining({ mode: "elevator" })]),
        });
        if (route.ok) expect(route.steps.filter(step => ["stairs", "escalator"].includes(step.mode))).toEqual([]);
      }
    }
  });
});
