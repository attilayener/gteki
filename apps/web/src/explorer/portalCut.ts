import * as THREE from "three";
import { portalDepthAxis, portalWidthAxis, type Box } from "./greybox.ts";
import { clearClippedPortals, portalWallNormal, setClippedPortals } from "./raycast.ts";
import { currentBvh } from "./meshBvh.ts";
import { StaleRecipe, bytesOf, fnv1a, type MeshRecord, type RecipeHooks } from "./cutRecipe.ts";

/**
 * A polygon corner. A triangle corner names its index in the triangle (`corner`); a clipped corner is the lerp of
 * two parents at `t`. Attributes are computed only when a corner is written out (`componentOf`).
 */
type Vertex = { world: THREE.Vector3; corner?: number; a?: Vertex; b?: Vertex; t?: number };
export type Plane = (p: THREE.Vector3) => number;

/** A convex volume whose interior triangles are removed. Portals cut vertical faces; stairwells cut horizontal ones. */
export interface CutRegion {
  /** Bookkeeping key: `CutResources.portalMeshes` is filed under it. */
  key: object;
  bounds: THREE.Box3;
  /** Inside scores >= 0 on every plane. */
  planes: Plane[];
  /** GPU clip volume for the shared-mesh fallback; null means the region is always CPU-cut. */
  clip: THREE.Plane[] | null;
  accepts(normal: THREE.Vector3): boolean;
  /** Keep the shared boundary of a removed inclined face and its surviving pieces. */
  finishIncline?: boolean;
  /**
   * Optional mesh-only filter, asked once per mesh before any triangle work. True skips this region for that mesh; it
   * must be what `admits` would answer false to on every piece, and depend on the mesh alone.
   */
  rejectsMesh?(mesh: THREE.Object3D): boolean;
  /**
   * Optional filter, checked after `accepts`. It is called on each piece of a triangle that lies inside the region,
   * after clipping to the region's planes (`piece`), with the mesh and the whole triangle's world vertices. Only an
   * accepted piece is removed.
   */
  admits?(piece: readonly THREE.Vector3[], mesh: THREE.Object3D, triangle: readonly THREE.Vector3[]): boolean;
}

function planes(box: Box): Plane[] {
  const c = box.center, across = portalWidthAxis(box), depth = portalDepthAxis(box);
  return [
    p => box.width / 2 + p.clone().sub(c).dot(across),
    p => box.width / 2 - p.clone().sub(c).dot(across),
    p => box.depth / 2 + p.clone().sub(c).dot(depth),
    p => box.depth / 2 - p.clone().sub(c).dot(depth),
    p => p.y - c.y - 0.05,
    p => c.y + box.height - p.y,
  ];
}

/** The six outward-facing planes that define the GPU-discard volume. */
function clipVolume(box: Box): THREE.Plane[] {
  const across = portalWidthAxis(box), depth = portalDepthAxis(box);
  const normals = [across.clone().negate(), across.clone(), new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 1, 0), depth.clone().negate(), depth.clone()];
  const points = [box.center.clone().addScaledVector(across, -box.width / 2), box.center.clone().addScaledVector(across, box.width / 2), box.center.clone().add(new THREE.Vector3(0, 0.05, 0)), box.center.clone().add(new THREE.Vector3(0, box.height, 0)), box.center.clone().addScaledVector(depth, -box.depth / 2), box.center.clone().addScaledVector(depth, box.depth / 2)];
  return normals.map((normal, i) => new THREE.Plane().setFromNormalAndCoplanarPoint(normal, points[i]!));
}

function portalRegion(box: Box): CutRegion {
  const corners: THREE.Vector3[] = [], across = portalWidthAxis(box), depth = portalDepthAxis(box);
  const determinant = across.x * depth.z - across.z * depth.x;
  for (const a of [-1, 1]) for (const b of [-1, 1]) for (const y of [0, box.height]) {
    const w = a * box.width / 2, d = b * box.depth / 2;
    corners.push(box.center.clone().add(new THREE.Vector3((w * depth.z - across.z * d) / determinant, y, (across.x * d - w * depth.x) / determinant)));
  }
  return {
    key: box, bounds: new THREE.Box3().setFromPoints(corners), planes: planes(box), clip: clipVolume(box),
    accepts: normal => portalWallNormal(normal, box),
  };
}

function mix(a: Vertex, b: Vertex, t: number): Vertex {
  return { world: a.world.clone().lerp(b.world, t), a, b, t };
}

