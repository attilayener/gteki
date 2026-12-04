// Ikebukuro station scene (gteki.scene/0.1): PLATEAU B1 passages dressed for an L2 look.
// Truth stays in gteki/*.json; this file is presentation only and never adds routes.
// Uses ctx.THREE so it shares the explorer's three instance.
import type * as THREE_NS from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { markPostFxEmitter } from "@gteki/scene-api";
import { streamHeroZones, type HeroZone } from "@gteki/scene-api/hero-zones";
import { ENV_INTENSITY, createMaterials } from "./materials.ts";
import { type FinishManifest, loadFinishPacks } from "./finishes.ts";
import { buildFloorIndex, noseDistances, wallFloorAttribute } from "./geomattrs.ts";
import { buildSigns, LOW_TEXEL_SCALE, type SignSpec, type IdentityBoard } from "./signs.ts";
import { type AccessFences, buildAccessFences } from "./fences.ts";
import { type KitGraph, type KitManifest, loadKit } from "./kit.ts";
import { type CatalogPlacement, lazyKitCatalog } from "./kit_catalog_loader.ts";
import { type ColumnsFile, loadColumnKit } from "./kit_columns.ts";
import { type Opening, type Shop, loadShopKit } from "./kit_shops.ts";
import { loadSignKit } from "./kit_signs.ts";
import { buildCrowd, type Lane } from "./crowd.ts";
import { currentTimeBand } from "./time-band.ts";
import { createAmbience } from "./ambience.ts";
import { createStreetAmbience } from "./street-ambience.ts";
import { createZoneAcoustics, ZONE_ACOUSTICS } from "./zone-acoustics.ts";
import { createStationSound } from "./station-sound.ts";
import { CONTEXT_GLB, CONTEXT_ROAD_COLOR, contextVisibleAt, cutContextStairOpenings, createContextBlockers, createContextMaterial, dressContext, streetRenderY, trackCamera } from "./context.ts";
import { addLandmarks } from "./landmarks.ts";
import { loadN02Overlay } from "./n02_overlay.ts";
import crowdLanes from "./crowd_lanes.json";
import finishManifest from "./finishes.json";
import signage from "./signage.json";
import identity from "./identity.json";
import walkBridges from "./walk_bridges.json";
import underfloorBacking from "./underfloor_backing.json";
import accessFences from "./access_fences.json";
import kitManifest from "./kit/kit.json";
import kitPlacements from "./kit_placements.json";
import columnsFile from "./columns.json";
import shopPlacements from "./shop_placements.json";
import shopOpenings from "./shop_openings.json";
import interactionData from "./interactables.ts";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import graph from "../gteki/graph.json";
import litMeta from "../gteki/assets/ikebukuro_b1_lit.meta.json";

import type { AcousticZone, SceneContext, SpawnPoint, StationScene } from "@gteki/scene-api";
import { WALKER_BODY, buildWallProps, wallPropDrawRanges } from "@gteki/scene-api";
import { cutRegions, disposePortalCuts, type PortalCutResources } from "../../../apps/web/src/explorer/portalCut.ts";
import wallPropPlacements from "./wall-props.ts";

type ThreeNS = typeof THREE_NS;

/**
 * The overhead wayfinding signs are GTEki's own, generated from the route graph (desk-checked, not surveyed;
 * scene/signage.json), not placed at surveyed sign positions. The web app shows a hint when a scene declares this (#203 B14).
 */
export const generatedSignageFromGraph = true;

const GLB = "assets/ikebukuro_b1_lit.glb";
const GLB_FALLBACK = "assets/ikebukuro_b1.glb";
const LIGHTMAP = { high: "assets/ikebukuro_b1_lightmap.webp", low: "assets/ikebukuro_b1_lightmap_2k.webp" };

/** Art-direction trim on top of the physically decoded bake (fixture emission is bright; ~0.12 matches a ~600 lx concourse look). */
const LIGHTMAP_GAIN = 0.09;

/** Spawn suggestions: graph node + heading along the passage (compass degrees). */
const SPAWNS: { nodeId: string; headingDeg: number; label: string }[] = [
  { nodeId: "c_mid", headingDeg: 100, label: "中央通路 Central Passage" },
  { nodeId: "c_e2", headingDeg: 100, label: "東口方面 toward East exits" },
  { nodeId: "sp_e", headingDeg: 92, label: "南通路 South Passage (east)" },
  { nodeId: "n_h", headingDeg: 95, label: "北通路 North Passage (east)" },
  { nodeId: "w_c", headingDeg: 340, label: "西口地下広場 West Exit hall" },
  { nodeId: "sw_h", headingDeg: 110, label: "西口（南）地下広場 West Exit (South) hall" },
];

function splitPortals(THREE: ThreeNS, mesh: THREE_NS.Mesh, routes: [THREE_NS.Vector3, THREE_NS.Vector3][]) {
  // Horizontal openings above 31 m TP are the tops of exit stairs (street daylight);
  // everything else is an opening into space the open data does not model.
  const src = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const pos = src.getAttribute("position") as THREE_NS.BufferAttribute;
  const sky: number[] = [];
  const beyond: number[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), n = new THREE.Vector3();
  const triangle = new THREE.Triangle();
  const prisms = routes.map(([start, end]) => {
    const length = Math.hypot(end.x - start.x, end.z - start.z);
    const dx = length ? (end.x - start.x) / length : 1;
    const dz = length ? (end.z - start.z) / length : 0;
    const box = new THREE.Box3(
      new THREE.Vector3(0, Math.min(start.y, end.y), -0.75),
      new THREE.Vector3(length, Math.max(start.y, end.y) + WALKER_BODY.bodyTopM, 0.75),
    );
    return { start, dx, dz, box };
  });
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(pos, i + 1).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(pos, i + 2).applyMatrix4(mesh.matrixWorld);
    n.subVectors(c, b).cross(ab.subVectors(a, b)).normalize();
    const cy = (a.y + b.y + c.y) / 3;
    const isSky = Math.abs(n.y) > 0.9 && cy > 31;
    // Keep the full stair segment's foot-to-head span open, not just its midpoint.
    if (isSky && prisms.some(({ start, dx, dz, box }) => {
      for (const [src, dst] of [[a, triangle.a], [b, triangle.b], [c, triangle.c]] as const) {
        const x = src.x - start.x, z = src.z - start.z;
        dst.set(x * dx + z * dz, src.y, -x * dz + z * dx);
      }
      return box.intersectsTriangle(triangle);
    })) continue;
    const target = isSky ? sky : beyond;
    target.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  }
  const make = (arr: number[], band: boolean) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    if (band) g.setAttribute("band", new THREE.Float32BufferAttribute(openingBands(arr), 2));
    g.computeVertexNormals();
    return g;
  };
  return { sky: make(sky, false), beyond: make(beyond, true) };
}

/** Door triangles in world space, minus every door panel (connected by shared vertices) a route segment
 * crosses at walking height. */
