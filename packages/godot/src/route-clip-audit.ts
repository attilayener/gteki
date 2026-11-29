/**
 * Headless clip audit of a private build: does each private-addition edge, drawn the way the explorer draws a
 * route (routePolyline), stay on the scene's floor and out of its walls?
 *   GTEKI_PRIVATE_DIR=<dir> pnpm tsx packages/godot/src/route-clip-audit.ts [--station <s>]... [--top 20]
 *     [--route <fromPoiId> <toPoiId> (with one --station)] [--all] [--json <out>]
 * Per sample (every 0.5 m): the walkable surface within ±3 m of the drawn height must be within ±0.3 m of it.
 * Between samples, a body-height segment must not cross a collider or a scene wall. Elevator interiors are
 * exempt from the floor check (the car moves between floors). Writes nothing into the private dir: the overlay
 * is built in a temp copy.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { enuToRenderer } from "@gteki/geo";
import { createRouter, DEFAULT_PROFILE, nodeDisplayZ, routeBetween, routePolyline, type PolylinePoint, type RouteResult } from "@gteki/navigation";
import { parseStationFiles, type Edge, type StationBundle } from "@gteki/schema";
import { WALKER_BODY, glbPrimitivePlugin, type SceneContext, type StationScene, type StationSceneModule, type WallSegment } from "@gteki/scene-api";
import { headlessGltfTextures, headlessThree, installHeadlessDom, newShimUsage, stubRenderer } from "./headless-dom.ts";
import { settleScene } from "./export-scene.ts";
import { prepareRayTrees } from "../../../apps/web/src/explorer/meshBvh.ts";
import { castAll, castCamera, castTargets } from "../../../apps/web/src/explorer/raycast.ts";
import { cutStairwells, stairwellWells } from "../../../apps/web/src/explorer/stairwellCut.ts";
import type { PolygonRegion } from "../../../apps/web/src/explorer/privateLevels.ts";

export const FLOOR_TOLERANCE_M = 0.3;
const STEP_M = 0.5;
const PROBE_M = 3;
/** Body band checked against walls: knee to head, above the drawn route height. */
const BODY_LOW_M = 0.5, BODY_HIGH_M = 1.5;

export interface EdgeAudit {
  station: string; edgeId: string; sourceFile: string; mode: string; lengthM: number;
  samples: number; offFloor: number; noFloor: number; maxAbsDzM: number; wallHits: number; worst: string;
  /** The edge is flagged attributes.sceneGap: the viewer draws it as unmodelled, so its hits are known, not a clip. */
  sceneGap?: true;
}

export interface SceneProbe { ground: THREE.Object3D[]; collider: THREE.Object3D[]; walls: WallSegment[]; ignoreColliderHit?: (hit: THREE.Intersection, direction: THREE.Vector3) => boolean }
export interface SampleDetail { i: number; floor: "ok" | "off" | "none"; wallBefore: boolean; floorZ?: number; wallCollider?: number; wallPoint?: { x: number; y: number; z: number }; wallSegment?: number }

const repoRoot = process.cwd();

export async function loadScene(station: string, bundle: StationBundle, quality: "high" | "low" = "low", settle = true, look?: SceneContext["look"]): Promise<StationScene> {
  const gtekiDir = path.join(repoRoot, "stations", station, "gteki");
  const usage = newShimUsage();
  installHeadlessDom(usage);
  const inStation = (uri: string) => path.resolve(gtekiDir, uri);
  const ctx: SceneContext = {
    THREE: headlessThree(usage), bundle, enuToRenderer: (p) => enuToRenderer(p),
    assetUrl: (uri) => pathToFileURL(inStation(uri)).href,
    loadGlb: async (uri): Promise<GLTF> => {
      const buf = fs.readFileSync(inStation(uri));
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
      const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(glbPrimitivePlugin).register(headlessGltfTextures(usage));
      return new Promise<GLTF>((ok, fail) => loader.parse(ab, "", ok, fail));
    },
    loadTexture: async () => new THREE.Texture(),
    quality, look,
    renderer: stubRenderer(),
  };
  const module = (await import(pathToFileURL(path.join(gtekiDir, "scene.ts")).href)) as StationSceneModule;
  const scene = await module.buildScene(ctx);
  if (settle) {
    await settleScene(scene, station, 120_000);
    scene.update?.(0, 0);
  }
  scene.root.updateMatrixWorld(true);
  return scene;
}