/** One component of a polygon corner, computed as `mix` would: a + (b - a) * t, down to the triangle's own attribute. */
function componentOf(v: Vertex, attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, n: number, corners: readonly number[]): number {
  if (v.corner !== undefined) return attr.getComponent(corners[v.corner]!, n);
  const a = componentOf(v.a!, attr, n, corners), b = componentOf(v.b!, attr, n, corners);
  return a + (b - a) * v.t!;
}

/** Mesh identity for a recipe: vertex count, FNV-1a of the position and index arrays, and of the world matrix. */
function meshKey(mesh: THREE.Mesh, geometry: THREE.BufferGeometry, position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): { count: number; hash: number; matrix: number } {
  const bytes = (a: ArrayLike<number>) => (ArrayBuffer.isView(a) ? bytesOf(a) : bytesOf(Float64Array.from(a)));
  let hash = fnv1a(bytes((position as THREE.BufferAttribute).array));
  if (geometry.index) hash = fnv1a(bytes(geometry.index.array), hash);
  return { count: position.count, hash, matrix: fnv1a(bytesOf(new Float64Array(mesh.matrixWorld.elements))) };
}

/** (u, v) of a polygon corner: its weights over the triangle's corners are (1 - u - v, u, v). Follows the same tree as `componentOf`. */
function baryUV(v: Vertex): [number, number] {
  if (v.corner !== undefined) return v.corner === 0 ? [0, 0] : v.corner === 1 ? [1, 0] : [0, 1];
  const [au, av] = baryUV(v.a!), [bu, bv] = baryUV(v.b!), t = v.t!;
  return [au + (bu - au) * t, av + (bv - av) * t];
}

/** Key of a 2 m x/z grid cell. */
const cellKey = (ix: number, iz: number): number => ix * 1_000_000 + iz;

/** Split a polygon into the two sides of a plane, preserving interpolated vertex attributes. */
function split(poly: Vertex[], plane: Plane): [Vertex[], Vertex[]] {
  const inside: Vertex[] = [], outside: Vertex[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const da = plane(a.world), db = plane(b.world);
    (da >= 0 ? inside : outside).push(a);
    if ((da >= 0) !== (db >= 0)) {
      const v = mix(a, b, da / (da - db));
      inside.push(v); outside.push(v);
    }
  }
  return [inside, outside];
}

type CutEdge = [THREE.Vector3, THREE.Vector3];

/** Return the overlapping portion of two edges on the same line, in the first edge's order. */
function edgeOverlap(from: THREE.Vector3, to: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): CutEdge | undefined {
  const axis = to.clone().sub(from);
  const length = axis.length();
  if (length < 1e-6) return;
  axis.divideScalar(length);
  const start = a.clone().sub(from), end = b.clone().sub(from);
  if (start.clone().cross(axis).lengthSq() > 1e-12 || end.clone().cross(axis).lengthSq() > 1e-12) return;
  const x = start.dot(axis), y = end.dot(axis);
  const lo = Math.max(0, Math.min(x, y)), hi = Math.min(length, Math.max(x, y));
  if (hi - lo > 1e-6) return [from.clone().addScaledVector(axis, lo), from.clone().addScaledVector(axis, hi)];
}

export interface PortalCutResources {
  geometries: THREE.BufferGeometry[]; materials: THREE.Material[]; portalMeshes: Map<object, THREE.Mesh[]>;
  originals: Map<THREE.Mesh, { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[] }>;
  clippedMeshes: THREE.Mesh[];
  instances: { owner: THREE.InstancedMesh; index: number; matrix: THREE.Matrix4; copy: THREE.Mesh }[];
}

export function disposePortalCuts(opts: PortalCutResources): void {
  for (const mesh of opts.clippedMeshes) clearClippedPortals(mesh);
  for (const { owner, index, matrix, copy } of opts.instances) { owner.setMatrixAt(index, matrix); owner.instanceMatrix.needsUpdate = true; owner.remove(copy); owner.boundingBox = null; owner.boundingSphere = null; }
  for (const [mesh, original] of opts.originals) { mesh.geometry = original.geometry; mesh.material = original.material; }
  for (const geometry of opts.geometries) geometry.dispose();
  for (const material of opts.materials) material.dispose();
}

export interface CutResult {
  cutTriangles: number; cutMs: number; cutMeshes: number; clipped: number; skipped: string[];
  clonedWalkable: number; clonedWalkableVertices: number[]; largeSharedVertices: number[];
  /** Removed triangles per region key. */
  perRegion: Map<object, number>;
  /** World heights of the removed triangles per region key. */
  heights: Map<object, number[]>;
  /** Maximum world height of each removed polygon, per region key. */
  maxHeights: Map<object, number[]>;
  inclinedEdges: Map<object, CutEdge[]>;
  /** Hash of the stable meshes in the recipe stage (FNV-1a; the offset basis when no mesh was reached). */
  meshKeysHash: number;
}

