/** Export the existing B1 shell and luminaire positions in Blender ENU metres. */
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import polygonClipping, { type Polygon } from "polygon-clipping";
import * as THREE from "three";
import { loadShinjukuBundle } from "../data/bundle.ts";
import plan from "../data/plan.json" with { type: "json" };
import { buildStation, slabGeometry } from "../scene/build.ts";
import type { Plan, XYZ } from "../scene/layout.ts";

const canvas = new Proxy({}, {
  get: (_target, key) => key === "createLinearGradient" || key === "createRadialGradient"
    ? () => ({ addColorStop() {} }) : () => undefined,
});
(globalThis as { document?: unknown }).document = {
  createElement: () => ({ width: 1, height: 1, getContext: () => canvas }),
};

const { bundle } = loadShinjukuBundle();
const layoutBakeText = gunzipSync(readFileSync(new URL("../data/layout-baked.bin", import.meta.url))).toString();
const built = buildStation(bundle, plan as unknown as Plan, { quality: "low", previewNext: true, reuseLayout: true, layoutBakeText });
const b1 = built.levelGroups.get("toei-nwd-m1")!;
const level = built.layout.levels.find(level => level.floorId === "toei-nwd-m1")!;
const roof: Polygon[] = [];
const surfaces = b1.children.flatMap(mesh => {
  if (!(mesh instanceof THREE.Mesh) || !(mesh.material instanceof THREE.MeshStandardMaterial)) return [];
  const { name } = mesh.material;
  if (name !== "mat.floor" && name !== "mat.floorPaid" && name !== "mat.wall" && name !== "mat.ceiling") return [];
  if (name === "mat.ceiling") {
    const position = mesh.geometry.getAttribute("position");
    const index = mesh.geometry.index!;
    for (let i = 0; i < index.count; i += 3) {
      const face = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      if (face.every(vertex => Math.abs(position.getY(vertex) - level.ceilingZ) < .001)) {
        const ring = face.map(vertex => [position.getX(vertex), -position.getZ(vertex)] as [number, number]);
        roof.push([[...ring, ring[0]!]]);
      }
    }
    return [];
  }
  return [surfaceGeometry(name, mesh.geometry)];
});
const [first, ...rest] = roof;
for (const polygon of polygonClipping.union(first!, ...rest)) {
  const rings = polygon.map(ring => ring.slice(0, -1).map(([x, y]) => ({ x, y })));
  const geometry = slabGeometry(rings, level.ceilingZ, 2.4, true);
  surfaces.push(surfaceGeometry("mat.ceiling", geometry));
  geometry.dispose();
}

function surfaceGeometry(name: string, geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute("position");
  // Weld coincident vertices for Cycles. The exported wall already has inward and outward faces.
  const vertices: number[][] = [], ids = new Map<string, number>(), remap: number[] = [];
  for (let i = 0; i < position.count; i++) {
    const xyz = [position.getX(i), -position.getZ(i), position.getY(i)];
    const key = xyz.join(",");
    if (!ids.has(key)) { ids.set(key, vertices.length); vertices.push(xyz); }
    remap.push(ids.get(key)!);
  }
  const indices = geometry.index?.array ?? remap.keys();
  return { name, vertices, indices: Array.from(indices, i => remap[i]!) };
}
const strip = built.root.getObjectByName("linear-light:underground") as THREE.InstancedMesh;
const matrix = new THREE.Matrix4();
const lights = (strip.userData.floorPools as XYZ[]).flatMap((ground, i) => {
  if (Math.abs(ground.z - level.z) > 0.1) return [];
  strip.getMatrixAt(i, matrix);
  const endpoint = (z: number) => {
    const p = new THREE.Vector3(0, -0.035, z).applyMatrix4(matrix);
    return [p.x, -p.z, p.y];
  };
  return [{ a: endpoint(-0.5), b: endpoint(0.5) }];
});
writeFileSync(process.argv[2]!, JSON.stringify({ surfaces, lights, ceiling: level.ceilingZ }) + "\n");
console.log(`B1 bake input: ${surfaces.length} surface batches, ${lights.length} existing luminaires`);
built.dispose();