export function sceneProbe(scene: StationScene): SceneProbe {
  const colliders = scene.colliders ?? [];
  const ground = castTargets(scene.walkable, colliders);
  const collider = castTargets(colliders, scene.walkable);
  prepareRayTrees([...ground, ...collider]);
  return { ground, collider, walls: scene.walls ?? [] };
}

/** Probe a scene the way Explorer.loadStation draws it: slabs cut open along vertical connectors, rails included. */
export function cutSceneProbe(scene: StationScene, bundle: StationBundle, quality: "high" | "low" = "low"): SceneProbe {
  const router = createRouter(bundle, { allowUnverified: true });
  const cut = cutStairwells(scene.root, stairwellWells(bundle, (edge) => router.isTraversable(edge, DEFAULT_PROFILE)), {
    walkable: new Set(castTargets(scene.walkable, scene.colliders ?? [])), tier: quality,
    // Collision proxies may sit outside scene.root: cut them with the slabs, as Explorer.loadStation does.
    collision: [...scene.walkable, ...(scene.colliders ?? []), ...(scene.cameraBlockers ?? [])],
  });
  if (cut.finish) scene.root.add(cut.finish);
  const probe = sceneProbe(scene);
  probe.collider.push(...cut.colliders);
  probe.walls = [...probe.walls, ...cut.walls.map((w) => ({ a: { x: w.ax, y: -w.az }, b: { x: w.bx, y: -w.bz }, zMin: w.yMin, zMax: w.yMax }))];
  return probe;
}

/** Use the overlay's selected polygon floors and live connectors in both audit and drape. */
export async function privateSceneProbe(scene: StationScene, bundle: StationBundle, overlayDir: string): Promise<SceneProbe | null> {
  const file = path.join(overlayDir, "private_regions.json");
  const regions = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) as PolygonRegion[] : [];
  if (!regions.length) return null;
  const { makeGreybox } = await import("./navmesh-greybox.ts");
  return makeGreybox(bundle, scene, true, regions).probe;
}

function cross2(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}
/** Where p→q crosses the wall in plan, as a fraction along p→q; null when it doesn't. */
export function segmentsCross(p: { x: number; y: number }, q: { x: number; y: number }, w: WallSegment): number | null {
  // A zero-length wall cannot be crossed in plan; the collinear test below would match it along a whole line.
  if (w.a.x === w.b.x && w.a.y === w.b.y) return null;
  const d1 = cross2(w.a, w.b, p), d2 = cross2(w.a, w.b, q), d3 = cross2(p, q, w.a), d4 = cross2(p, q, w.b);
  if (d1 === 0 && d2 === 0) {
    // Collinear: running along inside the wall counts when the two segments overlap.
    const ax = Math.abs(w.b.x - w.a.x) >= Math.abs(w.b.y - w.a.y) ? "x" : "y";
    const [w0, w1] = [Math.min(w.a[ax], w.b[ax]), Math.max(w.a[ax], w.b[ax])], [s0, s1] = [Math.min(p[ax], q[ax]), Math.max(p[ax], q[ax])];
    return s1 > w0 && s0 < w1 ? 0 : null;
  }
  return d1 * d2 < 0 && d3 * d4 < 0 ? d1 / (d1 - d2) : null;
}

// A power of two, so cell indices divide exactly; the query pads its box so rounding in segmentsCross never reaches past it.
const WALL_CELL_M = 4, WALL_PAD_M = 0.01;
interface WallIndex { size: number; cells: Map<string, number[]>; always: number[] }
const wallIndexes = new WeakMap<readonly WallSegment[], WallIndex>();

/**
 * The walls whose plan bounding box may touch [x0, x1] × [y0, y1], in ascending index order: a superset of the walls
 * segmentsCross can report for a segment inside that box, from a grid built once per walls array (#645 step 3: private
 * Shinjuku has ~110k walls, and a scan of all of them per sample ran the audit for hours).
 */
