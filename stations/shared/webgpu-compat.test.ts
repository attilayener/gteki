// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { auditSceneWebGPUReadiness, detectRendererBackend, normalizeMaterialForWebGPU } from "./webgpu-compat.ts";

describe("auditSceneWebGPUReadiness", () => {
  it("audits nested objects and material arrays once per material", () => {
    const scene = new THREE.Scene();
    const group = new THREE.Group();
    const standard = new THREE.MeshStandardMaterial();
    const physical = new THREE.MeshPhysicalMaterial();
    group.add(new THREE.Mesh(undefined, [standard, physical]), new THREE.Mesh(undefined, standard));
    scene.add(group);
    expect(auditSceneWebGPUReadiness(scene)).toEqual({
      findings: [standard, physical].map((material) => ({ material, status: "ready", hints: [] })),
      blockerCount: 0,
    });
  });

  it("identifies compile hooks and both GLSL material types with TSL hints", () => {
    class StationLookMaterial extends THREE.MeshStandardMaterial {
      override onBeforeCompile(): void { throw new Error("The audit must not invoke the hook"); }
    }
    const look = new StationLookMaterial({ name: "StationLookV2 floor" });
    const shader = new THREE.ShaderMaterial({ name: "GtekiFloorReflectionTrace" });
    const raw = new THREE.RawShaderMaterial();
    const scene = new THREE.Scene();
    scene.overrideMaterial = shader;
    const mesh = new THREE.Mesh(undefined, [look, shader]);
    mesh.customDepthMaterial = raw;
    scene.add(mesh);

    const report = auditSceneWebGPUReadiness(scene);
    expect(report.blockerCount).toBe(3);
    for (const [material, cause] of [[look, "onBeforeCompile"], [shader, "ShaderMaterial"], [raw, "RawShaderMaterial"]] as const) {
      const finding = report.findings.find((entry) => entry.material === material);
      expect(finding?.status).toBe("needs-tsl-port");
      expect(finding?.hints.join(" ")).toContain(cause);
      expect(finding?.hints.join(" ")).toContain("TSL");
    }
  });

  it("reports WebGL-only extensions and legacy texture encodings before GLSL blockers", () => {
    const legacy = Object.assign(new THREE.Texture(), { encoding: 3001 });
    const standard = new THREE.MeshStandardMaterial({ map: legacy });
    const shader = new THREE.ShaderMaterial({
      uniforms: { maps: { value: [legacy] } },
      vertexShader: "#extension GL_EXT_clip_cull_distance : require\nvoid main() {}",
      extensions: { multiDraw: true, clipCullDistance: false },
    });
    const report = auditSceneWebGPUReadiness([standard, shader]);
    expect(report.blockerCount).toBe(2);
    expect(report.findings.map(({ status }) => status)).toEqual(["unsupported-webgl-only", "unsupported-webgl-only"]);
    expect(report.findings[0]?.hints.join(" ")).toMatch(/map.*encoding.*colorSpace/);
    expect(report.findings[1]?.hints.join(" ")).toMatch(/multiDraw.*GL_EXT_clip_cull_distance.*encoding.*TSL/);
    expect(report.findings[1]?.hints.join(" ")).not.toContain("clipCullDistance");
  });
});

describe("detectRendererBackend", () => {
  const navigator = { gpu: {} };

  it.each(["", "?renderer=webgl2", "?renderer=WebGPU", "?other=renderer%3Dwebgpu"])(
    "defaults to WebGL2 even when a GPU is exposed with query %s",
    (search) => expect(detectRendererBackend({ location: { search }, navigator })).toBe("webgl2"),
  );

  it("requires both the renderer opt-in and an exposed GPU", () => {
    const location = { search: "?next=1&renderer=webgpu" };
    expect(detectRendererBackend({ location, navigator })).toBe("webgpu");
    expect(detectRendererBackend({ location, navigator: {} })).toBe("webgl2");
    expect(detectRendererBackend({})).toBe("webgl2");
  });
});

describe("normalizeMaterialForWebGPU", () => {
  it("fixes untagged albedo, PBR factors and invalid render flags", () => {
    const map = new THREE.Texture();
    const material = new THREE.MeshStandardMaterial({
      map, roughnessMap: map, roughness: NaN, metalness: 3, side: 99 as THREE.Side, alphaTest: -1,
    });
    expect(normalizeMaterialForWebGPU(material)).toBe(material);
    expect(material).toMatchObject({ roughness: 1, metalness: 1, side: THREE.FrontSide, alphaTest: 0 });
    expect(material.map?.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(material.roughnessMap).toBe(map);
    expect(map.colorSpace).toBe(THREE.NoColorSpace);

    const version = material.version;
    normalizeMaterialForWebGPU(material);
    expect(material.version).toBe(version);
  });

  it("preserves explicit linear albedo, data maps and valid render flags", () => {
    const map = new THREE.Texture();
    map.colorSpace = THREE.LinearSRGBColorSpace;
    const normalMap = new THREE.Texture();
    const material = new THREE.MeshPhysicalMaterial({ map, normalMap, roughness: 0.4, metalness: 0.2, side: THREE.DoubleSide, alphaTest: 0.25 });
    normalizeMaterialForWebGPU(material);
    expect(material).toMatchObject({ roughness: 0.4, metalness: 0.2, side: THREE.DoubleSide, alphaTest: 0.25 });
    expect(material.map).toBe(map);
    expect(map.colorSpace).toBe(THREE.LinearSRGBColorSpace);
    expect(normalMap.colorSpace).toBe(THREE.NoColorSpace);
  });

  it("repairs non-finite scalar and structured uniform values in place", () => {
    const input = new THREE.Texture();
    const vector = new THREE.Vector2(1, NaN);
    const matrix = new THREE.Matrix3();
    matrix.elements[1] = NaN;
    const weights = new Float32Array([NaN, 0.5, Infinity]);
    const grouped = new THREE.Uniform(NaN);
    const material = new THREE.ShaderMaterial({
      uniforms: { scalar: { value: NaN }, payload: { value: { vector, matrix, weights, input, enabled: false } } },
      uniformsGroups: [new THREE.UniformsGroup().add(grouped)],
    });
    normalizeMaterialForWebGPU(material);
    expect(material.uniforms.scalar?.value).toBe(0);
    expect(material.uniforms.payload?.value.vector).toBe(vector);
    expect(vector.toArray()).toEqual([1, 0]);
    expect(matrix.elements[1]).toBe(0);
    expect(Array.from(weights)).toEqual([0, 0.5, 0]);
    expect(material.uniforms.payload?.value.input).toBe(input);
    expect(material.uniforms.payload?.value.enabled).toBe(false);
    expect(grouped.value).toBe(0);
  });
});
