import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { castAll } from "./raycast.ts";
import { cacheBvh, currentBvh, prepareRayTrees, raycastObject } from "./meshBvh.ts";
import { TriangleBvh } from "./triangleBvh.ts";

/** Seeded uniform [0, 1). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const brute = (ray: THREE.Raycaster, targets: THREE.Object3D[]) => ray.intersectObjects(targets, false);

/** Exactly three's hits: same objects, distances, points, faces and order. */
function expectSame(got: THREE.Intersection[], want: THREE.Intersection[]): void {
  expect(got.length).toBe(want.length);
  for (let i = 0; i < want.length; i++) {
    expect(got[i]!.object).toBe(want[i]!.object);
    expect(got[i]!.distance).toBe(want[i]!.distance);
    expect(got[i]!.faceIndex).toBe(want[i]!.faceIndex);
    expect(got[i]!.instanceId).toBe(want[i]!.instanceId);
    expect(got[i]!.face?.materialIndex).toBe(want[i]!.face?.materialIndex);
    expect(got[i]!.point.toArray()).toEqual(want[i]!.point.toArray());
  }
}

/** Random rays at and through `box`, some with a finite far and a near. Returns how many hit anything. */
function compareRays(targets: THREE.Object3D[], box: THREE.Box3, n: number, seed: number): number {
  const r = rng(seed);
  const ray = new THREE.Raycaster();
  const size = box.getSize(new THREE.Vector3()).multiplyScalar(1.5);
  const center = box.getCenter(new THREE.Vector3());
  const at = () => new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).multiply(size).add(center);
  let hit = 0;
  for (let i = 0; i < n; i++) {
    const origin = at();
    const dir = at().sub(origin).normalize();
    ray.set(origin, dir);
    ray.near = r() < 0.2 ? r() * 0.5 : 0;
    ray.far = r() < 0.5 ? r() * size.length() : Infinity;
    const want = brute(ray, targets);
    expectSame(castAll(ray, targets), want);
    if (want.length) hit++;
  }
  return hit;
}

function prepared(...objects: THREE.Object3D[]): THREE.Object3D[] {
  for (const o of objects) o.updateMatrixWorld(true);
  prepareRayTrees(objects);
  return objects;
}

afterEach(() => vi.restoreAllMocks());