export function wallsNear(walls: readonly WallSegment[], x0: number, y0: number, x1: number, y1: number): number[] {
  let index = wallIndexes.get(walls);
  if (!index || index.size !== walls.length) {
    index = { size: walls.length, cells: new Map(), always: [] };
    for (const [wi, w] of walls.entries()) {
      const cx0 = Math.floor(Math.min(w.a.x, w.b.x) / WALL_CELL_M), cx1 = Math.floor(Math.max(w.a.x, w.b.x) / WALL_CELL_M);
      const cy0 = Math.floor(Math.min(w.a.y, w.b.y) / WALL_CELL_M), cy1 = Math.floor(Math.max(w.a.y, w.b.y) / WALL_CELL_M);
      // A wall the grid cannot place (non-finite, or spanning a huge area) is checked every time instead.
      if (![cx0, cx1, cy0, cy1].every(Number.isFinite) || (cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 4096) { index.always.push(wi); continue; }
      for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) {
        const key = `${cx},${cy}`, cell = index.cells.get(key);
        if (cell) cell.push(wi); else index.cells.set(key, [wi]);
      }
    }
    wallIndexes.set(walls, index);
  }
  const cx0 = Math.floor(x0 / WALL_CELL_M), cx1 = Math.floor(x1 / WALL_CELL_M), cy0 = Math.floor(y0 / WALL_CELL_M), cy1 = Math.floor(y1 / WALL_CELL_M);
  if (![cx0, cx1, cy0, cy1].every(Number.isFinite) || (cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 4096) return walls.map((_w, wi) => wi);
  const found = new Set(index.always);
  for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) for (const wi of index.cells.get(`${cx},${cy}`) ?? []) found.add(wi);
  return [...found].sort((a, b) => a - b);
}

/** Resample a polyline every STEP_M (keeping every vertex), z linear along each piece. */
export function resampleAudit(points: readonly PolylinePoint[]): PolylinePoint[] {
  const out = [{ ...points[0]! }];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / STEP_M));
    for (let k = 1; k <= n; k++) out.push({ ...b, x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n, z: a.z + (b.z - a.z) * k / n });
  }
  return out;
}

export interface AuditCache {
  floor: Map<string, number | null>;
  wall: Map<string, { crossed: boolean; wallCollider?: number; wallPoint?: SampleDetail["wallPoint"]; wallSegment?: number }>;
}

const ray = new THREE.Raycaster();
const down = new THREE.Vector3(0, -1, 0);

