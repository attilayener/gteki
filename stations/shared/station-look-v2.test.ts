import { createHash } from "node:crypto";
import * as THREE from "three";
import { expect, it } from "vitest";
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