/** Side of a grid cell in x/z, for finding the regions near a triangle. */
const GRID_CELL_M = 2;

/** Regions filed under every 2 m x/z cell their bounds touch, so a triangle meets only the regions beside it. */
function regionGrid(regions: readonly CutRegion[]): Map<number, CutRegion[]> {
  const cells = new Map<number, CutRegion[]>();
  for (const region of regions) {
    if (region.bounds.isEmpty()) continue;
    const { min, max } = region.bounds;
    for (let ix = Math.floor(min.x / GRID_CELL_M); ix <= Math.floor(max.x / GRID_CELL_M); ix++) {
      for (let iz = Math.floor(min.z / GRID_CELL_M); iz <= Math.floor(max.z / GRID_CELL_M); iz++) {
        const key = cellKey(ix, iz);
        const list = cells.get(key);
        if (list) list.push(region); else cells.set(key, [region]);
      }
    }
  }
  return cells;
}

/**
 * Remove each region's interior from the meshes under `root` (or under any of several roots, for collision
 * proxies that sit outside the scene root), in render and collision alike. A mesh under two roots is cut once.
 * `clip` allows the render-only GPU fallback (portals); stairwells pass false, so a shared mesh is
 * always CPU-cut or reported as skipped.
 */
export function cutRegions(root: THREE.Object3D | readonly THREE.Object3D[], regions: readonly CutRegion[], opts: PortalCutResources, walkable: ReadonlySet<THREE.Object3D> = new Set(), clip = true, vertexLimit = Infinity, recipe?: RecipeHooks): CutResult {
  const started = performance.now();
  if (recipe && clip) throw new Error("a recipe cut never clips");
  const result: CutResult = { cutTriangles: 0, cutMs: 0, cutMeshes: 0, clipped: 0, skipped: [], clonedWalkable: 0, clonedWalkableVertices: [], largeSharedVertices: [], perRegion: new Map(), heights: new Map(), maxHeights: new Map(), inclinedEdges: new Map(), meshKeysHash: 0 };
  const roots: readonly THREE.Object3D[] = root instanceof THREE.Object3D ? [root] : root;
  for (const r of roots) r.updateWorldMatrix(true, true);
  const uses = new Map<THREE.BufferGeometry, number>();
  const listed = new Set<THREE.Object3D>();
  for (const r of roots) r.traverse(o => { listed.add(o); });
  for (const o of listed) { const m = o as THREE.Mesh; if (m.isMesh) uses.set(m.geometry, (uses.get(m.geometry) ?? 0) + 1); }
  const walkableCopies = new WeakSet<THREE.Mesh>();
  const grid = regionGrid(regions);
  const regionOrder = new Map(regions.map((region, index) => [region, index] as const));
  const meshRegions = (bounds: THREE.Box3): readonly CutRegion[] => {
    const x0 = Math.floor(bounds.min.x / GRID_CELL_M), x1 = Math.floor(bounds.max.x / GRID_CELL_M);
    const z0 = Math.floor(bounds.min.z / GRID_CELL_M), z1 = Math.floor(bounds.max.z / GRID_CELL_M);
    if ((x1 - x0 + 1) * (z1 - z0 + 1) >= regions.length) {
      return regions.filter(region => bounds.intersectsBox(region.bounds));
    }
    const matches = new Set<CutRegion>();
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const cell = grid.get(cellKey(x, z));
      if (cell) for (const region of cell) if (bounds.intersectsBox(region.bounds)) matches.add(region);
    }
    return [...matches].sort((a, b) => regionOrder.get(a)! - regionOrder.get(b)!);
  };
  const countRegion = (key: object) => result.perRegion.set(key, (result.perRegion.get(key) ?? 0) + 1);
  // Recipe: region index of each key, the running hash of the mesh stage, and the stage counter.
  const keyIndex = new Map((recipe?.keys ?? []).map((key, n) => [key, n] as const));
  let stage = 0, keysHash = 0x811c9dc5;
  // Visited once even when two roots share it; copies made during the walk are visited as before.
  const done = new Set<THREE.Object3D>();
  const visit = (o: THREE.Object3D) => {
    if (done.has(o)) return;
    done.add(o);
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingBox) return;
    const instance = mesh as THREE.InstancedMesh;
    if (instance.isInstancedMesh && !instance.boundingBox) instance.computeBoundingBox();
    const bounds = (instance.isInstancedMesh && instance.boundingBox ? instance.boundingBox : geometry.boundingBox).clone().applyMatrix4(mesh.matrixWorld);
    const relevant = meshRegions(bounds);
    if (!relevant.length) return;
    // Both paths would pay for a mesh this size: the instance copies as much as the full rebuild.
    const position = geometry.getAttribute("position");
    if (position && position.count > vertexLimit) {
      result.skipped.push(`${mesh.name || mesh.uuid}: ${position.count} vertices over ${vertexLimit}`); return;
    }
    // Animated instances (dynamic usage: escalator steps, doors, trains) are rewritten every frame: a frozen copy
    // would stay behind while the animation restores the original matrix.
    if (instance.isInstancedMesh && instance.instanceMatrix.usage === THREE.DynamicDrawUsage) {
      result.skipped.push(`${mesh.name || mesh.uuid}: animated instances`); return;
    }
    if (instance.isInstancedMesh) {
      const matrix = new THREE.Matrix4(), world = new THREE.Matrix4();
      for (let i = 0; i < instance.count; i++) {
        instance.getMatrixAt(i, matrix);
        world.multiplyMatrices(instance.matrixWorld, matrix);
        const instanceBounds = geometry.boundingBox.clone().applyMatrix4(world);
        if (!relevant.some(region => instanceBounds.intersectsBox(region.bounds))) continue;
        let material = instance.material;
        if (instance.instanceColor) {
          const tint = new THREE.Color(); instance.getColorAt(i, tint);
          const tinted = (source: THREE.Material) => {
            const clone = source.clone();
            const colored = clone as THREE.Material & { color?: THREE.Color };
            colored.color?.multiply(tint);
            opts.materials.push(clone); return clone;
          };
          material = Array.isArray(material) ? material.map(tinted) : tinted(material);
        }
        const copy = new THREE.Mesh(geometry, material);
        copy.name = instance.name; copy.matrixAutoUpdate = false; copy.matrix.copy(matrix);
        copy.userData = { ...instance.userData, portalInstanceCopy: true };
        copy.castShadow = instance.castShadow; copy.receiveShadow = instance.receiveShadow; copy.layers.mask = instance.layers.mask;
        if (walkable.has(instance)) walkableCopies.add(copy);
        instance.add(copy); copy.updateWorldMatrix(false, false);
        // Track before visiting so a stale recipe can dispose this provisional copy too.
        opts.instances.push({ owner: instance, index: i, matrix: matrix.clone(), copy });
        // Bounds overlap alone does not mean a fixture was cut. Keep unchanged instances
        // in their batch; only a real geometry/clip change needs an extracted draw object.
        visit(copy);
        if (copy.geometry === geometry && copy.material === material) {
          instance.remove(copy);
          opts.instances.pop();
          continue;
        }
        instance.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0));
      }
      instance.instanceMatrix.needsUpdate = true; instance.boundingBox = null; instance.boundingSphere = null;
      return;
    }
    for (const region of relevant) {
      const meshes = opts.portalMeshes.get(region.key);
      if (meshes) meshes.push(mesh);
      else opts.portalMeshes.set(region.key, [mesh]);
    }
    if (!position || (mesh as THREE.SkinnedMesh).isSkinnedMesh || Object.keys(geometry.morphAttributes).length || geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) {
      result.skipped.push(`${mesh.name || mesh.uuid}: unsupported geometry`); return;
    }
    const active = relevant.filter(region => !region.rejectsMesh?.(mesh));
    if (!active.length) return;
    const isWalkable = walkable.has(mesh) || walkableCopies.has(mesh);
    const shared = (uses.get(geometry) ?? 0) > 1 || walkableCopies.has(mesh);
    const largeShared = shared && position.count >= 50000;
    // Test positions only before expanding every vertex attribute into rebuild arrays.
    const index = geometry.index, count = index ? index.count : position.count;
    const groups = geometry.groups.length ? geometry.groups : [{ start: 0, count, materialIndex: 0 }];
    // Recipe stage: a replayed mesh must match its record, and then skips the clipping below; a recorded one keeps its draft.
    // Canvas-sized signs differ with browser font metrics (the headless canvas only approximates text).
    // Keep their existing live cut; only stable scene geometry belongs to a baked recipe.
    let meshRecipe = recipe;
    if (meshRecipe) for (let parent: THREE.Object3D | null = mesh; parent; parent = parent.parent) {
      if ((parent.userData.gteki_role === "sign" && Array.isArray(parent.userData.faces)) || parent.userData.gteki_role === "kit_sign_frame") { meshRecipe = undefined; break; }
    }
    const key = meshRecipe ? meshKey(mesh, geometry, position) : null;
    if (key) keysHash = fnv1a(bytesOf(Uint32Array.of(key.count, key.hash, key.matrix)), keysHash);
    let replaying: MeshRecord | null = meshRecipe?.replay ? meshRecipe.replay[stage] ?? null : null;
    if (meshRecipe?.replay && (!replaying || replaying.count !== key!.count || replaying.hash !== key!.hash || replaying.matrix !== key!.matrix)) {
      if (!meshRecipe.replayCompatibleMeshes) throw new StaleRecipe(`${mesh.name || mesh.uuid}: changed since the recipe was baked`);
      replaying = null;
    }
    const draft: MeshRecord | null = meshRecipe?.record ? { count: key!.count, hash: key!.hash, matrix: key!.matrix, hasCut: false, groups: [], codes: [], weights: [], events: [] } : null;
    if (draft) meshRecipe!.record!.push(draft);
    if (meshRecipe) stage++;
    const tree = !replaying && groups.every(g => g.start % 3 === 0 && g.count % 3 === 0) ? currentBvh(geometry) : null;
    const inverse = mesh.matrixWorld.clone().invert();
    const m = mesh.matrixWorld.elements;
    // Only axis-aligned transforms preserve the AABB overlap tested by cutBy.
    const axisAligned = m[1] === 0 && m[2] === 0 && m[4] === 0 && m[6] === 0 && m[8] === 0 && m[9] === 0;
    const vertices = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const triangleBounds = new THREE.Box3();
    const readWorld = (i: number, into: THREE.Vector3) => {
      const k = index ? index.getX(i) : i;
      return into.set(position.getX(k), position.getY(k), position.getZ(k)).applyMatrix4(mesh.matrixWorld);
    };
    // Reads triangle i's world corners into `vertices` and their bounds into `triangleBounds`.
    const readTriangle = (i: number) => {
      for (let j = 0; j < 3; j++) readWorld(i + j, vertices[j]!);
      const a = vertices[0]!, b = vertices[1]!, c = vertices[2]!;
      triangleBounds.min.set(Math.min(a.x, b.x, c.x), Math.min(a.y, b.y, c.y), Math.min(a.z, b.z, c.z));
      triangleBounds.max.set(Math.max(a.x, b.x, c.x), Math.max(a.y, b.y, c.y), Math.max(a.z, b.z, c.z));
    };
    // Unit normal of the triangle just read, in scratch vectors (same arithmetic as the rebuild's normal below).
    const edgeA = new THREE.Vector3(), edgeB = new THREE.Vector3(), faceNormal = new THREE.Vector3();
    const readNormal = (): THREE.Vector3 => faceNormal.crossVectors(edgeA.copy(vertices[1]!).sub(vertices[0]!), edgeB.copy(vertices[2]!).sub(vertices[0]!)).normalize();
    // Whether the triangle just read is cut by `region`: its bounds touch the region's and its normal is accepted.
    const cutBy = (region: CutRegion): boolean => triangleBounds.intersectsBox(region.bounds) && region.accepts(readNormal());
    // Active regions in the grid cells the triangle just read touches, each once, in `active` order.
    const activeIndex = new Map(active.map((region, n) => [region, n] as const));
    const activeCells = new Map<number, readonly CutRegion[]>();
    const noRegions: readonly CutRegion[] = [];
    const cellRegions = (key: number): readonly CutRegion[] => {
      const cached = activeCells.get(key);
      if (cached) return cached;
      const regions = grid.get(key)?.filter(region => activeIndex.has(region)) ?? noRegions;
      activeCells.set(key, regions);
      return regions;
    };
    const nearby: CutRegion[] = [], nearbyStamp = new Map<CutRegion, number>();
    let nearbyTick = 0;
    const nearbyRegions = (): readonly CutRegion[] => {
      const x0 = Math.floor(triangleBounds.min.x / GRID_CELL_M), x1 = Math.floor(triangleBounds.max.x / GRID_CELL_M);
      const z0 = Math.floor(triangleBounds.min.z / GRID_CELL_M), z1 = Math.floor(triangleBounds.max.z / GRID_CELL_M);
      // A small mesh-local region list can be cheaper than walking the triangle's cells.
      if (active.length <= (x1 - x0 + 1) * (z1 - z0 + 1)) return active;
      if (x0 === x1 && z0 === z1) return cellRegions(cellKey(x0, z0));
      nearbyTick++; nearby.length = 0;
      for (let ix = x0; ix <= x1; ix++) {
        for (let iz = z0; iz <= z1; iz++) {
          for (const region of cellRegions(cellKey(ix, iz))) {
            if (nearbyStamp.get(region) === nearbyTick) continue;
            nearbyStamp.set(region, nearbyTick); nearby.push(region);
          }
        }
      }
      if (nearby.length > 1) nearby.sort((x, y) => activeIndex.get(x)! - activeIndex.get(y)!);
      return nearby;
    };
    // Without a BVH: one pass over the triangles, each tested only against nearby active regions.
    const flatCut = (): boolean => {
      for (const group of groups) for (let i = group.start; i + 2 < Math.min(group.start + group.count, count); i += 3) {
        readTriangle(i);
        for (const region of nearbyRegions()) if (cutBy(region)) return true;
      }
      return false;
    };
    const hasCut = replaying ? replaying.hasCut : tree && mesh.matrixWorld.determinant() !== 0 ? active.some(region => {
      const local = region.bounds.clone().applyMatrix4(inverse);
      const candidates: number[] = [];
      if (axisAligned) tree.boxCandidates(local.min.x, local.min.y, local.min.z, local.max.x, local.max.y, local.max.z, candidates);
      else {
        const sphere = local.getBoundingSphere(new THREE.Sphere());
        tree.pointCandidates(sphere.center.x, sphere.center.y, sphere.center.z, sphere.radius + 1e-6, candidates);
      }
      return candidates.some(id => {
        const i = id * 3;
        if (!groups.some(g => i >= g.start && i + 3 <= Math.min(g.start + g.count, count))) return false;
        readTriangle(i);
        return cutBy(region);
      });
    }) : flatCut();
    if (draft) draft.hasCut = hasCut;
    if (!hasCut) return;
    // Clipping planes cannot distinguish the cut faces from returns or obstacles in the same mesh.
    // If any non-cut triangle intersects the clip volume, use the CPU cut instead.
    const first = relevant[0]!;
    const hasOtherFaces = () => {
      const clipPlanes = first.clip!.map(plane => (p: THREE.Vector3) => -plane.distanceToPoint(p));
      for (let i = 0; i + 2 < count; i += 3) {
        for (let j = 0; j < 3; j++) readWorld(i + j, vertices[j]!);
        if (first.accepts(readNormal())) continue;
        let poly = vertices.map(world => ({ world }));
        for (const plane of clipPlanes) { poly = split(poly, plane)[0]; if (poly.length < 3) break; }
        if (poly.length >= 3) return true;
      }
      return false;
    };
    if (clip && largeShared && !isWalkable && relevant.length === 1 && !mesh.userData.portalInstanceCopy && first.clip && !hasOtherFaces()) {
      const clips = first.clip;
      const clone = (m: THREE.Material) => { const c = m.clone(); c.clippingPlanes = clips; c.clipIntersection = true; c.clipShadows = true; opts.materials.push(c); return c; };
      opts.originals.set(mesh, { geometry: mesh.geometry, material: mesh.material });
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(clone) : clone(mesh.material);
      setClippedPortals(mesh, relevant.map(region => region.key as Box));
      opts.clippedMeshes.push(mesh);
      result.clipped++; return;
    }
    if (largeShared) result.largeSharedVertices.push(position.count);
    // Half-float attributes expose their packed bits through getComponent and array.
    // Decode them before both the live interpolation and the replay's bulk copy.
    const attrs = Object.entries(geometry.attributes).map(([name, attr]) => [name,
      attr instanceof THREE.Float16BufferAttribute
        ? new THREE.BufferAttribute(Float32Array.from(attr.array, THREE.DataUtils.fromHalfFloat), attr.itemSize)
        : attr,
    ] as const);
    const output: Record<string, number[]> = Object.fromEntries(attrs.map(([name]) => [name, []]));
    const streams = attrs.map(([name, attr]) => ({ attr, out: output[name]! }));
    const outGroups: { start: number; count: number; materialIndex: number }[] = [];
    let removed = 0;
    const touched: CutRegion[] = [];
    const touchedRegions = () => {
      touched.length = 0;
      let normal: THREE.Vector3 | undefined;
      for (const region of nearbyRegions()) {
        if (triangleBounds.intersectsBox(region.bounds) && region.accepts(normal ??= readNormal())
          && !region.planes.some(plane => plane(vertices[0]!) < 0 && plane(vertices[1]!) < 0 && plane(vertices[2]!) < 0)) touched.push(region);
      }
      return touched;
    };
    const finishInclines = active.some(region => region.finishIncline);
    const isInclined = (normal: THREE.Vector3) => Math.abs(normal.y) > 0.9 && triangleBounds.max.y - triangleBounds.min.y > 1e-5;
    const clipTriangle = (touched: CutRegion[], normal: THREE.Vector3, countRemoval: boolean): Vertex[][] => {
      const triangle = vertices.map(vertex => vertex.clone());
      const inclineCuts: { key: object; poly: Vertex[] }[] | null = finishInclines && isInclined(normal) ? [] : null;
      let polys: Vertex[][] = [triangle.map((world, corner) => ({ world, corner }))];
      for (const region of touched) {
        const next: Vertex[][] = [];
        for (const poly of polys) {
          let inside = poly;
          const outside: Vertex[][] = [];
          for (const plane of region.planes) {
            const [ins, out] = split(inside, plane); inside = ins;
            if (out.length >= 3) outside.push(out);
            if (inside.length < 3) break;
          }
          if (inside.length < 3 || (region.admits && !region.admits(inside.map(v => v.world), mesh, triangle))) {
            next.push(poly);
            continue;
          }
          if (region.finishIncline) inclineCuts?.push({ key: region.key, poly: inside });
          if (countRemoval) {
            removed++; countRegion(region.key);
            const heights = result.heights.get(region.key) ?? [];
            heights.push(inside.reduce((sum, v) => sum + v.world.y, 0) / inside.length);
            result.heights.set(region.key, heights);
            const maxHeights = result.maxHeights.get(region.key) ?? [];
            maxHeights.push(Math.max(...inside.map(v => v.world.y)));
            result.maxHeights.set(region.key, maxHeights);
            if (draft) draft.events.push(keyIndex.get(region.key)!, heights.at(-1)!, maxHeights.at(-1)!);
          }
          next.push(...outside);
        }
        polys = next;
      }
      // Only edges shared with the final surviving polygons bound the opening. Internal cut seams do not.
      if (inclineCuts) for (const { key, poly } of inclineCuts) {
        const edges = result.inclinedEdges.get(key) ?? [];
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i]!.world, b = poly[(i + 1) % poly.length]!.world;
          for (const kept of polys) for (let j = 0; j < kept.length; j++) {
            const span = edgeOverlap(a, b, kept[j]!.world, kept[(j + 1) % kept.length]!.world);
            if (span) edges.push(normal.y < 0 ? span : [span[1], span[0]]);
          }
        }
        result.inclinedEdges.set(key, edges);
      }
      return polys;
    };
    // Replay fills typed arrays sized from the recipe (every output triangle is 3 vertices) instead of pushing
    // one number at a time; the geometry then takes those arrays as they are.
    let replayOut: Record<string, Float32Array> | null = null;
    if (replaying) {
      if (replaying.events.length && replaying.groups.length !== groups.length) throw new StaleRecipe(`${mesh.name || mesh.uuid}: group layout changed`);
      // Replay: the recorded removals in live order, then the recorded output triangles, group by group.
      for (let e = 0; e < replaying.events.length; e += 3) {
        const regionKey = recipe!.keys[replaying.events[e]!]!;
        countRegion(regionKey);
        const heights = result.heights.get(regionKey) ?? [];
        heights.push(replaying.events[e + 1]!); result.heights.set(regionKey, heights);
        const maxHeights = result.maxHeights.get(regionKey) ?? [];
        maxHeights.push(replaying.events[e + 2]!); result.maxHeights.set(regionKey, maxHeights);
        removed++;
      }
      const vertices = replaying.groups.reduce((n, count) => n + count * 3, 0);
      replayOut = {};
      // One output buffer per attribute, with the source array when it can be read word for word.
      // An interleaved attribute's `array` is the shared buffer, not this attribute's values: read it through getComponent.
      const outs = attrs.map(([name, attr]) => {
        const array = (attr as THREE.BufferAttribute).array;
        const interleaved = (attr as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute;
        const out = new Float32Array(vertices * attr.itemSize);
        replayOut![name] = out;
        return { attr, size: attr.itemSize, out, src: !interleaved && ArrayBuffer.isView(array) ? array as ArrayLike<number> : null };
      });
      let t = 0, p = 0, vertex = 0;
      let previousPiece = -1;
      for (let g = 0; g < groups.length; g++) {
        const group = groups[g]!;
        const start = vertex;
        for (let n = 0; n < replaying.groups[g]!; n++, t++, vertex += 3) {
          const code = replaying.codes[t]!, i = code >>> 1;
          const c0 = index ? index.getX(i) : i, c1 = index ? index.getX(i + 1) : i + 1, c2 = index ? index.getX(i + 2) : i + 2;
          if (!(code & 1)) {
            // Whole triangle copied from the source: a contiguous source run when the index keeps its corners together.
            // A normalized attribute goes through getComponent, which unpacks it; its raw storage is not its value.
            const contiguous = c1 === c0 + 1 && c2 === c0 + 2;
            for (let a = 0; a < outs.length; a++) {
              const { attr, size, out, src } = outs[a]!, base = vertex * size;
              if (contiguous && src && !attr.normalized) for (let k = 0, from = c0 * size; k < size * 3; k++) out[base + k] = src[from + k]!;
              else for (let j = 0; j < 3; j++) {
                const corner = j === 0 ? c0 : j === 1 ? c1 : c2;
                for (let c = 0; c < size; c++) out[base + j * size + c] = attr.getComponent(corner, c);
              }
            }
          } else {
            // Recipes store the surviving pieces, so only their inclined source triangles need re-clipping for finish.
            if (finishInclines && previousPiece !== i) {
              previousPiece = i;
              readTriangle(i);
              const normal = readNormal();
              if (isInclined(normal)) clipTriangle(touchedRegions(), normal, false);
            }
            for (let j = 0; j < 3; j++, p += 2) {
              const u = replaying.weights[p]!, w = replaying.weights[p + 1]!;
              for (let a = 0; a < outs.length; a++) {
                const { attr, size, out } = outs[a]!, at = vertex * size + j * size;
                for (let c = 0; c < size; c++) {
                  out[at + c] = (1 - u - w) * attr.getComponent(c0, c) + u * attr.getComponent(c1, c) + w * attr.getComponent(c2, c);
                }
              }
            }
          }
        }
        outGroups.push({ start, count: vertex - start, materialIndex: group.materialIndex ?? 0 });
      }
    }
    for (const group of replaying ? [] : groups) {
      const start = output.position!.length / position.itemSize;
      for (let i = group.start; i + 2 < Math.min(group.start + group.count, count); i += 3) {
        readTriangle(i);
        const regionsToClip = touchedRegions();
        if (!regionsToClip.length) {
          // Nothing changes the triangle: copy its attributes through unchanged, without objects.
          if (draft) draft.codes.push(i * 2);
          for (let j = 0; j < 3; j++) {
            const k = index ? index.getX(i + j) : i + j;
            for (const { attr, out } of streams) for (let n = 0; n < attr.itemSize; n++) out.push(attr.getComponent(k, n));
          }
          continue;
        }
        const corners = [0, 1, 2].map(j => (index ? index.getX(i + j) : i + j));
        for (const poly of clipTriangle(regionsToClip, faceNormal, true)) for (let j = 1; j + 1 < poly.length; j++) {
          const tri = [poly[0]!, poly[j]!, poly[j + 1]!];
          if (draft) { draft.codes.push(i * 2 + 1); for (const v of tri) { const [u, w] = baryUV(v); draft.weights.push(u, w); } }
          for (const v of tri) for (const { attr, out } of streams) for (let n = 0; n < attr.itemSize; n++) out.push(componentOf(v, attr, n, corners));
        }
      }
      outGroups.push({ start, count: output.position!.length / position.itemSize - start, materialIndex: group.materialIndex ?? 0 });
      if (draft) draft.groups.push((output.position!.length / position.itemSize - start) / 3);
    }
    if (!removed) {
      if (draft) { draft.codes = []; draft.weights = []; draft.groups = []; }
      return;
    }
    const clone = new THREE.BufferGeometry();
    for (const [name, attr] of attrs) clone.setAttribute(name, replayOut ? new THREE.BufferAttribute(replayOut[name]!, attr.itemSize) : new THREE.Float32BufferAttribute(output[name]!, attr.itemSize, false));
    if (geometry.groups.length) for (const group of outGroups) clone.addGroup(group.start, group.count, group.materialIndex);
    clone.computeBoundingBox(); clone.computeBoundingSphere();
    opts.originals.set(mesh, { geometry: mesh.geometry, material: mesh.material });
    mesh.geometry = clone; opts.geometries.push(clone); result.cutTriangles += removed; result.cutMeshes++;
    if (isWalkable && shared) { result.clonedWalkable++; result.clonedWalkableVertices.push(position.count); }
  };
  for (const r of roots) r.traverse(visit);
  if (recipe?.replay && !recipe.replayCompatibleMeshes && stage !== recipe.replay.length) throw new StaleRecipe(`${stage} meshes reached the cut, the recipe has ${recipe.replay.length}`);
  result.meshKeysHash = keysHash;
  result.cutMs = performance.now() - started;
  return result;
}

/** Runtime-only portal cuts. The caller owns the returned clones and must dispose them. */
export function cutPortals(root: THREE.Object3D, openings: readonly Box[], opts: PortalCutResources, walkable: ReadonlySet<THREE.Object3D> = new Set()): CutResult {
  return cutRegions(root, openings.map(portalRegion), opts, walkable);
}