/** Audit one drawn polyline against the scene. */
export function auditPolyline(probe: SceneProbe, points: readonly PolylinePoint[], opts: { skipInteriorFloor?: boolean; detail?: SampleDetail[]; alreadySampled?: boolean; cache?: AuditCache; walkerGround?: boolean } = {}):
  Pick<EdgeAudit, "samples" | "offFloor" | "noFloor" | "maxAbsDzM" | "wallHits" | "worst"> {
  const samples = opts.alreadySampled ? points : resampleAudit(points);
  let offFloor = 0, noFloor = 0, maxAbsDzM = 0, wallHits = 0, worst = "";
  const twoSided = new Set(probe.collider);
  samples.forEach((s, i) => {
    const interior = i > 0 && i < samples.length - 1;
    const countFloor = !(opts.skipInteriorFloor && interior);
    let floor: SampleDetail["floor"] = "ok", floorZ: number | undefined;
    if (countFloor || opts.detail) {
      const key = `${opts.walkerGround ? "walker," : ""}${s.x},${s.y},${s.z}`;
      let height = opts.cache?.floor.get(key);
      if (height === undefined) {
        const up = opts.walkerGround ? WALKER_BODY.stepUpM + 0.05 : PROBE_M;
        const [x, y, z] = enuToRenderer({ x: s.x, y: s.y, z: s.z + up });
        ray.set(new THREE.Vector3(x, y, z), down);
        ray.far = opts.walkerGround ? WALKER_BODY.stepUpM + WALKER_BODY.stepDownM + 0.1 : 2 * PROBE_M;
        const hits = castAll(ray, probe.ground);
        const hit = opts.walkerGround ? hits[0] : hits.sort((a, b) => Math.abs(s.z - a.point.y) - Math.abs(s.z - b.point.y))[0];
        height = hit?.point.y ?? null;
        opts.cache?.floor.set(key, height);
      }
      if (height === null) { floor = "none"; if (countFloor) { noFloor++; if (!worst) worst = `no floor at (${s.x.toFixed(1)}, ${s.y.toFixed(1)}, z ${s.z.toFixed(2)})`; } }
      else {
        floorZ = height;
        const dz = s.z - height;
        if (countFloor && Math.abs(dz) > maxAbsDzM) maxAbsDzM = Math.abs(dz);
        if (Math.abs(dz) > FLOOR_TOLERANCE_M) { floor = "off"; if (countFloor) { offFloor++; if (!worst) worst = `route z ${s.z.toFixed(2)} vs floor ${height.toFixed(2)} at (${s.x.toFixed(1)}, ${s.y.toFixed(1)})`; } }
      }
    }
    if (i === 0) { opts.detail?.push({ i, floor, wallBefore: false, floorZ }); return; }
    const p = samples[i - 1]!;
    let crossed = false, wallCollider: number | undefined, wallPoint: SampleDetail["wallPoint"], wallSegment: number | undefined;
    const wallKey = `${p.x},${p.y},${p.z};${s.x},${s.y},${s.z}`;
    const cachedWall = opts.cache?.wall.get(wallKey);
    if (cachedWall) ({ crossed, wallCollider, wallPoint, wallSegment } = cachedWall);
    else {
      let firstT=Infinity;
      for (const lift of [BODY_LOW_M, BODY_HIGH_M]) {
        const a = new THREE.Vector3(...enuToRenderer({ x: p.x, y: p.y, z: p.z + lift }));
        const b = new THREE.Vector3(...enuToRenderer({ x: s.x, y: s.y, z: s.z + lift }));
        const len = a.distanceTo(b);
        if (len < 1e-6) continue;
        ray.set(a, b.clone().sub(a).normalize());
        ray.far = len;
        const hit = castCamera(ray, probe.collider, twoSided).find(h => !probe.ignoreColliderHit?.(h, ray.ray.direction));
        if (hit) { crossed = true; const t=hit.distance/len; if (t<firstT) { firstT=t; wallCollider = probe.collider.indexOf(hit.object); wallSegment=undefined; wallPoint = { x: hit.point.x, y: -hit.point.z, z: hit.point.y }; } }
      }
      for (const wi of wallsNear(probe.walls, Math.min(p.x, s.x) - WALL_PAD_M, Math.min(p.y, s.y) - WALL_PAD_M, Math.max(p.x, s.x) + WALL_PAD_M, Math.max(p.y, s.y) + WALL_PAD_M)) {
        const w = probe.walls[wi]!, t = segmentsCross(p, s, w);
        if (t === null) continue;
        // The body's height where the route crosses the wall in plan, not the whole segment's span.
        const z = t === 0 && p.z !== s.z ? Math.min(p.z, s.z) : p.z + (s.z - p.z) * t;
        if (w.zMax > z + BODY_LOW_M && w.zMin < z + BODY_HIGH_M) { crossed = true; if(t<firstT) {firstT=t;wallSegment = wi;wallCollider=undefined;wallPoint={x:p.x+(s.x-p.x)*t,y:p.y+(s.y-p.y)*t,z:(Math.max(z+BODY_LOW_M,w.zMin)+Math.min(z+BODY_HIGH_M,w.zMax))/2};} }
      }
      opts.cache?.wall.set(wallKey, { crossed, wallCollider, wallPoint, wallSegment });
    }
    if (crossed) { wallHits++; if (!worst) worst = `crosses a wall near (${s.x.toFixed(1)}, ${s.y.toFixed(1)}, z ${s.z.toFixed(2)})`; }
    opts.detail?.push({ i, floor, wallBefore: crossed, floorZ, wallCollider, wallPoint, wallSegment });
  });
  return { samples: samples.length, offFloor, noFloor, maxAbsDzM, wallHits, worst };
}