describe("BVH ray tests match three's brute-force Mesh.raycast", () => {
  it("adds overhead roof hits without replacing the native mesh or its static BVH", () => {
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const cap = new THREE.Mesh(new THREE.PlaneGeometry(8, 8, 10, 10).rotateX(-Math.PI / 2).translate(0, 5, 0), material);
    const roof = new THREE.Mesh(new THREE.PlaneGeometry(8, 8, 10, 10).rotateX(-Math.PI / 2).translate(0, 3, 0), material);
    prepared(cap, roof);
    let calls = 0;
    Object.defineProperty(cap.userData, "gtekiOverheadRaycast", { value: (ray: THREE.Raycaster, hits: THREE.Intersection[]) => {
      calls++; raycastObject(roof, ray, hits);
    } });
    try {
      for (const direction of [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0.25, 1).normalize()]) {
        const ray = new THREE.Raycaster(new THREE.Vector3(0.13, 0, 0.27), direction, 0, 25);
        expectSame(castAll(ray, [cap]), brute(ray, [cap]));
      }
      expect(calls).toBe(0);
      const ray = new THREE.Raycaster(new THREE.Vector3(0.13, 0, 0.27), new THREE.Vector3(0, 1, 0), 0, 25);
      const hits = castAll(ray, [cap]);
      expect(hits).toHaveLength(2);
      expect(hits[0]!.distance).toBeCloseTo(3, 6);
      expect(hits[1]!.distance).toBeCloseTo(5, 6);
      expect(calls).toBe(1);
      const shallow = new THREE.Raycaster(new THREE.Vector3(0.13, 0, 0.27), new THREE.Vector3(0, 1, 1.1).normalize(), 0, 25);
      expect(castAll(shallow, [cap])).toHaveLength(0);
      expect(castAll(shallow, [cap], true)[0]?.point.y).toBeCloseTo(3, 6);
      expect(cap.raycast).toBe(THREE.Mesh.prototype.raycast);
      expect(currentBvh(cap.geometry)).not.toBeNull();
    } finally { cap.geometry.dispose(); roof.geometry.dispose(); material.dispose(); }
  });

  it("indexed and unindexed meshes, any side, moved, rotated and scaled, near and far", () => {
    const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(2, 0.6, 128, 16), new THREE.MeshBasicMaterial());
    const back = new THREE.Mesh(new THREE.TorusKnotGeometry(1.5, 0.4, 96, 12).toNonIndexed(), new THREE.MeshBasicMaterial({ side: THREE.BackSide }));
    back.position.set(3, -1, 2);
    back.rotation.set(0.3, 1.1, -0.4);
    back.scale.set(1.7, 0.6, 2.3);
    const both = new THREE.Mesh(new THREE.SphereGeometry(1.2, 48, 32), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    both.position.set(-2.5, 1, -1);
    const tiny = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()); // tested triangle by triangle
    tiny.position.set(1, 2.5, 0);
    const targets = prepared(knot, back, both, tiny);
    for (const m of [knot, back, both]) expect(currentBvh(m.geometry)).not.toBeNull();
    const spy = vi.spyOn(TriangleBvh.prototype, "rayCandidates");
    const box = new THREE.Box3();
    for (const m of targets) box.expandByObject(m);
    expect(compareRays(targets, box, 3000, 1)).toBeGreaterThan(600);
    expect(spy).toHaveBeenCalled();
  });

  it("material arrays: groups (overlapping too) and draw ranges, in three's group-major order", () => {
    const g = new THREE.BoxGeometry(2, 2, 2, 6, 6, 6);
    g.addGroup(0, 36, 0); // overlaps the first face's group: its triangles are tested (and hit) twice, as in three
    const sides = [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide];
    const boxMesh = new THREE.Mesh(g, g.groups.map((_, i) => new THREE.MeshBasicMaterial({ side: sides[i % 3] })));
    const ranged = new THREE.Mesh(new THREE.TorusGeometry(1.5, 0.5, 24, 48), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    ranged.geometry.setDrawRange(300, 2400);
    ranged.position.set(0, 0, 3);
    const targets = prepared(boxMesh, ranged);
    const box = new THREE.Box3().expandByObject(boxMesh).expandByObject(ranged);
    expect(compareRays(targets, box, 3000, 2)).toBeGreaterThan(400);
    // The narrowed draw range and groups are put back.
    expect(ranged.geometry.drawRange).toEqual({ start: 300, count: 2400 });
    expect(g.groups.length).toBe(7);
  });

  it("ties on shared edges and vertices keep three's order", () => {
    const grid = new THREE.Mesh(new THREE.PlaneGeometry(8, 8, 8, 8), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const twin = new THREE.Mesh(grid.geometry, grid.material);
    const targets = prepared(grid, twin);
    const ray = new THREE.Raycaster();
    let ties = 0;
    for (let x = -4; x <= 4; x += 0.5) {
      for (let y = -4; y <= 4; y += 0.5) {
        for (const dir of [new THREE.Vector3(0, 0, -1), new THREE.Vector3(0.3, -0.2, -1).normalize()]) {
          ray.set(new THREE.Vector3(x, y, 5).addScaledVector(dir, -0.01), dir);
          const want = brute(ray, targets);
          expectSame(castAll(ray, targets), want);
          if (want.length > 2) ties++;
        }
      }
    }
    expect(ties).toBeGreaterThan(50);
  });

  it("rays grazing and lying in axis-aligned walls", () => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(10, 3, 0.2, 20, 6, 1), new THREE.MeshBasicMaterial());
    const targets = prepared(wall);
    const ray = new THREE.Raycaster();
    const r = rng(3);
    for (let i = 0; i < 2000; i++) {
      const y = [-1.5, 0, 0.3, 1.5][i % 4]! + (i % 8 < 4 ? 0 : (r() - 0.5) * 1e-9);
      const z = [-0.1, 0.1, 0][i % 3]!;
      const a = r() * Math.PI * 2;
      ray.set(new THREE.Vector3((r() - 0.5) * 14, y, z + (r() - 0.5) * 2), new THREE.Vector3(Math.cos(a), 0, Math.sin(a) * (i % 5 === 0 ? 0 : 1)).normalize());
      ray.far = r() < 0.5 ? Infinity : 3;
      expectSame(castAll(ray, targets), brute(ray, targets));
    }
  });

  it("interleaved positions", () => {
    const src = new THREE.IcosahedronGeometry(2, 6).toNonIndexed();
    const p = src.getAttribute("position");
    const data = new Float32Array(p.count * 4);
    for (let i = 0; i < p.count; i++) data.set([p.getX(i), p.getY(i), p.getZ(i), 0], i * 4);
    const g = new THREE.BufferGeometry().setAttribute("position", new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(data, 4), 3, 0));
    const targets = prepared(new THREE.Mesh(g, new THREE.MeshBasicMaterial()));
    expect(currentBvh(g)).not.toBeNull();
    expect(compareRays(targets, new THREE.Box3().setFromObject(targets[0]!), 1500, 4)).toBeGreaterThan(300);
  });

  it("a tree stays valid when its mesh moves; an edited geometry is tested triangle by triangle", () => {
    const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(2, 0.6, 64, 8), new THREE.MeshBasicMaterial());
    const targets = prepared(knot);
    const tree = currentBvh(knot.geometry);
    knot.position.set(4, 2, -3);
    knot.rotation.y = 1;
    knot.updateMatrixWorld(true);
    const spy = vi.spyOn(TriangleBvh.prototype, "rayCandidates");
    expect(compareRays(targets, new THREE.Box3().setFromObject(knot), 800, 5)).toBeGreaterThan(100);
    expect(spy).toHaveBeenCalled();
    expect(currentBvh(knot.geometry)).toBe(tree);

    const position = knot.geometry.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < position.count; i++) position.setY(i, position.getY(i) * 1.5);
    position.needsUpdate = true;
    knot.geometry.computeBoundingSphere();
    knot.geometry.computeBoundingBox();
    expect(currentBvh(knot.geometry)).toBeNull();
    spy.mockClear();
    expect(compareRays(targets, new THREE.Box3().setFromObject(knot), 800, 6)).toBeGreaterThan(100);
    expect(spy).not.toHaveBeenCalled();
  });

  it("data replaced under the same attribute (copy, new arrays, interleaved, index) is never tested with a stale tree", () => {
    const ray = new THREE.Raycaster();
    const check = (mesh: THREE.Mesh, edit: () => void, from: THREE.Vector3) => {
      prepared(mesh);
      expect(currentBvh(mesh.geometry)).not.toBeNull();
      edit();
      mesh.geometry.computeBoundingSphere();
      mesh.geometry.computeBoundingBox();
      expect(currentBvh(mesh.geometry)).toBeNull();
      ray.set(from, new THREE.Vector3(0, 0, -1));
      const want = brute(ray, [mesh]);
      expect(want.length).toBeGreaterThan(0);
      expectSame(castAll(ray, [mesh]), want);
    };
    const plane = () => new THREE.Mesh(new THREE.PlaneGeometry(8, 8, 8, 8), new THREE.MeshBasicMaterial());
    const moved = (g: THREE.BufferGeometry) => g.clone().translate(100, 0, 0);

    // BufferAttribute.copy() swaps the array without bumping the version.
    const copied = plane();
    check(copied, () => (copied.geometry.getAttribute("position") as THREE.BufferAttribute).copy(moved(copied.geometry).getAttribute("position") as THREE.BufferAttribute), new THREE.Vector3(100.2, 0.3, 5));
    const assigned = plane();
    check(assigned, () => { (assigned.geometry.getAttribute("position") as THREE.BufferAttribute).array = (moved(assigned.geometry).getAttribute("position") as THREE.BufferAttribute).array; }, new THREE.Vector3(100.2, 0.3, 5));

    // Interleaved: a new backing array, and a different offset into the same one.
    const interleaved = (shift: number) => {
      const src = new THREE.PlaneGeometry(8, 8, 8, 8);
      const p = src.getAttribute("position");
      const data = new Float32Array(p.count * 6);
      for (let i = 0; i < p.count; i++) data.set([p.getX(i), p.getY(i), p.getZ(i), p.getX(i) + shift, p.getY(i), p.getZ(i)], i * 6);
      const g = new THREE.BufferGeometry().setAttribute("position", new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(data, 6), 3, 0));
      g.setIndex(src.getIndex());
      return new THREE.Mesh(g, new THREE.MeshBasicMaterial());
    };
    const swapped = interleaved(0);
    check(swapped, () => { (swapped.geometry.getAttribute("position") as THREE.InterleavedBufferAttribute).data.copy((interleaved(0).geometry.getAttribute("position") as THREE.InterleavedBufferAttribute).data); (swapped.geometry.getAttribute("position") as THREE.InterleavedBufferAttribute).data.array.forEach((v, i, a) => { if (i % 3 === 0) a[i] = v + 100; }); }, new THREE.Vector3(100.2, 0.3, 5));
    const shifted = interleaved(100);
    check(shifted, () => { (shifted.geometry.getAttribute("position") as THREE.InterleavedBufferAttribute).offset = 3; }, new THREE.Vector3(100.2, 0.3, 5));

    // Index: copy() from another triangulation (only the right half drawn before, the whole plane after).
    const half = plane();
    const full = half.geometry.getIndex()!.clone();
    half.geometry.setIndex(new THREE.BufferAttribute(full.array.slice(full.count / 2), 1));
    check(half, () => half.geometry.getIndex()!.copy(full), new THREE.Vector3(-3.7, 0.3, 5));

    // Index item size: getX reads every itemSize-th entry.
    const strided = new THREE.Mesh(new THREE.PlaneGeometry(8, 8, 8, 8), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    strided.geometry.setDrawRange(0, 192);
    check(strided, () => { strided.geometry.getIndex()!.itemSize = 2; }, new THREE.Vector3(-3.8, -3.2, 5));
  });

  it("deforming and partial-triangle meshes keep three's own raycast", () => {
    const skinGeometry = new THREE.BoxGeometry(1, 1, 1, 4, 4, 4);
    const vertices = skinGeometry.getAttribute("position").count;
    skinGeometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(vertices * 4), 4));
    skinGeometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(new Float32Array(vertices * 4).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
    const skinned = new THREE.SkinnedMesh(skinGeometry, new THREE.MeshBasicMaterial());
    skinned.bind(new THREE.Skeleton([new THREE.Bone()]));
    const morphed = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 4, 4, 4), new THREE.MeshBasicMaterial());
    morphed.geometry.morphAttributes.position = [morphed.geometry.getAttribute("position").clone()];
    morphed.updateMorphTargets();
    morphed.morphTargetInfluences![0] = 0.5;
    morphed.position.x = 2;
    const partial = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 4, 4, 4), new THREE.MeshBasicMaterial());
    partial.geometry.setDrawRange(1, 200);
    partial.position.z = 2;
    for (const m of [skinned, morphed, partial]) cacheBvh(m.geometry);
    const targets = prepared(skinned, morphed, partial);
    expect(prepareRayTrees(targets).trees).toBe(0);
    const spy = vi.spyOn(TriangleBvh.prototype, "rayCandidates");
    const box = new THREE.Box3();
    for (const m of targets) box.expandByObject(m);
    expect(compareRays(targets, box, 1500, 7)).toBeGreaterThan(100);
    expect(spy).not.toHaveBeenCalled();
  });

  it("instanced hits retain identity, sides, ranges and live transforms while sharing one tree", () => {
    const geometry = new THREE.BoxGeometry(2, 2, 2, 6, 6, 6);
    const materials = geometry.groups.map((_, i) => new THREE.MeshBasicMaterial({ side: [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide][i % 3] }));
    const mesh = new THREE.InstancedMesh(geometry, materials, 3);
    mesh.position.set(1, 2, -1);
    mesh.rotation.set(0.3, 0.5, -0.2);
    mesh.scale.set(1.5, 0.7, 2);
    mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(3, 0, 0));
    mesh.setMatrixAt(2, new THREE.Matrix4().makeScale(0.7, 2, 1));
    const targets = prepared(mesh);
    expect(prepareRayTrees(targets).trees).toBe(1);
    const spy = vi.spyOn(TriangleBvh.prototype, "rayCandidates");
    expect(compareRays(targets, new THREE.Box3().setFromObject(mesh), 1000, 73)).toBeGreaterThan(100);
    expect(spy).toHaveBeenCalled();
    // Matrix writes are visible immediately, even before the upload version changes.
    mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(-2, 1, 0));
    mesh.count = 2;
    mesh.computeBoundingSphere();
    geometry.setDrawRange(30, 900);
    expect(compareRays(targets, new THREE.Box3().setFromObject(mesh), 1000, 74)).toBeGreaterThan(30);
    const native = mesh.raycast;
    mesh.raycast = function (ray, hits) { native.call(this, ray, hits); };
    spy.mockClear();
    compareRays(targets, new THREE.Box3().setFromObject(mesh), 100, 75);
    expect(spy).not.toHaveBeenCalled();
  });

  it("only targets on the ray's layers are tested, as in intersectObjects", () => {
    const a = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const b = new THREE.Mesh(a.geometry, a.material);
    b.position.z = -3;
    b.layers.set(2);
    const targets = prepared(a, b);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1));
    expect(castAll(ray, targets).map((h) => h.object)).toEqual([a, a]);
    ray.layers.enable(2);
    expectSame(castAll(ray, targets), brute(ray, targets));
    expect(castAll(ray, targets).length).toBe(4);
  });

  it("reports what the trees cost, once per shared geometry", () => {
    const g = new THREE.TorusKnotGeometry(1, 0.3, 64, 8);
    const stats = prepareRayTrees(prepared(new THREE.Mesh(g), new THREE.Mesh(g), new THREE.Group()));
    expect(stats.trees).toBe(1);
    expect(stats.triangles).toBe(64 * 8 * 2);
    expect(stats.bytes).toBeGreaterThan(stats.triangles * 40);
    expect(stats.buildMs).toBeGreaterThanOrEqual(0);
  });
});
