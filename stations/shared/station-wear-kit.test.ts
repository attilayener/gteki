import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  buildOverheadConduitRun,
  buildPosterFrameBays,
  buildStairAntiSlipStrips,
  buildWallVentGrilles,
  createColumnFootWearTexture,
  createRubbedSteelEdgeTexture,
  createWallBaseWearMaterial,
  disposeWearKit,
} from "./station-wear-kit.ts";

function pixel(texture: THREE.DataTexture, x: number, y: number) {
  const { data, width } = texture.image;
  const offset = 4 * (y * width + x);
  return Array.from((data as Uint8Array).slice(offset, offset + 4));
}

describe("station wear textures", () => {
  it("fades warm wall wear monotonically from floor contact to zero at 0.45 m", () => {
    const material = createWallBaseWearMaterial(12);
    const map = material.map as THREE.DataTexture;
    const roughness = material.roughnessMap as THREE.DataTexture;
    const [red, green, blue, floorAlpha] = pixel(map, 0, 0);
    expect(material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);
    expect(map.flipY).toBe(false);
    expect(map.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(roughness.colorSpace).toBe(THREE.NoColorSpace);
    expect(red!).toBeGreaterThan(green!);
    expect(green!).toBeGreaterThan(blue!);
    expect(floorAlpha!).toBeGreaterThan(0);
    expect(floorAlpha!).toBeLessThan(64);
    for (let row = 1; row < map.image.height; row++) {
      expect(pixel(map, 0, row)[3]!).toBeLessThanOrEqual(pixel(map, 0, row - 1)[3]!);
    }
    expect(pixel(map, 0, map.image.height - 1)[3]).toBe(0);
    expect(pixel(roughness, 0, 0)[1]!).toBeGreaterThan(pixel(roughness, 0, roughness.image.height - 1)[1]!);
    disposeWearKit(material);
  });

  it("keeps column-foot wear one-dimensional, smooth, and deterministic", () => {
    const column = createColumnFootWearTexture(12);
    const duplicate = createColumnFootWearTexture(12);
    const otherSeed = createColumnFootWearTexture(24);
    expect(column.image.width).toBe(1);
    expect(column.magFilter).toBe(THREE.LinearFilter);
    expect(column.image.data).toEqual(duplicate.image.data);
    expect(column.image.data).not.toEqual(otherSeed.image.data);
    for (let row = 1; row < column.image.height; row++) {
      const drop = pixel(column, 0, row - 1)[3]! - pixel(column, 0, row)[3]!;
      expect(drop).toBeGreaterThanOrEqual(0);
      expect(drop).toBeLessThanOrEqual(2);
    }
    expect(pixel(column, 0, column.image.height - 1)[3]).toBe(0);
    disposeWearKit(column, duplicate, otherSeed);
  });

  it("keeps steel rubbing subtle and uneven along the bottom and lower corners", () => {
    const steel = createRubbedSteelEdgeTexture(12);
    const duplicate = createRubbedSteelEdgeTexture(12);
    const { width, height } = steel.image;
    const middle = Math.floor(width / 2);
    const lower = Math.floor(height * 0.2);
    const bottom = Array.from({ length: width }, (_, x) => pixel(steel, x, 0)[3]!);
    expect(steel.image.data).toEqual(duplicate.image.data);
    expect(new Set(bottom).size).toBeGreaterThan(4);
    expect(Math.min(...bottom)).toBeGreaterThan(0);
    expect(Math.max(...bottom)).toBeLessThan(64);
    expect(pixel(steel, 0, lower)[3]!).toBeGreaterThan(pixel(steel, middle, lower)[3]!);
    expect(pixel(steel, width - 1, lower)[3]!).toBeGreaterThan(pixel(steel, middle, lower)[3]!);
    expect(pixel(steel, 0, height - 1)[3]).toBe(0);
    disposeWearKit(steel, duplicate);
  });
});

describe("station detail batches", () => {
  it.each([
    ["conduit", buildOverheadConduitRun, [-0.75, -0.09, -0.11], [0.75, 0.09, 0.11]],
    ["vent", buildWallVentGrilles, [-0.30, -0.15, -0.035], [0.30, 0.15, 0.025]],
    ["poster", buildPosterFrameBays, [-0.38, -0.52, 0], [0.38, 0.52, 0.025]],
    ["nosing", buildStairAntiSlipStrips, [-0.60, 0, -0.045], [0.60, 0.005, 0]],
  ] as const)("%s batches both placements with one draw and finite transforms", (_name, build, min, max) => {
    const mesh = build([
      { x: 0, y: 0, z: 0 },
      { x: 3, y: 2, z: -5, yaw: Math.PI / 2, scale: [2, 1, 1] },
    ]);
    expect(mesh).toBeInstanceOf(THREE.InstancedMesh);
    expect(mesh.material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(mesh.children).toHaveLength(0);
    expect(mesh.geometry.groups).toHaveLength(0);
    expect(mesh.count).toBe(2);
    expect(mesh.instanceMatrix.array.every(Number.isFinite)).toBe(true);
    const [minX, minY] = min;
    const [, maxY, maxZ] = max;
    const expectedMin = [minX, minY, -5 + 2 * minX];
    const expectedMax = [3 + maxZ, 2 + maxY, maxZ];
    for (const [actual, expected] of [
      [mesh.geometry.boundingBox!.min, min], [mesh.geometry.boundingBox!.max, max],
      [mesh.boundingBox!.min, expectedMin], [mesh.boundingBox!.max, expectedMax],
    ] as const) {
      actual.toArray().forEach((value, axis) => expect(value).toBeCloseTo(expected[axis]!, 5));
    }
    disposeWearKit(mesh);
  });

  it("uses a solid neutral poster panel without lettering, logos, or color artwork", () => {
    const poster = buildPosterFrameBays([{ x: 0, y: 0, z: 0 }]);
    const { position, normal, color } = poster.geometry.attributes;
    expect(poster.material.map).toBeNull();
    const front = [];
    for (let i = 0; i < position!.count; i++) {
      if (normal!.getZ(i) !== 1 || Math.abs(position!.getZ(i) - 0.018) > 1e-5) continue;
      front.push([color!.getX(i), color!.getY(i), color!.getZ(i)]);
    }
    expect(front).toHaveLength(4);
    for (const [red, green, blue] of front) {
      expect(red).toBeCloseTo(green!, 5);
      expect(green).toBeCloseTo(blue!, 5);
    }
    expect(new Set(front.map(String)).size).toBe(1);
    disposeWearKit(poster);
  });

  it("disposes every owned GPU resource once, including shared texture channels and instance buffers", () => {
    const placement = [{ x: 0, y: 0, z: 0 }];
    const meshes = [buildOverheadConduitRun, buildWallVentGrilles, buildPosterFrameBays, buildStairAntiSlipStrips]
      .map((build) => build(placement));
    const wall = createWallBaseWearMaterial();
    const column = createColumnFootWearTexture();
    const steel = createRubbedSteelEdgeTexture();
    const scene = new THREE.Group().add(...meshes);
    const resources = new Set([
      ...meshes.flatMap((mesh) => [mesh, mesh.geometry, mesh.material, mesh.material.roughnessMap, mesh.material.metalnessMap]),
      wall, wall.map, wall.roughnessMap, column, steel,
    ]);
    const spies = [...resources].filter((resource) => resource !== null).map((resource) => vi.spyOn(resource, "dispose"));
    disposeWearKit(...meshes, wall, column, steel, wall.map!);
    expect(scene.children).toHaveLength(0);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
  });
});
