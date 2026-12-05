import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

const WEAR_ROWS = 64;

function seedUnit(seed: number): number {
  const hash = Math.imul(seed ^ 0x9e3779b9, 0x45d9f3b);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0x100000000;
}

function dataTexture(width: number, height: number, texel: (x: number, y: number) => readonly number[]) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(texel(x, y), (y * width + x) * 4);
  }
  const texture = new THREE.DataTexture(data, width, height);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function footFade(row: number): number {
  return 1 - THREE.MathUtils.smoothstep(row, 0, WEAR_ROWS - 1);
}

/** Overlay map for a wall or column band with v=0 at the floor and v=1 at 0.45 m. */
export function createColumnFootWearTexture(seed = 1984): THREE.DataTexture {
  const strength = 36 + 12 * seedUnit(seed);
  // One texel across the surface keeps the finish smooth around an entire column.
  const map = dataTexture(1, WEAR_ROWS, (_, y) => [117, 106, 93, Math.round(strength * footFade(y))]);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

/** Use on a 0.45 m wall-base overlay with the lower UV edge at floor contact. */
export function createWallBaseWearMaterial(seed = 1984): THREE.MeshStandardMaterial {
  const wornRoughness = 0.18 + 0.06 * seedUnit(seed + 1);
  const roughnessMap = dataTexture(1, WEAR_ROWS, (_, y) => {
    const roughness = Math.round(255 * (0.52 + wornRoughness * footFade(y)));
    return [roughness, roughness, roughness, 255];
  });
  return new THREE.MeshStandardMaterial({
    map: createColumnFootWearTexture(seed),
    roughnessMap,
    roughness: 1,
    transparent: true,
    depthWrite: false,
  });
}

/** Overlay map for a steel face with normalized UVs and v=0 at its bottom edge. */
export function createRubbedSteelEdgeTexture(seed = 1984): THREE.DataTexture {
  const phase = seedUnit(seed) * Math.PI * 2;
  const map = dataTexture(64, WEAR_ROWS, (x, y) => {
    const u = x / 63;
    const corners = Math.abs(2 * u - 1) ** 5;
    const edge = Math.sin(19 * u + phase) + 0.4 * Math.sin(43 * u - phase);
    const bandHeight = 0.13 + 0.026 * edge + 0.20 * corners;
    const fade = 1 - THREE.MathUtils.smoothstep(y / (WEAR_ROWS - 1), 0, bandHeight);
    return [202, 205, 207, Math.round((36 + 6 * edge + 9 * corners) * fade)];
  });
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

/** Renderer coordinates in metres, with Y up and optional rotation about Y in radians. */
export interface WearPlacement {
  x: number;
  y: number;
  z: number;
  yaw?: number;
  scale?: readonly [number, number, number];
}

type WearMesh = THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

function colored(geometry: THREE.BufferGeometry, tint: number) {
  const color = new THREE.Color(tint);
  const colors = new Float32Array(geometry.getAttribute("position").count * 3);
  for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i);
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function box(width: number, height: number, depth: number, x: number, y: number, z: number, tint: number) {
  return colored(new THREE.BoxGeometry(width, height, depth).translate(x, y, z), tint);
}

function batch(
  parts: THREE.BufferGeometry[],
  placements: readonly WearPlacement[],
  finish: THREE.MeshStandardMaterialParameters,
): WearMesh {
  const geometry = mergeGeometries(parts)!;
  for (const part of parts) part.dispose();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, ...finish });
  const mesh = new THREE.InstancedMesh(geometry, material, placements.length);
  const anchor = new THREE.Object3D();
  placements.forEach(({ x, y, z, yaw = 0, scale = [1, 1, 1] }, index) => {
    anchor.position.set(x, y, z);
    anchor.rotation.y = yaw;
    anchor.scale.set(...scale);
    anchor.updateMatrix();
    mesh.setMatrixAt(index, anchor.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  return mesh;
}

/** Two galvanized pipes with hanger brackets, centered on each 1.5 m segment along X. */
export function buildOverheadConduitRun(placements: readonly WearPlacement[]): WearMesh {
  const parts = [-0.065, 0.065].map((z) => colored(
    new THREE.CylinderGeometry(0.019, 0.019, 1.5, 12).rotateZ(Math.PI / 2).translate(0, -0.057, z),
    0xa6aaa8,
  ));
  for (const x of [-0.53, 0.53]) {
    parts.push(box(0.04, 0.02, 0.22, x, -0.08, 0, 0x858a87));
    for (const z of [-0.099, 0.099]) parts.push(box(0.04, 0.18, 0.022, x, 0, z, 0x858a87));
  }
  return batch(parts, placements, { metalness: 0.65, roughness: 0.55 });
}

/** Centered on the wall plane with the grille facing +Z and the backing recessed. */
export function buildWallVentGrilles(placements: readonly WearPlacement[]): WearMesh {
  const parts = [box(0.60, 0.30, 0.01, 0, 0, -0.03, 0x42433f)];
  for (const y of [-0.14, 0.14]) parts.push(box(0.60, 0.02, 0.03, 0, y, 0.01, 0x9b9d97));
  for (const x of [-0.29, 0.29]) parts.push(box(0.02, 0.26, 0.03, x, 0, 0.01, 0x9b9d97));
  for (let row = -2; row <= 2; row++) {
    const slat = new THREE.BoxGeometry(0.56, 0.025, 0.014).rotateX(-0.42).translate(0, row * 0.049, 0.002);
    parts.push(colored(slat, 0x868a86));
  }
  return batch(parts, placements, { metalness: 0.4, roughness: 0.58 });
}

/** Brushed aluminum frames centered on a wall, with a blank matte insert facing +Z. */
export function buildPosterFrameBays(placements: readonly WearPlacement[]): WearMesh {
  const parts = [];
  for (const y of [-0.505, 0.505]) parts.push(box(0.76, 0.03, 0.025, 0, y, 0.0125, 0xb5b8b9));
  for (const x of [-0.365, 0.365]) parts.push(box(0.03, 0.98, 0.025, x, 0, 0.0125, 0xb5b8b9));
  const insert = box(0.70, 0.98, 0.01, 0, 0, 0.013, 0xcdcdcd);
  parts.push(insert);

  // Two texel columns pack brushed frame and matte insert roughness (G) and metalness (B).
  const finish = dataTexture(2, 64, (x, y) => x === 0
    ? [255, Math.round(74 + 30 * seedUnit(y)), 204, 255]
    : [255, 230, 0, 255]);
  for (const part of parts) {
    const uv = part.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setX(i, part === insert ? 0.75 : 0.25);
  }
  return batch(parts, placements, { roughness: 1, metalness: 1, roughnessMap: finish, metalnessMap: finish });
}

/** At each tread's upper front edge, with +Z pointing toward the descent. */
export function buildStairAntiSlipStrips(placements: readonly WearPlacement[]): WearMesh {
  return batch([
    box(1.20, 0.003, 0.045, 0, 0.0015, -0.0225, 0x373833),
    box(1.18, 0.002, 0.014, 0, 0.004, -0.013, 0xe2d9aa),
  ], placements, { roughness: 0.88 });
}

/** Release the kit outputs together once their owning scene no longer uses them. */
export function disposeWearKit(...outputs: (WearMesh | THREE.MeshStandardMaterial | THREE.Texture)[]): void {
  const resources = new Set<{ dispose(): void }>();
  for (const output of outputs) {
    resources.add(output);
    if (output instanceof THREE.InstancedMesh) {
      output.removeFromParent();
      resources.add(output.geometry);
    }
    const material = output instanceof THREE.InstancedMesh ? output.material : output;
    if (material instanceof THREE.MeshStandardMaterial) {
      resources.add(material);
      for (const map of [material.map, material.roughnessMap, material.metalnessMap]) {
        if (map) resources.add(map);
      }
    }
  }
  for (const resource of resources) resource.dispose();
}