function solidDoors(THREE: ThreeNS, mesh: THREE_NS.Mesh, routes: [THREE_NS.Vector3, THREE_NS.Vector3][]): THREE_NS.BufferGeometry {
  mesh.updateWorldMatrix(true, false);
  const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const src = g.attributes.position!;
  const v = new THREE.Vector3();
  const arr: number[] = [];
  for (let i = 0; i < src.count; i++) {
    v.fromBufferAttribute(src, i).applyMatrix4(mesh.matrixWorld);
    arr.push(v.x, v.y, v.z);
  }
  if (g !== mesh.geometry) g.dispose();
  const tris = arr.length / 9;
  const parent = Array.from({ length: tris }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const owner = new Map<string, number>();
  for (let t = 0; t < tris; t++) {
    for (let k = 0; k < 3; k++) {
      const o = t * 9 + k * 3;
      const key = `${arr[o]!.toFixed(2)},${arr[o + 1]!.toFixed(2)},${arr[o + 2]!.toFixed(2)}`;
      const prev = owner.get(key);
      if (prev === undefined) owner.set(key, t);
      else parent[find(t)] = find(prev);
    }
  }
  // 2D (x, z) segment intersection, inclusive.
  const cross = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number) => {
    const den = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
    if (Math.abs(den) < 1e-9) return false;
    const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / den;
    const u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  };
  const open = new Set<number>();
  for (let t = 0; t < tris; t++) {
    const r = find(t);
    if (open.has(r)) continue;
    const o = t * 9;
    const ylo = Math.min(arr[o + 1]!, arr[o + 4]!, arr[o + 7]!);
    const yhi = Math.max(arr[o + 1]!, arr[o + 4]!, arr[o + 7]!);
    for (const [a, b] of routes) {
      const y = (a.y + b.y) / 2;
      if (y + 1.8 < ylo || y + 0.1 > yhi) continue; // the triangle spans no body height on this segment
      if ([0, 1, 2].some((k) => {
        const p = o + k * 3, q = o + ((k + 1) % 3) * 3;
        return cross(a.x, a.z, b.x, b.z, arr[p]!, arr[p + 2]!, arr[q]!, arr[q + 2]!);
      })) {
        open.add(r);
        break;
      }
    }
  }
  const out: number[] = [];
  for (let t = 0; t < tris; t++) if (!open.has(find(t))) out.push(...arr.slice(t * 9, t * 9 + 9));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
  return geo;
}

/** Raycast-only world-space batches per face side, source and role. The explorer's triangle BVH
 * rejects distant triangles without scanning hundreds of tiles for each body/camera ray.
 * Keep roles (`userData.gteki_role`) so a hit tells a stair tread from floor. */
function raycastTiles(THREE: ThreeNS, meshes: THREE_NS.Object3D[], byRole = false): THREE_NS.Mesh<THREE_NS.BufferGeometry, THREE_NS.MeshBasicMaterial>[] {
  const sides = new Map<number, THREE_NS.MeshBasicMaterial>();
  const buckets = new Map<string, { side: number; role: string; source: string; pos: number[] }>();
  const v = new THREE.Vector3();
  for (const o of meshes) {
    const m = o as THREE_NS.Mesh;
    if (!m.isMesh) continue;
    m.updateWorldMatrix(true, false);
    const mat = m.material as THREE_NS.Material | THREE_NS.Material[];
    const side = Array.isArray(mat) ? THREE.DoubleSide : mat.side;
    const role = (m.userData.gteki_role as string | undefined) || m.name || (byRole ? "floor" : "collider");
    const source = (m.userData.gteki_source as string | undefined) || "plateau";
    const g = m.geometry;
    const src = g.attributes.position!;
    const idx = g.index;
    const n = idx ? idx.count : src.count;
    const tri: number[] = new Array(9);
    for (let i = 0; i + 2 < n; i += 3) {
      for (let k = 0; k < 3; k++) {
        v.fromBufferAttribute(src, idx ? idx.getX(i + k) : i + k).applyMatrix4(m.matrixWorld);
        tri[k * 3] = v.x; tri[k * 3 + 1] = v.y; tri[k * 3 + 2] = v.z;
      }
      const key = `${side}:${source}:${role}`;
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = { side, role, source, pos: [] }));
      b.pos.push(...tri);
    }
  }
  const out: THREE_NS.Mesh<THREE_NS.BufferGeometry, THREE_NS.MeshBasicMaterial>[] = [];
  for (const [, b] of [...buckets].sort(([a], [c]) => (a < c ? -1 : a > c ? 1 : 0))) {
    let mat = sides.get(b.side);
    if (!mat) sides.set(b.side, (mat = new THREE.MeshBasicMaterial({ side: b.side as THREE_NS.Side })));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    const t = new THREE.Mesh(geo, mat);
    t.userData.gteki_role = b.role;
    t.userData.gteki_source = b.source;
    t.visible = false;
    t.matrixAutoUpdate = false;
    t.updateMatrixWorld(true);
    out.push(t);
  }
  return out;
}

/** Per-vertex (bottom, top) height of the opening each triangle belongs to (connected by shared vertices). */
function openingBands(arr: number[]): number[] {
  const tris = arr.length / 9;
  const parent = Array.from({ length: tris }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const owner = new Map<string, number>();
  for (let t = 0; t < tris; t++) {
    for (let k = 0; k < 3; k++) {
      const o = t * 9 + k * 3;
      const key = `${arr[o]!.toFixed(2)},${arr[o + 1]!.toFixed(2)},${arr[o + 2]!.toFixed(2)}`;
      const prev = owner.get(key);
      if (prev === undefined) owner.set(key, t);
      else parent[find(t)] = find(prev);
    }
  }
  const lo = new Map<number, number>(), hi = new Map<number, number>();
  for (let t = 0; t < tris; t++) {
    const r = find(t);
    for (let k = 0; k < 3; k++) {
      const y = arr[t * 9 + k * 3 + 1]!;
      lo.set(r, Math.min(lo.get(r) ?? Infinity, y));
      hi.set(r, Math.max(hi.get(r) ?? -Infinity, y));
    }
  }
  const out: number[] = [];
  for (let t = 0; t < tris; t++) {
    const r = find(t);
    for (let k = 0; k < 3; k++) out.push(lo.get(r)!, hi.get(r)!);
  }
  return out;
}


/** Vertex positions of a mesh in world space (xyz per vertex). */
function worldPositions(THREE: ThreeNS, m: THREE_NS.Mesh): Float32Array {
  const src = m.geometry.attributes.position!;
  const out = new Float32Array(src.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < src.count; i++) {
    v.fromBufferAttribute(src, i).applyMatrix4(m.matrixWorld);
    out.set([v.x, v.y, v.z], i * 3);
  }
  return out;
}

/**
 * Shading data derived from the GLB's own surfaces (no geometry is changed): for walls and columns the walking
 * surface under every vertex (skirting and kick plates sit at a fixed height above the local floor), for stair
 * surfaces each vertex's distance from its tread's front edge (non-slip nosing). See geomattrs.ts.
 */
function attachSurfaceData(THREE: ThreeNS, byRole: Map<string, THREE_NS.Mesh[]>) {
  const floorTris: number[] = [];
  for (const m of [...(byRole.get("floor") ?? []), ...(byRole.get("stairs_ramps") ?? [])]) {
    const pos = worldPositions(THREE, m);
    const idx = m.geometry.index;
    const n = idx ? idx.count : pos.length / 3;
    for (let i = 0; i < n; i++) {
      const k = (idx ? idx.getX(i) : i) * 3;
      floorTris.push(pos[k]!, pos[k + 1]!, pos[k + 2]!);
    }
  }
  const floors = buildFloorIndex(floorTris);
  for (const role of ["wall", "barriers"])
    for (const m of byRole.get(role) ?? [])
      m.geometry.setAttribute("aFloorY", new THREE.BufferAttribute(wallFloorAttribute(worldPositions(THREE, m), m.geometry.index?.array ?? null, floors), 1));
  for (const m of byRole.get("stairs_ramps") ?? []) {
    const idx = m.geometry.index;
    m.geometry.setAttribute("aNose", new THREE.BufferAttribute(noseDistances(worldPositions(THREE, m), idx ? idx.array : null), 1));
  }
  return floors;
}

/** Small studio-like environment for reflections, built with ctx.THREE (no example imports). */
function makeEnvironment(THREE: ThreeNS, renderer: THREE_NS.WebGLRenderer) {
  const env = new THREE.Scene();
  env.background = new THREE.Color(0x2a2722);
  const panel = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.97, 0.92).multiplyScalar(6) });
  const strip = new THREE.BoxGeometry(0.6, 0.05, 6);
  for (let i = -3; i <= 3; i++) {
    const m = new THREE.Mesh(strip, panel);
    m.position.set(i * 2.2, 3, 0);
    env.add(m);
  }
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ color: 0x6b655c }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.6;
  env.add(floor);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(env, 0.02);
  strip.dispose();
  panel.dispose();
  floor.geometry.dispose();
  (floor.material as THREE_NS.Material).dispose();
  pmrem.dispose();
  return target; // caller disposes the render target (texture.dispose() alone leaks it)
}

