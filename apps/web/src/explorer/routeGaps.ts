import * as THREE from "three";
import { R, type V3 } from "./geometry.ts";
import { raycastObject } from "./meshBvh.ts";
import { castAll, portalPassable } from "./raycast.ts";

/** The route's existing floor test, shared by route overlays and passage generation. */
export function floorProbe(ray: THREE.Raycaster, groundTargets: readonly THREE.Object3D[], staticTargets = false): (p: V3) => boolean {
  if (!staticTargets) return (p) => {
    ray.set(R(p.x, p.y, p.z + 3), new THREE.Vector3(0, -1, 0));
    ray.far = 6;
    return castAll(ray, groundTargets).some((h) => Math.abs(h.point.y - p.z) <= 1);
  };
  const hits: THREE.Intersection[] = [];
  const cells = new Map<string, { target: THREE.Object3D; box: THREE.Box3 }[]>();
  const fallback: THREE.Object3D[] = [];
  const cellSize = 16;
  for (const target of groundTargets) {
    const mesh = target as THREE.Mesh;
    if (!mesh.isMesh || mesh.raycast !== THREE.Mesh.prototype.raycast || mesh.getVertexPosition !== THREE.Mesh.prototype.getVertexPosition || !mesh.geometry?.getAttribute("position") || (mesh as THREE.InstancedMesh).isInstancedMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || mesh.geometry.morphAttributes.position?.length) { fallback.push(target); continue; }
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox?.clone().applyMatrix4(mesh.matrixWorld).expandByScalar(1e-6);
    if (!box || box.isEmpty() || !Number.isFinite(box.min.x + box.min.z + box.max.x + box.max.z)) { fallback.push(target); continue; }
    const x0 = Math.floor(box.min.x / cellSize), x1 = Math.floor(box.max.x / cellSize), z0 = Math.floor(box.min.z / cellSize), z1 = Math.floor(box.max.z / cellSize);
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > 4096) { fallback.push(target); continue; }
    const entry = { target, box };
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const key = `${x},${z}`;
      let cell = cells.get(key); if (!cell) { cell = []; cells.set(key, cell); }
      cell.push(entry);
    }
  }
  const hitsFloor = (target: THREE.Object3D, height: number): boolean => {
    if (!target.layers.test(ray.layers)) return false;
    hits.length = 0;
    raycastObject(target, ray, hits);
    return hits.some((h) => !portalPassable(h) && Math.abs(h.point.y - height) <= 1);
  };
  return (p) => {
    ray.set(R(p.x, p.y, p.z + 3), new THREE.Vector3(0, -1, 0));
    ray.far = 6;
    const candidates = cells.get(`${Math.floor(p.x / cellSize)},${Math.floor(-p.y / cellSize)}`) ?? [];
    // A cell straddles nearby surfaces and may contain several station levels.
    for (const { target, box } of candidates) {
      if (p.x < box.min.x || p.x > box.max.x || -p.y < box.min.z || -p.y > box.max.z
        || p.z + 1 < box.min.y || p.z - 1 > box.max.y) continue;
      if (hitsFloor(target, p.z)) return true;
    }
    return fallback.some((target) => hitsFloor(target, p.z));
  };
}

/** Sampling as in packages/godot route-clip-audit: every half metre of plan length, keeping each vertex. */
const STEP_M = 0.5;
/** Plan length of the floorless samples themselves; a shorter gap is a mesh seam, not unmodelled space. */
const MIN_RUN_M = 1;

/**
 * Stretches of a station-ENU route with no scene floor under them, each as a polyline that starts and
 * ends on the neighbouring floored sample (or the route's own end), so the "no model" overlay joins the
 * modelled route. Vertical pieces (lifts, under a step of plan length) only probe their ends.
 */
export function unmodelledRuns(points: readonly (V3 & { sceneGap?: boolean })[], hasFloor: (p: V3) => boolean, onGap?: (span: { fromS: number; toS: number }) => void): V3[][] {
  if (points.length < 2) return [];
  const samples: V3[] = [points[0]!];
  const sampleDistances = [0];
  let distance = 0;
  // A segment ending on a sceneGap point belongs to an edge the scene closes: unmodelled whatever the floor says.
  const forced: boolean[] = [false];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / STEP_M));
    const length = R(a.x, a.y, a.z).distanceTo(R(b.x, b.y, b.z));
    for (let k = 1; k <= n; k++) {
      samples.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n, z: a.z + (b.z - a.z) * k / n });
      sampleDistances.push(distance + length * (k / n));
      // Every sample of a flagged segment, its end included, so even a sub-step edge is covered.
      forced.push(b.sceneGap === true);
    }
    distance += length;
  }
  const bare = samples.map((s, i) => forced[i]! || !hasFloor(s));
  const runs: V3[][] = [];
  for (let i = 0; i < samples.length; i++) {
    if (!bare[i]) continue;
    let j = i;
    while (j + 1 < samples.length && bare[j + 1]) j++;
    let len = 0;
    for (let k = i + 1; k <= j; k++) len += Math.hypot(samples[k]!.x - samples[k - 1]!.x, samples[k]!.y - samples[k - 1]!.y);
    // A flagged edge is declared unmodelled, so the seam filter does not apply to it.
    if (len >= MIN_RUN_M || forced.slice(i, j + 1).some(Boolean)) {
      const first = Math.max(0, i - 1), last = Math.min(samples.length - 1, j + 1);
      runs.push(samples.slice(first, last + 1));
      onGap?.({ fromS: sampleDistances[first]!, toS: sampleDistances[last]! });
    }
    i = j;
  }
  return runs;
}
