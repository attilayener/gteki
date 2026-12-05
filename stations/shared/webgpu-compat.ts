// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";

export interface WebGPUFinding {
  material: THREE.Material;
  status: "ready" | "needs-tsl-port" | "unsupported-webgl-only";
  hints: string[];
}

export interface WebGPUReadinessReport {
  findings: WebGPUFinding[];
  blockerCount: number;
}

export type RendererBackend = "webgpu" | "webgl2";

function isTexture(value: unknown): value is THREE.Texture {
  return typeof value === "object" && value !== null && "isTexture" in value && value.isTexture === true;
}

function shaderMaterial(material: THREE.Material): THREE.ShaderMaterial | undefined {
  if ("isShaderMaterial" in material && material.isShaderMaterial === true) return material as THREE.ShaderMaterial;
}

function visitUniformValues(
  shader: THREE.ShaderMaterial,
  visit: (value: number | THREE.Texture, path: string) => number | void,
): void {
  const seen = new Set<object>();
  function walk(container: object, path: string): void {
    if (seen.has(container)) return;
    seen.add(container);
    const entries = container as Record<string, unknown>;
    for (const [key, value] of Object.entries(entries)) {
      const name = `${path}.${key}`;
      if (typeof value === "number" || isTexture(value)) {
        const replacement = visit(value, name);
        if (replacement !== undefined) entries[key] = replacement;
      } else if (typeof value === "object" && value !== null) {
        walk(value, name);
      }
    }
  }
  walk(shader.uniforms, "uniforms");
  shader.uniformsGroups.forEach((group, index) => walk(group.uniforms, `uniformsGroups[${index}]`));
}

function auditMaterial(material: THREE.Material): WebGPUFinding {
  const shader = shaderMaterial(material);
  const hints: string[] = [];
  if (shader) {
    const extensions = new Set(Object.entries(shader.extensions).filter(([, enabled]) => enabled === true).map(([name]) => name));
    for (const source of [shader.vertexShader, shader.fragmentShader]) {
      const glsl = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, " ");
      for (const [, name] of glsl.matchAll(/^\s*#\s*extension\s+(GL_\w+)\s*:\s*(?:enable|require)\b/gm)) {
        extensions.add(name!);
      }
    }
    for (const name of extensions) {
      hints.push(`Replace the WebGL extension ${name} with an equivalent WebGPU feature or TSL implementation.`);
    }
  }

  function checkEncoding(value: unknown, path: string): void {
    if (isTexture(value) && "encoding" in value && value.encoding !== undefined) {
      hints.push(`${path} uses legacy texture encoding. Set texture.colorSpace to the matching color space and remove encoding.`);
    }
  }
  for (const [path, value] of Object.entries(material)) checkEncoding(value, path);
  if (shader) visitUniformValues(shader, checkEncoding);
  const webglOnly = hints.length > 0;

  if (shader) {
    const type = "isRawShaderMaterial" in shader ? "RawShaderMaterial" : "ShaderMaterial";
    hints.push(`Port ${type} GLSL to TSL and use a NodeMaterial.`);
  }
  if (material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) {
    hints.push("Port the onBeforeCompile shader patch to TSL nodes on a NodeMaterial.");
  }
  const status = webglOnly ? "unsupported-webgl-only" : hints.length ? "needs-tsl-port" : "ready";
  return { material, status, hints };
}

/** Audit each distinct material once without running shader hooks or modifying the graph. */
export function auditSceneWebGPUReadiness(
  root: THREE.Object3D | THREE.Material | readonly THREE.Material[],
): WebGPUReadinessReport {
  const materials = new Set<THREE.Material>();
  function collect(slot: THREE.Material | readonly THREE.Material[] | null | undefined): void {
    if (!slot) return;
    if ("isMaterial" in slot) materials.add(slot);
    else for (const material of slot) materials.add(material);
  }
  if ("isObject3D" in root) {
    root.traverse((object) => {
      const slots = object as THREE.Object3D & {
        material?: THREE.Material | readonly THREE.Material[];
        overrideMaterial?: THREE.Material | null;
      };
      collect(slots.material);
      collect(slots.overrideMaterial);
      collect(slots.customDepthMaterial);
      collect(slots.customDistanceMaterial);
    });
  } else {
    collect(root);
  }
  const findings = Array.from(materials, auditMaterial);
  return { findings, blockerCount: findings.filter(({ status }) => status !== "ready").length };
}

/** Select a requested backend based on the exposed API. Renderer initialization is separate. */
export function detectRendererBackend(env: {
  location?: { search: string };
  navigator?: object;
}): RendererBackend {
  if (new URLSearchParams(env.location?.search).get("renderer") !== "webgpu") return "webgl2";
  const navigator = env.navigator;
  return navigator && "gpu" in navigator && navigator.gpu ? "webgpu" : "webgl2";
}

function unitInterval(value: number, fallback: number): number {
  return Number.isFinite(value) ? THREE.MathUtils.clamp(value, 0, 1) : fallback;
}

/** Normalize in place. Copy an untagged albedo texture before changing its color space. */
export function normalizeMaterialForWebGPU<T extends THREE.Material>(material: T): T {
  if ("map" in material && isTexture(material.map)) {
    const map = material.map;
    if (map.colorSpace === THREE.NoColorSpace && map.format === THREE.RGBAFormat && map.type === THREE.UnsignedByteType
      && !map.isRenderTargetTexture && !("encoding" in map)) {
      const albedo = map.clone();
      albedo.colorSpace = THREE.SRGBColorSpace;
      material.map = albedo;
      material.needsUpdate = true;
    }
  }
  if ("roughness" in material && typeof material.roughness === "number") material.roughness = unitInterval(material.roughness, 1);
  if ("metalness" in material && typeof material.metalness === "number") material.metalness = unitInterval(material.metalness, 0);
  if (material.side !== THREE.FrontSide && material.side !== THREE.BackSide && material.side !== THREE.DoubleSide) {
    material.side = THREE.FrontSide;
    material.needsUpdate = true;
  }
  material.alphaTest = unitInterval(material.alphaTest, 0);

  const shader = shaderMaterial(material);
  if (shader) visitUniformValues(shader, (value) => typeof value === "number" && !Number.isFinite(value) ? 0 : undefined);
  return material;
}