/** The polyline the explorer would draw for this one edge, traversed forward. */
function edgePolyline(bundle: StationBundle, edge: Edge): PolylinePoint[] {
  const nodes = new Map(bundle.nodes.map((n) => [n.id, n]));
  const route = { ok: true, nodeIds: [edge.from, edge.to], steps: [{ edgeId: edge.id, fromNodeId: edge.from, toNodeId: edge.to, reversed: false,
    mode: edge.mode, lengthM: edge.lengthM ?? 0, fromFloorId: nodes.get(edge.from)!.floorId, toFloorId: nodes.get(edge.to)!.floorId }] };
  return routePolyline(bundle, route as unknown as RouteResult);
}

export const violations = (a: Pick<EdgeAudit, "offFloor" | "noFloor" | "wallHits">): number => a.offFloor + a.noFloor + a.wallHits;

function additionsEdgeFiles(addDir: string): Map<string, string> {
  const files = new Map<string, string>();
  if (!fs.existsSync(addDir)) return files;
  for (const name of fs.readdirSync(addDir).filter((n) => /^graph(\..+)?\.json$/.test(n)).sort()) {
    const graph = JSON.parse(fs.readFileSync(path.join(addDir, name), "utf8")) as { edges?: { id: string }[] };
    for (const e of graph.edges ?? []) files.set(e.id, `additions/${path.basename(addDir)}/${name}`);
  }
  return files;
}