/**
 * The walker's world, built once for the scene and, with stub materials, for the access replay
 * (pipeline/walker_replay.ts): the GLB's walkable and collider meshes by role, the solid doors, windows and
 * portal closures, the walk-bridge strips and the access-fence collider. Returned untiled; buildScene tiles them.
 * Nothing here touches the DOM, a renderer or a texture.
 */
export function assembleCollision(
  THREE: ThreeNS,
  gltfScene: THREE_NS.Object3D,
  o: {
    /** Material for a role (the scene's own; an access replay passes stubs with the same `roleSide`). */
    materialFor: (role: string) => THREE_NS.Material | undefined;
    toRenderer: (x: number, y: number, z: number) => THREE_NS.Vector3;
    enuToRenderer: (p: { x: number; y: number; z: number }) => readonly number[];
    fenceCollider: THREE_NS.Object3D;
  },
) {
  const { toRenderer } = o;
  const walkable: THREE_NS.Object3D[] = [];
  const colliders: THREE_NS.Object3D[] = [];
  const extra: THREE_NS.Mesh[] = [];
  const routeSegments = (graph as { edges: { verification: string; geometry: { x: number; y: number; z: number }[] }[] }).edges
    .filter((e) => e.verification === "verified")
    .flatMap((e) => e.geometry.slice(1).map((b, i): [THREE_NS.Vector3, THREE_NS.Vector3] => [toRenderer(e.geometry[i]!.x, e.geometry[i]!.y, e.geometry[i]!.z), toRenderer(b.x, b.y, b.z)]));
  const meshesByRole = new Map<string, THREE_NS.Mesh[]>();
  gltfScene.traverse((obj) => {
    const m = obj as THREE_NS.Mesh;
    if (!m.isMesh) return;
    const role = (m.userData.gteki_role as string) ?? m.name;
    m.userData.gteki_source = "plateau";
    meshesByRole.set(role, [...(meshesByRole.get(role) ?? []), m]);
    if (role === "portals") {
      const { sky, beyond } = splitPortals(THREE, m, routeSegments);
      const beyondMesh = new THREE.Mesh(beyond, o.materialFor("portal_beyond"));
      beyondMesh.userData.gteki_role = "portal_beyond";
      beyondMesh.userData.gteki_source = "boundary";
      // Nothing past these openings is modelled: block walker and camera there.
      colliders.push(beyondMesh);
      extra.push(new THREE.Mesh(sky, o.materialFor("portal_sky")), beyondMesh);
      m.visible = false;
      return;
    }
    const mat = o.materialFor(role);
    if (mat) m.material = mat;
    if (role === "floor" || role === "stairs_ramps") walkable.push(m);
    // Ceilings too: walker side-rays (0.45/1.25 m) never reach them, but they keep the follow camera inside.
    if (role === "wall" || role === "barriers" || role === "transport" || role === "ceiling") colliders.push(m);
    if (role === "doors" || role === "windows") {
      // Shopfront doors and glazing open onto unmodelled rooms and must be solid. A panel a verified
      // route passes through, such as an exit's doors, stays open.
      const solid = new THREE.Mesh(solidDoors(THREE, m, routeSegments), o.materialFor("portal_beyond"));
      solid.visible = false;
      solid.userData.gteki_role = `${role}_solid`;
      solid.userData.gteki_source = "boundary";
      colliders.push(solid);
      extra.push(solid);
    }
    m.matrixAutoUpdate = false;
  });

  // Invisible strips over hairline cracks between PLATEAU floor polygons (pipeline/build_walkfix.py):
  // without them a ground ray landing in a sliver finds nothing and the walker stalls mid-floor.
  let bridges: THREE_NS.Mesh<THREE_NS.BufferGeometry, THREE_NS.MeshBasicMaterial> | null = null;
  const quads = (walkBridges as { quads: number[][][] }).quads;
  if (quads.length) {
    const pos = new Float32Array(quads.length * 12);
    const idx: number[] = [];
    quads.forEach((q, i) => {
      q.forEach(([x, y, z], k) => pos.set(o.enuToRenderer({ x: x!, y: y!, z: z! }), i * 12 + k * 3));
      idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeBoundingSphere();
    bridges = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })); // winding varies per crack
    bridges.name = "walk_bridges";
    bridges.userData.gteki_role = "walk_bridges";
    bridges.userData.gteki_source = "procedural";
    bridges.visible = false;
    bridges.updateMatrixWorld(true);
    bridges.matrixAutoUpdate = false;
    walkable.push(bridges);
  }

  colliders.push(o.fenceCollider);
  return { walkable, colliders, extra, meshesByRole, bridges };
}

/** Raycast-only tiles of the walker's world: what `StationScene.walkable` and `.colliders` are. */
export function tileCollision(THREE: ThreeNS, world: { walkable: THREE_NS.Object3D[]; colliders: THREE_NS.Object3D[] }) {
  return { walkable: raycastTiles(THREE, world.walkable, true), colliders: raycastTiles(THREE, world.colliders) };
}

/** Split the two Central B1 caps out of the display draw after the collision tiles are built. */
function centralMouths(THREE: ThreeNS, beyond: THREE_NS.Mesh, material: THREE_NS.Material) {
  // Surveyed left and right jambs in renderer XZ, with their sill and lintel heights.
  const profiles = [
    { left: [97.674, -19.130], right: [95.679, -14.466], bottom: 27.790, top: 29.775, west: false },
    { left: [-61.564, -84.592], right: [-58.820, -90.975], bottom: 28.669, top: 29.875, west: true },
  ].map(p => {
    const dx = p.right[0]! - p.left[0]!, dz = p.right[1]! - p.left[1]!;
    const span = Math.hypot(dx, dz);
    return { ...p, span, rx: dx / span, rz: dz / span };
  });
  const geometry = beyond.geometry;
  const position = geometry.attributes.position!;
  const ordinary: number[] = [], points: number[] = [], heights: number[] = [], mouth: number[] = [];
  for (let i = 0; i < position.count; i += 3) {
    const vertices = [i, i + 1, i + 2];
    const profile = profiles.find(({ left, bottom, top, span, rx, rz }) => vertices.every(j => {
      const x = position.getX(j) - left[0]!, z = position.getZ(j) - left[1]!;
      const across = x * rx + z * rz;
      return Math.abs(x * rz - z * rx) < .01 && across >= -.01 && across <= span + .01 &&
        position.getY(j) >= bottom - .01 && position.getY(j) <= top + .01;
    }));
    if (!profile) {
      ordinary.push(...vertices);
      continue;
    }
    const { left, span, rx, rz, bottom, top, west } = profile;
    for (const j of vertices) {
      const x = position.getX(j), y = position.getY(j), z = position.getZ(j);
      points.push(x, y, z);
      heights.push(bottom, top);
      const across = (x - left[0]!) * rx + (z - left[1]!) * rz - span / 2;
      mouth.push(across, west ? -span / 2 : span / 2, rx, rz);
    }
  }
  geometry.setIndex(ordinary);
  const caps = new THREE.BufferGeometry();
  caps.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  caps.setAttribute("band", new THREE.Float32BufferAttribute(heights, 2));
  caps.setAttribute("mouth", new THREE.Float32BufferAttribute(mouth, 4));
  caps.computeVertexNormals();
  const mesh = new THREE.Mesh(caps, material);
  mesh.userData = { ...beyond.userData };
  return mesh;
}

