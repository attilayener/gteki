import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { expect, it, vi } from "vitest";
import { glbPrimitivePlugin } from "../../packages/scene-api/src/index.ts";
import { buildCentralLook } from "../ikebukuro/scene/central-look.ts";
import columns from "../ikebukuro/scene/columns.json" with { type: "json" };
import { buildFloorIndex } from "../ikebukuro/scene/geomattrs.ts";
import type { ColumnsFile } from "../ikebukuro/scene/kit_columns.ts";
import signage from "../ikebukuro/scene/signage.json" with { type: "json" };
import { buildSigns, type SignSpec } from "../ikebukuro/scene/signs.ts";
import { loadShinjukuBundle } from "../shinjuku/data/bundle.ts";
import planJson from "../shinjuku/data/plan.json" with { type: "json" };
import { buildStation } from "../shinjuku/scene/build.ts";
import type { Plan } from "../shinjuku/scene/layout.ts";
import { withCanvasStub } from "../shinjuku/test/helpers/scene-digest.ts";

it("preserves Shinjuku's fixture fill and wall contact fields", () => {
  const { bundle } = loadShinjukuBundle();
  const station = withCanvasStub(() => buildStation(bundle, planJson as unknown as Plan, { quality: "high", previewNext: true }));
  try {
    const material = new THREE.MeshStandardMaterial();
    station.interior!.shade(material, "floor");
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} as Record<string, { value: unknown }> };
    material.onBeforeCompile(shader as never, {} as THREE.WebGLRenderer);

    const hash = createHash("sha256");
    for (const name of ["trofferField", "jointField"]) {
      const { image, format, type, minFilter, magFilter } = shader.uniforms[name]!.value as THREE.Data3DTexture;
      const { width, height, depth, data } = image;
      hash.update(JSON.stringify([width, height, depth, format, type, minFilter, magFilter]));
      hash.update(data as Uint8Array);
    }
    for (const name of ["fieldBase", "fieldScale"]) {
      hash.update(JSON.stringify((shader.uniforms[name]!.value as THREE.Vector3).toArray()));
    }
    // Shinjuku main before extraction, caacd48fe000b37aa400a319dfed3eebd93ed635.
    expect(hash.digest("hex")).toBe("ce7d1ab25e8c91183e7036cb422a6e23c43abfed5fd8f2c41ca27a5fa824d6b3");
  } finally {
    station.dispose();
  }
}, 30_000);

it("lights Central B1 troffer cells and creases the surveyed wall and pillar bases", async () => {
  const bytes = readFileSync(new URL("../ikebukuro/gteki/assets/ikebukuro_b1_lit.glb", import.meta.url));
  const { scene } = await new GLTFLoader().register(glbPrimitivePlugin).parseAsync(new Uint8Array(bytes).buffer, "");
  scene.updateMatrixWorld(true);
  const roles = new Map<string, THREE.Mesh[]>();
  scene.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (mesh.isMesh) roles.set(mesh.userData.gteki_role, [...(roles.get(mesh.userData.gteki_role) ?? []), mesh]);
  });
  const floor = roles.get("floor")![0]!;
  const pos = floor.geometry.attributes.position!, index = floor.geometry.index!;
  const v = new THREE.Vector3();
  const triangles: number[] = [];
  for (let i = 0; i < index.count; i++) {
    v.fromBufferAttribute(pos, index.getX(i)).applyMatrix4(floor.matrixWorld);
    triangles.push(v.x, v.y, v.z);
  }
  // The headless test supplies text metrics so the real wayfinding specs go through the sign fitter.
  const ctx = new Proxy({ measureText: (word: string) => ({ width: word.length * 18 }) },
    { get: (state, key) => Reflect.get(state, key) ?? (() => {}) });
  vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) });
  const signs = (() => {
    try {
      return buildSigns(THREE, signage.signs as SignSpec[], (x, y, z) => new THREE.Vector3(x, z, -y), 1);
    } finally {
      vi.unstubAllGlobals();
    }
  })();
  const { lamps, joints, base, scale } = buildCentralLook(THREE, roles, buildFloorIndex(triangles), signs.layouts,
    (columns as unknown as ColumnsFile).columns);
  try {
    const { width, height: depth, depth: layers } = lamps.image;
    const cell = (east: number, north: number) => {
      const ix = Math.floor((east - base.x) * scale.x * width);
      const iy = Math.floor((north - base.y) * scale.y * depth);
      const iz = Math.floor((27.91 - base.z) * scale.z * layers);
      expect(ix).toBeGreaterThanOrEqual(0);
      expect(ix).toBeLessThan(width);
      expect(iy).toBeGreaterThanOrEqual(0);
      expect(iy).toBeLessThan(depth);
      return (iz * depth + iy) * width + ix;
    };
    const fill = lamps.image.data as Uint8Array, contact = joints.image.data as Uint8Array;
    expect(fill[cell(-51.6472, 82.6487)]).toBeGreaterThan(80);
    expect(fill[cell(-36.8864, 74.0837)]).toBeGreaterThan(80);
    expect(contact[4 * cell(-41.82, 70.02) + 3]).toBeGreaterThan(0);
    expect(contact[4 * cell(-46.725, 72.11) + 3]).toBeGreaterThan(0);
    expect(contact[4 * cell(-36.8864, 74.0837) + 3]).toBe(0);
  } finally {
    lamps.dispose();
    joints.dispose();
    signs.dispose();
  }
});