async function main(): Promise<void> {
  let privateDir = process.env.GTEKI_PRIVATE_DIR, top = 20, jsonOut: string | null = null, all = false;
  const stations: string[] = [];
  let route: [string, string] | null = null;
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--private" && args[i + 1]) privateDir = args[++i];
    else if (args[i] === "--station" && args[i + 1]) stations.push(args[++i]!);
    else if (args[i] === "--top" && args[i + 1]) top = Number(args[++i]);
    else if (args[i] === "--json" && args[i + 1]) jsonOut = args[++i]!;
    else if (args[i] === "--route" && args[i + 2]) route = [args[++i]!, args[++i]!];
    else if (args[i] === "--all") all = true;
    else throw new Error(`unknown or incomplete argument: ${args[i]}`);
  }
  if (!privateDir) throw new Error("set GTEKI_PRIVATE_DIR or pass --private <dir>");
  if (route && stations.length !== 1) throw new Error("--route needs exactly one --station");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gteki-clip-"));
  try {
    fs.cpSync(path.join(privateDir, "additions"), path.join(tmp, "additions"), { recursive: true });
    // A runtime path: the overlay builder lives outside this package's typecheck.
    const overlayModule = new URL("../../../tools/private-overlay/build-overlay.ts", import.meta.url).href;
    const { buildOverlay } = (await import(overlayModule)) as { buildOverlay: (o: { repoRoot: string; privateDir: string; stations?: string[] }) => string[] };
    const built = buildOverlay({ repoRoot, privateDir: tmp, ...(stations.length ? { stations } : {}) });
    const results: EdgeAudit[] = [];
    for (const station of built) {
      const dir = path.join(tmp, "overlay", station, "gteki");
      const read = (n: string) => JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")) as unknown;
      const parsed = parseStationFiles(read("station.json"), read("graph.json"), read("pois.json"),
        fs.existsSync(path.join(dir, "tenants.json")) ? read("tenants.json") : undefined, { privateTier: true });
      if (!parsed.ok) throw new Error(`${station}: overlay failed validation: ${JSON.stringify(parsed.issues).slice(0, 500)}`);
      const bundle = parsed.bundle;
      const scene = await loadScene(station, bundle);
      const probe = await privateSceneProbe(scene, bundle, dir) ?? cutSceneProbe(scene, bundle);
      const sourceOf = additionsEdgeFiles(path.join(tmp, "additions", station));
      if (route) {
        const poi = (id: string) => { const p = bundle.pois.find((x) => x.id === id); if (!p) throw new Error(`${station}: no POI ${id}`); return p; };
        const res = routeBetween(createRouter(bundle, { allowUnverified: true }), { kind: "poi", poi: poi(route[0]) }, poi(route[1]),
          { fare: "ticketed", stepFree: false, hours: "warn_unknown" });
        if (!res.ok) { console.log(`${station}: no route: ${res.reason} ${res.message}`); continue; }
        const nodes = new Map(bundle.nodes.map((n) => [n.id, n]));
        const floors = new Map(bundle.floors.map((f) => [f.id, f]));
        for (const id of res.nodeIds) {
          const n = nodes.get(id)!, z = nodeDisplayZ(n, floors.get(n.floorId)).z;
          console.log(`node ${id}  floor ${n.floorId}  (${n.position.x.toFixed(1)}, ${n.position.y.toFixed(1)})  drawn z ${z.toFixed(2)}`);
        }
        // The route total sums the per-edge audits, so the elevator exemption applies to it too.
        const total = { violations: 0, samples: 0, offFloor: 0, noFloor: 0, wallHits: 0, maxAbsDzM: 0 };
        for (const step of res.steps) {
          const edge = bundle.edges.find((e) => e.id === step.edgeId)!;
          const a = auditPolyline(probe, edgePolyline(bundle, edge), { skipInteriorFloor: edge.mode === "elevator" });
          total.violations += violations(a); total.samples += a.samples; total.offFloor += a.offFloor; total.noFloor += a.noFloor;
          total.wallHits += a.wallHits; total.maxAbsDzM = Math.max(total.maxAbsDzM, a.maxAbsDzM);
          results.push({ station, edgeId: edge.id, sourceFile: sourceOf.get(edge.id) ?? "public", mode: edge.mode, lengthM: edge.lengthM ?? 0, ...a,
            ...(edge.attributes?.sceneGap === true ? { sceneGap: true as const } : {}) });
          console.log(`edge ${edge.id}  ${edge.mode}  ${sourceOf.get(edge.id) ?? "public"}  violations ${violations(a)} (off-floor ${a.offFloor}, no-floor ${a.noFloor}, wall ${a.wallHits})${a.worst ? `  first: ${a.worst}` : ""}`);
        }
        console.log(`route total: ${total.violations} violations over ${total.samples} samples (off-floor ${total.offFloor}, no-floor ${total.noFloor}, wall ${total.wallHits}, max |dz| ${total.maxAbsDzM.toFixed(2)} m)`);
        continue;
      }
      for (const edge of bundle.edges) {
        const sourceFile = sourceOf.get(edge.id);
        if (!sourceFile && !all) continue;
        const a = auditPolyline(probe, edgePolyline(bundle, edge), { skipInteriorFloor: edge.mode === "elevator" });
        results.push({ station, edgeId: edge.id, sourceFile: sourceFile ?? "public", mode: edge.mode, lengthM: edge.lengthM ?? 0, ...a,
          ...(edge.attributes?.sceneGap === true ? { sceneGap: true as const } : {}) });
      }
      const mine = results.filter((r) => r.station === station);
      const bad = mine.filter((r) => violations(r) > 0);
      console.log(`${station}: ${mine.length} edges audited, ${bad.length} with violations`);
      const byFile = new Map<string, [number, number]>();
      for (const r of mine) { const c = byFile.get(r.sourceFile) ?? [0, 0]; c[0]++; if (violations(r) > 0) c[1]++; byFile.set(r.sourceFile, c); }
      for (const [file, [n, b]] of byFile) console.log(`  ${file}: ${b}/${n} edges with violations`);
    }
    if (jsonOut) fs.writeFileSync(jsonOut, `${JSON.stringify(results, null, 1)}\n`);
    if (route) return;
    const ranked = results.filter((r) => violations(r) > 0).sort((a, b) => violations(b) - violations(a) || b.maxAbsDzM - a.maxAbsDzM);
    console.log(`\nworst ${Math.min(top, ranked.length)} edges:`);
    for (const r of ranked.slice(0, top))
      console.log(`${r.station}\t${r.edgeId}\t${r.sourceFile}\t${r.mode}\tviol ${violations(r)}/${r.samples}\toff ${r.offFloor} none ${r.noFloor} wall ${r.wallHits}\tmax|dz| ${r.maxAbsDzM.toFixed(2)}\t${r.worst}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0), (error) => { console.error(error instanceof Error ? error.stack : String(error)); process.exit(1); });
}