/** Distant view through the Central west jambs. The surveyed passage takes over on approach. */
function centralWestView(THREE: ThreeNS, material: THREE_NS.Material) {
  const left = [-55.90, -76.30], right = [-54.17, -80.825];
  const bottom = 27.91, top = 29.81;
  const dx = right[0]! - left[0]!, dz = right[1]! - left[1]!;
  const span = Math.hypot(dx, dz);
  const points: number[] = [], band: number[] = [], mouth: number[] = [];
  for (const [x, y] of [[0, bottom], [1, bottom], [0, top], [1, top]]) {
    points.push(left[0]! + x! * dx, y!, left[1]! + x! * dz);
    band.push(bottom, top);
    mouth.push((x! - .5) * span, -span / 2, dx / span, dz / span);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  geometry.setAttribute("band", new THREE.Float32BufferAttribute(band, 2));
  geometry.setAttribute("mouth", new THREE.Float32BufferAttribute(mouth, 4));
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "central-west-distance-view";
  mesh.visible = false;
  return mesh;
}

/** Clear the surveyed side faces, ceiling fragments and daylight cap inside the x39 enclosure. */
function cutX39Shell(THREE: ThreeNS, root: THREE_NS.Object3D, toRenderer: (x: number, y: number, z: number) => THREE_NS.Vector3) {
  const bounds = new THREE.Box3().setFromPoints([toRenderer(168.1, -178.31, 29.85), toRenderer(176.35, -182.55, 35.05)]);
  const { min, max } = bounds;
  const resources: PortalCutResources = { geometries: [], materials: [], portalMeshes: new Map(), originals: new Map(), clippedMeshes: [], instances: [] };
  cutRegions(root, [{
    key: bounds, bounds, clip: null,
    planes: [p => p.x - min.x, p => max.x - p.x, p => p.y - min.y, p => max.y - p.y, p => p.z - min.z, p => max.z - p.z],
    accepts: () => true,
    rejectsMesh: mesh => !["wall", "ceiling", "portals"].includes(mesh.userData.gteki_role ?? mesh.name),
    admits: (_piece, mesh, triangle) => (mesh.userData.gteki_role ?? mesh.name) !== "portals" ||
      (triangle[0]!.y > 31 && triangle.every(p => Math.abs(p.y - triangle[0]!.y) < 0.01)),
  }], resources, new Set(), false);
  return resources;
}

/** Approximate enclosure panels around the surveyed exit flights, in ENU metres. */
function exitStairEnclosures(THREE: ThreeNS, toRenderer: (x: number, y: number, z: number) => THREE_NS.Vector3, low: boolean) {
  const positions: number[] = [], colors: number[] = [];
  const roof = new THREE.Color(0xc1beb7), wall = new THREE.Color(0xaaa79f);
  const lamp = new THREE.Color(1.5, 1.4, 1.25);
  const slab = new THREE.Color(0xb3b3ae);
  if (!low) {
    roof.multiplyScalar(1.55);
    lamp.multiplyScalar(2);
  }
  const panel = (a: THREE_NS.Vector3, b: THREE_NS.Vector3, c: THREE_NS.Vector3, d: THREE_NS.Vector3, color: THREE_NS.Color) => {
    for (const p of [a, b, c, a, c, d]) {
      positions.push(p.x, p.y, p.z);
      colors.push(color.r, color.g, color.b);
    }
  };

  // x35: from the open street mouth above the follow camera down to the existing concourse ceiling.
  // The wider side also covers the escalators parallel to these flights.
  const x35 = (along: number, across: number, height: number) =>
    toRenderer(154 - 0.792 * along + 0.611 * across, 18.5 + 0.611 * along + 0.792 * across, height);
  const profile = [[-3.4, 34.05, 31], [0, 34.05, 31], [4.6, 32.2, 28.8], [10.4, 29.43, 26.8]] as const;
  for (let i = 1; i < profile.length; i++) {
    const [a, topA, baseA] = profile[i - 1]!;
    const [b, topB, baseB] = profile[i]!;
    panel(x35(a, -4.15, topA), x35(b, -4.15, topB), x35(b, 1.7, topB), x35(a, 1.7, topA), roof);
    for (const side of [-4.15, 1.7]) {
      panel(x35(a, side, baseA), x35(b, side, baseB), x35(b, side, topB), x35(a, side, topA), wall);
    }
    for (const offset of [-0.78, 0.78]) {
      panel(x35(a, offset - 0.045, topA - 0.025), x35(b, offset - 0.045, topB - 0.025),
        x35(b, offset + 0.045, topB - 0.025), x35(a, offset + 0.045, topA - 0.025), lamp);
    }
  }
  // Continue the sightline past the end of the x35 canopy into daylight.
  // The underside faces the stairs, leaving the street and overview open from above.
  const skyGeometry = new THREE.BufferGeometry().setFromPoints([
    x35(-12, -4.15, 34.05), x35(-3.4, -4.15, 34.05), x35(-3.4, 1.7, 34.05),
    x35(-12, -4.15, 34.05), x35(-3.4, 1.7, 34.05), x35(-12, 1.7, 34.05),
  ]);
  skyGeometry.computeVertexNormals();
  const x35Daylight = new THREE.Mesh(skyGeometry, new THREE.MeshBasicMaterial({ color: new THREE.Color(0.86, 0.92, 1.0) }));
  x35Daylight.name = "ikebukuro-x35-daylight";

  // x39: enclose the upper switchback up to the open street mouth at the east end.
  const x39 = (x: number, y: number, height = 35.05) => toRenderer(x, y, height);
  panel(x39(168.1, -177), x39(176.35, -177), x39(176.35, -182.55), x39(168.1, -182.55), roof);
  panel(x39(168.1, -177, 29.3), x39(168.1, -182.55, 29.3), x39(168.1, -182.55), x39(168.1, -177), wall);
  panel(x39(168.1, -182.55, 29.3), x39(176.35, -182.55, 29.3), x39(176.35, -182.55), x39(168.1, -182.55), wall);
  // The north side follows the upper stair edge and meets the surveyed ceiling
  // of the lower flight at 31.84 m, leaving the passage below it clear.
  panel(x39(168.1, -178.31, 31.84), x39(176.35, -178.31, 31.84), x39(176.35, -178.31), x39(168.1, -178.31), wall);
  panel(x39(176.35, -178.31, 29.3), x39(176.35, -182.55, 29.3), x39(176.35, -182.55, 32.79), x39(176.35, -178.31, 32.79), wall);
  for (const y of [-178.4, -181.25]) {
    panel(x39(169.2, y, 35.025), x39(173.6, y, 35.025), x39(173.6, y + 0.09, 35.025), x39(169.2, y + 0.09, 35.025), lamp);
  }

  // The surveyed treads and risers are open underneath and at their sides. Close the exposed
  // upper flights with a smooth soffit, stringer faces and a landing fascia below the walking surface.
  const stairSlab = (topLeft: THREE_NS.Vector3, topRight: THREE_NS.Vector3, footLeft: THREE_NS.Vector3, footRight: THREE_NS.Vector3) => {
    const below = (p: THREE_NS.Vector3) => p.clone().setY(p.y - 0.32);
    const a = below(topLeft), b = below(topRight), c = below(footLeft), d = below(footRight);
    panel(a, b, d, c, slab);
    panel(topLeft, a, c, footLeft, slab);
    panel(topRight, footRight, d, b, slab);
    panel(topLeft, topRight, b, a, slab);
  };
  stairSlab(x35(-0.035, -0.94, 31.265), x35(-0.035, 0.96, 31.265),
    x35(4.28, -0.94, 29.25), x35(4.28, 0.96, 29.25));
  const topLeft = x39(172.46, -178.32, 32.645), topRight = x39(173.02, -179.78, 32.645);
  const footLeft = x39(170.79, -178.48, 31.57), footRight = x39(171.36, -179.94, 31.57);
  stairSlab(topLeft, topRight, footLeft, footRight);
  stairSlab(x39(171.302, -179.986, 31.07), x39(170.414, -181.159, 31.07),
    x39(172.545, -180.926, 30.01), x39(171.657, -182.1, 30.01));

  // Join the surveyed x39 tread to the street approach, leaving the lower turn open to the south.
  const a = topLeft.clone().setY(32.79), b = topRight.clone().setY(32.79);
  panel(a, b, topRight, topLeft, slab);
  const eastNorth = x39(176.35, -178.31, 32.79), eastSouth = x39(176.35, -182.55, 32.79);
  panel(b, eastSouth, eastSouth.clone().setY(32.47), b.clone().setY(32.47), wall);
  const thresholdStart = positions.length;
  panel(a, eastNorth, eastSouth, b, slab);
  // Continue the lower landing under the stair stringer to the south wall.
  panel(x39(168.1, -178.31, 29.84), x39(172.9, -178.31, 29.84),
    x39(172.9, -182.55, 29.84), x39(168.1, -182.55, 29.84), slab);
  panel(x39(172.9, -181.15, 29.84), x39(173.9, -181.15, 29.84),
    x39(173.9, -182.55, 29.84), x39(172.9, -182.55, 29.84), slab);
  // Continue the x35 upper tread back to the canopy mouth across the street landing.
  panel(x35(-3.4, -4.15, 31.265), x35(-0.035, -4.15, 31.265),
    x35(-0.035, 1.7, 31.265), x35(-3.4, 1.7, 31.265), slab);
  const thresholdGeometry = new THREE.BufferGeometry();
  thresholdGeometry.setAttribute("position", new THREE.Float32BufferAttribute(positions.slice(thresholdStart), 3));
  const threshold = new THREE.Mesh(thresholdGeometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  threshold.userData.gteki_role = "stairs_ramps";

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  mesh.name = "ikebukuro-exit-stair-enclosures";
  mesh.add(x35Daylight);
  // The visual shell joins the root after the stairwell cut. Its matching camera target
  // stays outside that cut, so the follow boom cannot cross a panel.
  const blocker = mesh.clone(false);
  blocker.userData.gteki_role = "camera_blocker";
  blocker.userData.gteki_source = "procedural";

  // The surveyed treads have no handrails. Follow their edges instead of the
  // graph's wider switchback, whose generic guards bridge adjacent flights.
  const railGeometry = new THREE.CylinderGeometry(0.026, 0.026, 1, 8);
  const railMaterial = new THREE.MeshBasicMaterial({ color: 0x929a9e });
  const rail = (from: THREE_NS.Vector3, to: THREE_NS.Vector3) => {
    const section = new THREE.Mesh(railGeometry, railMaterial);
    section.userData.gteki_role = "stairs_ramps";
    const direction = to.clone().sub(from);
    section.position.copy(from).lerp(to, 0.5);
    section.scale.y = direction.length();
    section.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
    mesh.add(section);
  };
  const raised = (p: THREE_NS.Vector3) => p.clone().add(new THREE.Vector3(0, 0.9, 0));
  rail(raised(b), raised(eastSouth));
  for (const point of [b, b.clone().lerp(eastSouth, 0.5), eastSouth]) rail(point, raised(point));
  for (const inset of [0.06, 0.94]) {
    const top = topLeft.clone().lerp(topRight, inset);
    const foot = footLeft.clone().lerp(footRight, inset);
    rail(raised(top), raised(foot));
    rail(top, raised(top));
    rail(foot, raised(foot));
  }
  // Match the opaque, two-sided shell in the desktop depth pass. Alpha zero marks the
  // enclosure as matte in the floor-reflection pass while keeping its normals and depth.
  const normal = new THREE.MeshNormalMaterial({
    side: THREE.DoubleSide, blending: THREE.NoBlending, transparent: true, opacity: 0,
  });
  normal.allowOverride = false;
  const x39LandingGuard = { a: { x: b.x, y: -b.z }, b: { x: eastSouth.x, y: -eastSouth.z }, zMin: b.y, zMax: raised(b).y,
    source: "procedural", role: "barriers" };
  return { mesh, blocker, normal, threshold, railGeometry, railMaterial, x35Daylight, x39LandingGuard };
}

export async function buildScene(ctx: SceneContext): Promise<StationScene> {
  const THREE = ctx.THREE;
  const low = ctx.quality === "low";
  const toRenderer = (x: number, y: number, z: number) => new THREE.Vector3(...ctx.enuToRenderer({ x, y, z }));
  // Kit finish packs (scene/finishes.json, empty today): a role without one keeps its procedural texture.
  const finishes = await loadFinishPacks(THREE, ctx, finishManifest as FinishManifest, low);
  const mats = createMaterials(THREE, low, finishes.packs, ctx.previewNext);
  if (ctx.previewNext && !low) markPostFxEmitter(mats.byRole.light_fixtures);
  const root = new THREE.Group();
  root.name = "ikebukuro";
  // These flights have surveyed stair meshes. Keep the generated support, but omit the overlapping
  // display stairs, suspended connector lights and short rail sections.
  root.userData.modelledStairEdges = ["w_n__x18", "e_low__x35", "s39_f__x39"];
  root.userData.modelledStairwellSlabEdges = ["s39_f__x39"];
  root.userData.modelledStairwellRailEdges = ["s39_f__x39"];
  const { mesh: stairEnclosures, blocker: stairEnclosureBlocker, normal: stairEnclosureNormal, threshold, railGeometry, railMaterial, x35Daylight, x39LandingGuard } =
    exitStairEnclosures(THREE, toRenderer, low);
  root.userData.gteki_gtao_depth_twins = [{ mesh: stairEnclosures, twin: stairEnclosureNormal, original: stairEnclosures.material }];

  let gltf: GLTF;
  let baked = true;
  try {
    gltf = await ctx.loadGlb(GLB);
  } catch {
    gltf = await ctx.loadGlb(GLB_FALLBACK);
    baked = false;
  }
  gltf.scene.updateMatrixWorld(true);
  const x39Cut = cutX39Shell(THREE, gltf.scene, toRenderer);
  // Kit pieces (scene/kit/kit.json, tier by quality): visual-only instances on data the station already has.
  // They never enter `walkable` or `colliders`; a piece that fails to load leaves the procedural label board.
  // The three JR gate nodes get one REPRESENTATIVE array each (aisle count and orientation unverified; see kit.ts).
  const kit = await loadKit(THREE, ctx, kitManifest as KitManifest, (accessFences as AccessFences).marks, low, graph as unknown as KitGraph);
  const centralKit = ctx.previewNext ? (await import("./central-kit.ts")).default : null;
  const columns = (columnsFile as unknown as ColumnsFile).columns;
  const columnKit = await loadColumnKit(THREE, ctx, kitManifest as KitManifest,
    centralKit ? columns.filter(c => !centralKit.columns.has(c.id)) : columns, low);
  // Curated shopfronts (#209): visual only, in the surveyed PLATEAU openings; they never enter the walker's world.
  const shopKit = await loadShopKit(THREE, ctx, kitManifest as KitManifest,
    [...(shopPlacements as unknown as { shops: Shop[] }).shops, ...(ctx.privateShops?.shops ?? [])] as Shop[],
    [...(shopOpenings as unknown as { openings: Opening[] }).openings, ...(ctx.privateShops?.openings ?? [])] as Opening[], low);
  // Phones keep the sign frames but not their rods: with rods all 119 frames are ~40k triangles, without ~19k.
  const signKit = await loadSignKit(THREE, ctx, kitManifest as KitManifest, low, { omitPhoneRods: true });
  const fences = buildAccessFences(THREE, accessFences as AccessFences, toRenderer, kit.railed);
  const { walkable, colliders, extra, meshesByRole, bridges } = assembleCollision(THREE, gltf.scene, {
    materialFor: (role) => mats.byRole[role],
    toRenderer,
    enuToRenderer: ctx.enuToRenderer,
    fenceCollider: fences.collider,
  });
  const floors = attachSurfaceData(THREE, meshesByRole);
  root.add(gltf.scene, ...extra);
  const backingPositions = underfloorBacking.triangles.flatMap(({ enu }) => enu.flatMap(([x, y, z]) =>
    ctx.enuToRenderer({ x: x!, y: y!, z: z! })));
  const backingGeometry = new THREE.BufferGeometry();
  backingGeometry.setAttribute("position", new THREE.Float32BufferAttribute(backingPositions, 3));
  backingGeometry.computeVertexNormals();
  backingGeometry.computeBoundingSphere();
  const backingMaterial = mats.byRole.floor!.clone() as THREE_NS.MeshStandardMaterial;
  backingMaterial.side = THREE.DoubleSide;
  backingMaterial.lightMap = null;
  const backing = new THREE.Mesh(backingGeometry, backingMaterial);
  backing.name = "underfloor_backing";
  backing.userData.gteki_role = "underfloor_backing";
  backing.userData.gteki_source = "plateau";
  backing.matrixAutoUpdate = false;
  root.add(backing);
  if (bridges) root.add(bridges);

  // Surveyed floor outside the routable areas (e.g. the JR-Tobu passage, possibly a fare-paid transfer
  // concourse) has no verified access: it stays visible, but their outline is fenced and labelled.
  root.add(fences.visual, fences.collider);

  // Neutral decorative wall props (#858 item 12): one merged mesh (one draw; the interactive machine's reaction
  // shares that draw) and one invisible box collider per prop for the walker.
  const wallProps = buildWallProps(THREE, mergeGeometries, toRenderer, wallPropPlacements, "ikebukuro");
  root.add(wallProps);
  const propColliderMaterial = new THREE.MeshBasicMaterial({ visible: false });
  const propColliders: THREE_NS.Mesh[] = [];
  for (const p of wallPropPlacements) {
    const height = p.kind === "kiosk" ? 2 : 1.85;
    const geometry = new THREE.BoxGeometry(p.w, height, p.d);
    const centre = toRenderer(p.wall[0] + p.n[0] * (p.d / 2 - 0.02), p.wall[1] + p.n[1] * (p.d / 2 - 0.02), p.z + height / 2);
    geometry.rotateY(Math.atan2(p.n[0], -p.n[1]));
    geometry.translate(centre.x, centre.y, centre.z);
    const collider = new THREE.Mesh(geometry, propColliderMaterial);
    collider.name = `wall-prop-collider:${p.id}`;
    collider.userData.gteki_role = "collider";
    collider.userData.gteki_source = "procedural";
    propColliders.push(collider);
    colliders.push(collider);
  }

  // Street-level context buildings (#39): visual only, so they never join walkable or colliders (and
  // assembleCollision never sees them). They do stop the follow camera, through separate low-poly blockers
  // (context.ts) that the explorer reads once at resolve, so they exist now and fill when the context arrives.
  // The explorer has no context slot, so the gate is station-side: the
  // group is in the scene only while the camera is at street height and the scene is fogged (see context.ts),
  // which keeps underground draws exactly as before and keeps it out of the overview's framing box. It loads in the
  // background (it is only ever seen at street level, so the station is walkable before it arrives) and fails soft:
  // no file, no layer.
  const streetY = streetRenderY(ctx.bundle.floors);
  const streetFloors = new Set(ctx.bundle.floors.filter((f) => f.ordinal === 0 && !f.intermediate).map((f) => f.id));
  const contextBlockers = createContextBlockers(
    THREE,
    ctx.bundle.nodes.filter((n) => streetFloors.has(n.floorId)).map((n) => toRenderer(n.position.x, n.position.y, n.position.z ?? 0)),
  );
  let context: THREE_NS.Object3D | null = null;
  let contextMaterial: THREE_NS.Material | null = null;
  let contextRoadMaterial: THREE_NS.Material | null = null;
  let disposeLandmarks: (() => void) | null = null;
  let disposed = false;
  // The flat railway ribbons cut blue bands across the preview's continuous ground.
  const n02Overlay = ctx.previewNext ? null : loadN02Overlay(THREE, ctx, root);
  const contextReady = ctx.loadGlb(CONTEXT_GLB[ctx.quality]).then(
    async (loaded) => {
      const material = createContextMaterial(THREE, { streetY, facade: true });
      const roadMaterial = createContextMaterial(THREE, { color: CONTEXT_ROAD_COLOR });
      if (ctx.previewNext) roadMaterial.fog = false;
      dressContext(loaded.scene, material, roadMaterial);
      if (ctx.previewNext) disposeLandmarks = await addLandmarks(ctx, loaded.scene, roadMaterial);
      await cutContextStairOpenings(THREE, loaded.scene, ctx.bundle);
      if (disposed) {
        disposeLandmarks?.();
        loaded.scene.traverse((o) => (o as THREE_NS.Mesh).geometry?.dispose());
        material.dispose();
        roadMaterial.dispose();
        return;
      }
      loaded.scene.name = "street-context";
      // This subtree draws Ikebukuro's own (PLATEAU) road surface, so the explorer's pavement plane yields (#181).
      loaded.scene.userData.gteki_street_surface = true;
      loaded.scene.visible = false;
      contextBlockers.fill(loaded.scene);
      context = loaded.scene;
      contextMaterial = material;
      contextRoadMaterial = roadMaterial;
    },
    () => undefined,
  );
  // The camera is read from a mesh drawn every frame anyway (the floor), so the gate costs no draw call.
  const probe = meshesByRole.get("floor")?.[0] ?? [...meshesByRole.values()].flat()[0] ?? null;
  const cameraTrack = probe ? trackCamera(probe) : null;
  let jrContextCut = false;
  const setContext = (show: boolean) => {
    n02Overlay?.setVisible(show && context !== null);
    if (!context) return;
    if (ctx.previewNext && show && !jrContextCut) {
      const cut = root.getObjectByName("jr-platform-preview")?.userData.cutStreetContext;
      if (cut) {
        cut(context, contextBlockers.meshes);
        jrContextCut = true;
      }
    }
    if (show && context.parent !== root) root.add(context);
    else if (!show && context.parent === root) root.remove(context);
    context.visible = show;
    contextBlockers.setActive(show);
  };

  // Lightmap (baked by pipeline/blender_bake_lighting.py, TEXCOORD_1). Falls back to a hemisphere rig.
  let lightmap: THREE_NS.Texture | null = null;
  if (baked) {
    try {
      // WebP (from the bake PNG) stores (L / scale)^(1/2.2); sRGB decode approximates the 2.2 gamma. Cycles bakes
      // "diffuse light" (outgoing = albedo * L) while three computes irradiance * albedo / PI.
      const meta = litMeta as { encoding: { scale: number } };
      lightmap = await ctx.loadTexture(LIGHTMAP[ctx.quality], { colorSpace: "srgb", flipY: false });
      if (low) {
        const source = lightmap.image as HTMLImageElement;
        const canvas = document.createElement("canvas");
        canvas.width = source.width / 2;
        canvas.height = source.height / 2;
        canvas.getContext("2d", { willReadFrequently: true })!.drawImage(source, 0, 0, canvas.width, canvas.height);
        lightmap.image = canvas;
        lightmap.needsUpdate = true;
      }
      lightmap.channel = 1;
      mats.setLightmap(lightmap, meta.encoding.scale * Math.PI * LIGHTMAP_GAIN);
    } catch {
      lightmap = null;
    }
  }
  root.add(new THREE.HemisphereLight(0xfff4e6, 0x5a544b, lightmap ? 0.06 : 1.35));

  // Reflections for the glossy floor and stainless details.
  const envTarget = makeEnvironment(THREE, ctx.renderer);
  const env = envTarget.texture;
  // Every baked material gets its own envMap so an explorer-level scene.environment never double-lights it.
  for (const role of ["floor", "barriers", "transport", "wall", "stairs_ramps", "ceiling", "floor_elements"]) {
    const m = mats.byRole[role] as THREE_NS.MeshStandardMaterial;
    m.envMap = env;
    // Brushed-steel escalators need visible reflections: the baked lightmap only lights the diffuse part.
    m.envMapIntensity = ENV_INTENSITY[role] ?? 0.2;
  }

  const builtKit = kit.build(THREE, env, toRenderer);
  root.add(builtKit.group);
  root.add(columnKit.build(THREE, env, toRenderer).group);
  root.add(shopKit.build(THREE, env, toRenderer).group);
  // Surveyed stair/escalator dressing is visual only. Load after the attached scene's first frame, one GLB at a time.
  const catalogKit = lazyKitCatalog(THREE, ctx, (kitPlacements as unknown as { placements: CatalogPlacement[] }).placements, low, root, env, toRenderer);

  // Low quality paints signs at LOW_TEXEL_SCALE (~168 px/m) instead of 300: under a third of the texture memory, still legible at phone size.
  const signSpecs = (signage as { signs: SignSpec[] }).signs;
  const signs = buildSigns(THREE, centralKit ? signSpecs.filter(s => !centralKit.signs.has(s.id)) : signSpecs, toRenderer, ctx.renderer.capabilities.getMaxAnisotropy(), low ? LOW_TEXEL_SCALE : 1, ctx.renderer.capabilities.maxTextureSize,
    signKit.facePlaneM === undefined ? undefined : { facePlaneM: signKit.facePlaneM }, (identity as { boards: IdentityBoard[] }).boards);
  root.add(signs.group);
  root.add(signKit.build(THREE, env, toRenderer, signs.layouts).group);
  let centralLook: ReturnType<typeof import("./central-look.ts").buildCentralLook> | undefined;
  let centralB1: HeroZone | undefined;
  if (ctx.previewNext && baked) {
    const { applyCentralLook, buildCentralLook } = await import("./central-look.ts");
    centralLook = buildCentralLook(THREE, meshesByRole, floors, signs.layouts, (columnsFile as unknown as ColumnsFile).columns);
    mats.setCentralWallFinish();
    centralB1 = applyCentralLook(ctx, root, mats.byRole, centralLook);
  }

  // Ticket gates are the graph's `ticket_gate` nodes: commuters queue briefly at them (#627).
  const gateIds = (graph as { nodes: { id: string; kind?: string }[] }).nodes.filter((n) => n.kind === "ticket_gate").map((n) => n.id);
  const crowd = buildCrowd(THREE, (graph as { edges: Parameters<typeof buildCrowd>[1] }).edges, toRenderer, low ? 56 : 150, env, (crowdLanes as { lanes: Record<string, Lane> }).lanes, currentTimeBand(globalThis.location?.search, new Date()), gateIds);
  root.add(crowd.group);

  let zone: AcousticZone = "passage";
  let acoustics: ReturnType<typeof createZoneAcoustics> | null = null;
  let ambience: ReturnType<typeof createAmbience> | null = null;
  let streetAmbience: ReturnType<typeof createStreetAmbience> | null = null;
  let stationSound: ReturnType<typeof createStationSound> | null = null;
  const startAudio: NonNullable<StationScene["startAudio"]> = (audio) => {
    if (acoustics) return;
    acoustics = createZoneAcoustics(audio.context, audio.destination);
    ambience = createAmbience(audio.context, acoustics.input);
    streetAmbience = createStreetAmbience(audio.context, acoustics.input);
    // Station sound (#859): gates are ticket_gate nodes; with no escalator or platform nodes here,
    // announcements also come from the stairs and the approach chime is heard from behind the gates.
    const stationNodes = (graph as { nodes: { id: string; kind?: string; position: { x: number; y: number; z: number | null }; renderZ?: number }[] }).nodes;
    const siteAt = (n: { position: { x: number; y: number; z: number | null }; renderZ?: number }) =>
      toRenderer(n.position.x, n.position.y, n.position.z ?? n.renderZ ?? 0);
    const gateSites = stationNodes.filter((n) => n.kind === "ticket_gate");
    stationSound = createStationSound({
      context: audio.context,
      destination: acoustics.input,
      isMuted: audio.isMuted,
      stationNameJa: "池袋",
      sites: {
        gates: gateSites.map(siteAt),
        announce: stationNodes.filter((n) => n.kind === "ticket_gate" || n.kind === "stair_end").map(siteAt),
        chime: gateSites.map(siteAt),
      },
    });
  };
  if (ctx.audio) startAudio(ctx.audio);

  const nodes = new Map((graph as { nodes: { id: string; position: { x: number; y: number; z: number | null } }[] }).nodes.map((n) => [n.id, n]));
  const spawnPoints: SpawnPoint[] = [];
  for (const s of SPAWNS) {
    const p = nodes.get(s.nodeId)?.position;
    if (p && p.z !== null) spawnPoints.push({ x: p.x, y: p.y, z: p.z, headingDeg: s.headingDeg, nodeId: s.nodeId, label: s.label });
  }

  // Batch collision by role/source/side; the explorer prepares each batch's triangle BVH at load.
  const { walkable: walkTiles, colliders: colliderTiles } = tileCollision(THREE, { walkable, colliders });
  if (ctx.previewNext) {
    const beyond = extra.find(mesh => mesh.userData.gteki_role === "portal_beyond")!;
    const mouths = centralMouths(THREE, beyond, mats.byRole.central_mouth!);
    extra.push(mouths);
    root.add(mouths);
  }
  const disposeCentralKit = await centralKit?.install(ctx, root, meshesByRole, walkTiles, env, centralLook?.ceilingLift);
  let westView: ReturnType<typeof centralWestView> | undefined;
  let westViewDepth: THREE_NS.MeshBasicMaterial | undefined;
  const setCentralEastApproach = ctx.previewNext ? mats.centralEastApproach() : undefined;
  let centralEastActive = false;
  const viewDirection = new THREE.Vector3();
  const rayTiles = [...walkTiles, ...colliderTiles];
  // The stand point is 1.6 m toward the passage. Probe the authored floor and nearby
  // collision; if necessary, slide along the window in 0.1 m increments.
  const shop = (shopPlacements as unknown as { shops: Shop[] }).shops.find((s) => s.id === interactionData.shopId)!;
  const opening = (shopOpenings as unknown as { openings: Opening[] }).openings.find((o) => o.polygon_ids.some((id) => shop.openings.includes(id)))!;
  const angle = opening.normal_deg * Math.PI / 180;
  const nx = Math.cos(angle), ny = Math.sin(angle);
  const groundRay = new THREE.Raycaster(), wallRay = new THREE.Raycaster();
  root.updateMatrixWorld(true);
  let anchor = toRenderer(opening.centre[0] + nx * 1.6, opening.centre[1] + ny * 1.6, opening.base_z);
  for (let i = 0; i <= 40; i++) {
    const offset = i === 0 ? 0 : Math.ceil(i / 2) * 0.1 * (i % 2 ? 1 : -1);
    const p = toRenderer(opening.centre[0] + nx * 1.6 - ny * offset, opening.centre[1] + ny * 1.6 + nx * offset, opening.base_z);
    groundRay.set(p.clone().add(new THREE.Vector3(0, 1, 0)), new THREE.Vector3(0, -1, 0));
    groundRay.far = 1.5;
    const floor = groundRay.intersectObjects(walkTiles, true)[0];
    const clear = [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2].every((a) => {
      wallRay.set(p.clone().add(new THREE.Vector3(0, 0.8, 0)), new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
      wallRay.far = 0.3;
      return wallRay.intersectObjects(colliderTiles, true).length === 0;
    });
    if (floor && clear) { anchor = p; anchor.y = floor.point.y; break; }
  }
  const windowPos = toRenderer(...opening.centre);
  const parts: THREE_NS.BufferGeometry[] = [];
  const part = (width: number, height: number, depth: number, x: number, y: number, z: number, color: number) => {
    const geometry = new THREE.BoxGeometry(width, height, depth);
    geometry.translate(x, y, z);
    const c = new THREE.Color(color);
    const colors = new Float32Array(geometry.getAttribute("position").count * 3);
    for (let i = 0; i < colors.length; i += 3) { colors[i] = c.r; colors[i + 1] = c.g; colors[i + 2] = c.b; }
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    parts.push(geometry);
  };
  part(2.5, 0.05, 0.03, 0, 0.6, 0, 0xffd28a);
  part(2.5, 0.05, 0.03, 0, 1.8, 0, 0xffd28a);
  part(0.05, 1.15, 0.03, -1.225, 1.2, 0, 0xffd28a);
  part(0.05, 1.15, 0.03, 1.225, 1.2, 0, 0xffd28a);
  part(0.30, 0.38, 0.16, 0, 0.765, 0.08, 0xf4ead6);
  part(0.31, 0.08, 0.17, 0, 0.815, 0.08, 0x1f5a45);
  const geometry = mergeGeometries(parts)!;
  parts.forEach((part) => part.dispose());
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const reaction = new THREE.Mesh(geometry, material);
  reaction.position.copy(windowPos).add(new THREE.Vector3(nx * 0.16, 0, -ny * 0.16));
  reaction.rotation.y = Math.atan2(nx, -ny);
  reaction.visible = false;
  reaction.userData.gtekiInteractionId = shop.id;
  root.add(reaction);
  // The interactive wall prop (#858 item 12): decorative, never a POI. Its reaction is part of the same mesh's
  // index, so the station extends the draw range while the explorer shows the marker.
  const vending = wallPropPlacements.find((p) => p.interaction)!;
  const [vx, vy, vz] = ctx.enuToRenderer({ x: vending.wall[0] + vending.n[0] * (vending.d + 0.6), y: vending.wall[1] + vending.n[1] * (vending.d + 0.6), z: vending.z });
  const propMarkers = wallProps.children.filter((o) => typeof o.userData.gtekiInteractionId === "string");
  const propDraws = wallPropDrawRanges(wallProps);
  let propFull = false;
  const interactables = [
    { id: shop.id, kind: "shop", layer: "fictional" as const, simulated: true as const,
      anchor: { x: anchor.x, y: anchor.y, z: anchor.z }, radiusM: 0.9,
      steps: interactionData.steps, reward: interactionData.reward, once: interactionData.once },
    { id: vending.interaction!, kind: "vending", layer: "fictional" as const, simulated: true as const,
      anchor: { x: vx, y: vy, z: vz }, radiusM: 0.9,
      steps: [{ id: "look", seconds: 1.2 }, { id: "sit", seconds: 1.5 }, { id: "react", seconds: 2.0 }], once: false },
  ];
  // Match the haze on screen across the phone and desktop tone-mapping paths.
  const centralFog = low ? { color: 0xb2b0ab, near: 25, far: 85 } : { color: 0xcac7be, near: 25, far: 120 };
  const scene: StationScene = {
    root,
    interactables,
    walkable: [...walkTiles, threshold],
    colliders: colliderTiles,
    walls: [x39LandingGuard],
    cameraBlockers: [...contextBlockers.meshes, stairEnclosureBlocker],
    cameraGateAisles: builtKit.cameraGateAisles,
    spawnPoints,
    environment: {
      lighting: lightmap ? "scene" : "default",
      background: 0x0e0d0b,
      fog: { color: 0x1b1915, near: 25, far: low ? 120 : 180 },
      ...(centralB1 && { zoneFogAt: (position) => centralB1.approachBounds.containsPoint(position) ? centralFog : undefined }),
      exposure: 1.0,
    },
    // With a lightmap the hemisphere is only 0.06 and scene.environment is null, so the explorer's generated
    // meshes take this map to pick up any light at all (#1008).
    ...(lightmap ? { generatedMeshEnvMap: env } : {}),
    startAudio,
    setAcousticZone: (next: AcousticZone) => { zone = next; acoustics?.setZone(next); streetAmbience?.setZone(next); },
    settled: async () => { root.add(stairEnclosures); await catalogKit.settled(); await contextReady; },
    setCameraNearFade: (startM, endM) => crowd.setCameraNearFade(startM, endM),
    setCameraFocus: (p, sign, opening, avatar) => crowd.setCameraFocus(p?.x ?? null, p?.y, p?.z, sign, opening, avatar),
    update: (dt, elapsed, camera) => {
      if (setCentralEastApproach && camera) {
        const { x, z } = camera.position;
        camera.getWorldDirection(viewDirection);
        // Keep the original material programs outside the eastbound approach's shader blend.
        const active = .920 * x + .392 * z < -29 && Math.abs(-.392 * x + .920 * z + 52) < 13 &&
          .920 * viewDirection.x + .392 * viewDirection.z > .3;
        if (active !== centralEastActive) {
          setCentralEastApproach(active);
          centralEastActive = active;
        }
        const facing = -.927 * viewDirection.x - .375 * viewDirection.z;
        const across = Math.abs(-.375 * x + .927 * z + 53);
        const opacity = THREE.MathUtils.smoothstep(x, 5, 24) *
          (1 - THREE.MathUtils.smoothstep(across, 6, 13)) * THREE.MathUtils.smoothstep(facing, .55, .83);
        if (opacity > 0 && !westView) {
          westView = centralWestView(THREE, mats.centralWestViewMaterial());
          westViewDepth = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
          westViewDepth.allowOverride = false;
          root.userData.gteki_gtao_depth_twins.push({ mesh: westView, twin: westViewDepth, original: westView.material });
          extra.push(westView);
          root.add(westView);
        }
        if (westView) {
          westView.material.opacity = opacity;
          westView.visible = opacity > 0;
        }
      }
      // Attach the visual panels after the baked stairwell cuts have opened the surveyed shell.
      if (!stairEnclosures.parent) root.add(stairEnclosures);
      catalogKit.start();
      if (camera) catalogKit.update(camera);
      crowd.update(dt, elapsed);
      ambience?.update({ nearby: crowd.nearby(), openness: ZONE_ACOUSTICS[zone].openness });
      streetAmbience?.update();
      stationSound?.update(dt, camera);
      if (context && cameraTrack) {
        const seen = cameraTrack.read();
        // Preview cuts can leave the old floor probe undrawn. Use the supplied camera independently
        // of that probe; desktop normal/depth passes also have no fog, so read the host scene here.
        let host: THREE_NS.Object3D=root;while(host.parent)host=host.parent;
        setContext(ctx.previewNext && camera ? contextVisibleAt(camera.position.y, streetY, (host as THREE_NS.Scene).fog != null)
          : seen !== null && contextVisibleAt(seen.y, streetY, seen.fogged));
      }
      const full = propMarkers.some((o) => o.visible);
      if (full !== propFull) {
        propFull = full;
        wallProps.geometry.setDrawRange(0, full ? propDraws.full : propDraws.idle);
      }
    },
    dispose() {
      stairEnclosures.geometry.dispose();
      stairEnclosures.material.dispose();
      stairEnclosureNormal.dispose();
      railGeometry.dispose();
      railMaterial.dispose();
      x35Daylight.geometry.dispose();
      x35Daylight.material.dispose();
      threshold.geometry.dispose();
      threshold.material.dispose();
      geometry.dispose();
      material.dispose();
      wallProps.geometry.dispose();
      (wallProps.material as THREE_NS.Material).dispose();
      for (const collider of propColliders) collider.geometry.dispose();
      propColliderMaterial.dispose();
      stationSound?.dispose();
      ambience?.dispose();
      streetAmbience?.dispose();
      acoustics?.dispose();
      cameraTrack?.dispose();
      disposed = true;
      n02Overlay?.dispose();
      contextBlockers.dispose();
      disposeLandmarks?.();
      if (context) {
        setContext(false);
        context.traverse((o) => (o as THREE_NS.Mesh).geometry?.dispose());
        contextMaterial?.dispose();
        contextRoadMaterial?.dispose();
      }
      crowd.dispose();
      mats.dispose();
      westView?.material.dispose();
      westViewDepth?.dispose();
      centralLook?.lamps.dispose();
      centralLook?.joints.dispose();
      finishes.dispose();
      kit.dispose();
      columnKit.dispose();
      shopKit.dispose();
      catalogKit.dispose();
      signKit.dispose();
      signs.dispose();
      envTarget.dispose();
      lightmap?.dispose();
      disposeCentralKit?.();
      disposePortalCuts(x39Cut);
      gltf.scene.traverse((o) => (o as THREE_NS.Mesh).geometry?.dispose());
      for (const e of extra) e.geometry.dispose();
      bridges?.geometry.dispose();
      fences.dispose();
      bridges?.material.dispose();
      for (const t of rayTiles) t.geometry.dispose();
      for (const m of new Set(rayTiles.map((t) => t.material))) m.dispose();
    },
  };
  return centralB1 ? streamHeroZones(ctx, scene, [centralB1]) : scene;
}
