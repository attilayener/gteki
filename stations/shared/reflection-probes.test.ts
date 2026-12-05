// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import {
  applyZoneEnvResponse, bakeZoneEnvMap, buildZoneProbeScene, createZoneEnvMap,
  REFLECTION_PROBE_PALETTES, resolveNearestProbe,
  type ReflectionProbeZone,
} from "./reflection-probes.ts";

const zones = [
  { id: "concourse", center: [0, 0, 0], palette: "concourse-cool" },
  { id: "arcade", center: [10, 0, 0], palette: "arcade-warm" },
  { id: "platform", center: [0, -10, 0], palette: "platform-deep" },
] as const satisfies readonly ReflectionProbeZone[];

const luminance = ({ r, g, b }: THREE.Color) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

describe("resolveNearestProbe", () => {
  it("resolves in three dimensions, including vertically stacked levels", () => {
    expect(resolveNearestProbe([], [0, 0, 0])).toBeUndefined();
    expect(resolveNearestProbe(zones, [1, 0, 0])).toEqual({ zone: zones[0], weight: 1 });
    expect(resolveNearestProbe(zones, [9, 0, 0])?.zone).toBe(zones[1]);
    expect(resolveNearestProbe(zones, [0, -8, 0])?.zone).toBe(zones[2]);
  });

  it("holds the previous zone near a tie and fades the response through the switch", () => {
    expect(resolveNearestProbe(zones, [5, 0, 0])?.zone).toBe(zones[0]);
    expect(resolveNearestProbe(zones, [5, 0, 0], "arcade")?.zone).toBe(zones[1]);
    expect(resolveNearestProbe(zones, [5.24, 0, 0], "concourse")).toEqual({ zone: zones[0], weight: 0 });
    expect(resolveNearestProbe(zones, [5.26, 0, 0], "concourse")).toEqual({ zone: zones[1], weight: 0 });
    expect(resolveNearestProbe(zones, [4.74, 0, 0], "arcade")).toEqual({ zone: zones[0], weight: 0 });
    expect(resolveNearestProbe(zones, [6, 0, 0], "concourse")?.weight).toBeCloseTo(0.5);
  });
});

describe("procedural probe palettes", () => {
  it("keeps warm sources distinct, platform walls black and radiance bounded", () => {
    const { "concourse-cool": concourse, "arcade-warm": arcade, "platform-deep": platform,
      "depato-bright": depato } = REFLECTION_PROBE_PALETTES;
    const cool = new THREE.Color(concourse.fixture);
    const warm = new THREE.Color(arcade.fixture);
    expect(concourse.kelvin).toBe(4200);
    expect(arcade.kelvin).toBe(3000);
    expect(warm.b / warm.r).toBeLessThan(cool.b / cool.r);
    expect(luminance(new THREE.Color(arcade.floor))).toBeLessThan(luminance(new THREE.Color(concourse.floor)));
    expect(luminance(new THREE.Color(depato.wall))).toBeGreaterThan(luminance(new THREE.Color(arcade.wall)));
    expect(platform.wall).toBe(0);
    expect(luminance(new THREE.Color(platform.floor))).toBeLessThan(0.01);

    for (const palette of Object.values(REFLECTION_PROBE_PALETTES)) {
      const { scene, dispose } = buildZoneProbeScene(palette);
      const colors: THREE.Color[] = [];
      scene.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        for (const material of [object.material].flat()) {
          if (!(material instanceof THREE.MeshBasicMaterial)) throw new Error("Expected an unlit probe material");
          expect(material.toneMapped).toBe(false);
          colors.push(material.color);
        }
      });
      const luminances = colors.map(luminance);
      expect(Math.min(...luminances)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...luminances)).toBeGreaterThan(1);
      expect(Math.max(...luminances)).toBeLessThan(3);
      if (palette === platform) expect(luminances).toContain(0);
      dispose();
    }
  });
});

describe("probe texture lifecycle", () => {
  it.each([["desktop", 64], ["phone", 32]] as const)("bakes and releases the %s PMREM", async (tier, size) => {
    const target = new THREE.WebGLRenderTarget(336, size * 4);
    const targetDispose = vi.spyOn(target, "dispose");
    const generatorDispose = vi.spyOn(THREE.PMREMGenerator.prototype, "dispose");
    const geometryDispose = vi.spyOn(THREE.BufferGeometry.prototype, "dispose");
    const materialDispose = vi.spyOn(THREE.Material.prototype, "dispose");
    const fromScene = vi.spyOn(THREE.PMREMGenerator.prototype, "fromScene").mockReturnValue(target);
    const readRenderTargetPixelsAsync = vi.fn(async (
      _target: THREE.WebGLRenderTarget, _x: number, _y: number, _width: number, _height: number, pixels: Uint16Array,
    ) => {
      pixels[0] = THREE.DataUtils.toHalfFloat(1.5);
      return pixels;
    });
    try {
      const atlas = await bakeZoneEnvMap({ readRenderTargetPixelsAsync } as unknown as THREE.WebGLRenderer,
        REFLECTION_PROBE_PALETTES["platform-deep"], tier);
      expect(fromScene).toHaveBeenCalledWith(expect.any(THREE.Scene), 0, 0.1, 20, { size });
      expect(readRenderTargetPixelsAsync).toHaveBeenCalledWith(target, 0, 0, 336, size * 4, atlas.pixels);
      expect(atlas.pixels).toHaveLength(336 * size * 4 * 4);
      const texture = createZoneEnvMap(atlas);
      expect(texture.mapping).toBe(THREE.CubeUVReflectionMapping);
      expect(texture.colorSpace).toBe(THREE.LinearSRGBColorSpace);
      expect(texture.type).toBe(THREE.HalfFloatType);
      expect(texture.isRenderTargetTexture).toBe(false);
      expect(texture.generateMipmaps).toBe(false);
      expect(texture.image.data).toBe(atlas.pixels);
      expect(atlas.pixels[0]).toBe(THREE.DataUtils.toHalfFloat(1.5));
      texture.dispose();
      expect(targetDispose).toHaveBeenCalledOnce();
      expect(generatorDispose).toHaveBeenCalledOnce();
      expect(geometryDispose).toHaveBeenCalled();
      expect(materialDispose).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("releases the room, generator and target if readback fails", async () => {
    const target = new THREE.WebGLRenderTarget(1, 1);
    const targetDispose = vi.spyOn(target, "dispose");
    const generatorDispose = vi.spyOn(THREE.PMREMGenerator.prototype, "dispose");
    const geometryDispose = vi.spyOn(THREE.BufferGeometry.prototype, "dispose");
    const materialDispose = vi.spyOn(THREE.Material.prototype, "dispose");
    vi.spyOn(THREE.PMREMGenerator.prototype, "fromScene").mockReturnValue(target);
    const readRenderTargetPixelsAsync = vi.fn().mockRejectedValue(new Error("readback failed"));
    try {
      await expect(bakeZoneEnvMap({ readRenderTargetPixelsAsync } as unknown as THREE.WebGLRenderer,
        REFLECTION_PROBE_PALETTES["platform-deep"], "desktop")).rejects.toThrow("readback failed");
      expect(targetDispose).toHaveBeenCalledOnce();
      expect(generatorDispose).toHaveBeenCalledOnce();
      expect(geometryDispose).toHaveBeenCalled();
      expect(materialDispose).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("applyZoneEnvResponse", () => {
  const envMap = createZoneEnvMap({ pixels: new Uint16Array(4), width: 1, height: 1 });
  const next = new URLSearchParams("next=1");

  it.each(["", "next=0", "next=true"])("is a no-op with query %j", (query) => {
    const original = new THREE.Texture();
    const material = new THREE.MeshStandardMaterial({ envMap: original, roughness: 0.05, envMapIntensity: 2 });
    applyZoneEnvResponse(material, new URLSearchParams(query), envMap, 1, 1);
    expect(material.envMap).toBe(original);
    expect(material.envMapIntensity).toBe(2);
    expect(material.roughness).toBe(0.05);
    expect(material.version).toBe(0);
  });

  it("clamps roughness and intensity, fades with weight and stays off the base lighting controls", () => {
    const material = new THREE.MeshStandardMaterial({ roughness: 0.05, color: 0x123456, lightMapIntensity: 0.8 });
    applyZoneEnvResponse(material, next, envMap, 1, 2);
    expect(material.envMap).toBe(envMap);
    expect(material.roughness).toBe(0.24);
    expect(material.envMapIntensity).toBe(0.35);
    expect(material.version).toBe(1);

    applyZoneEnvResponse(material, next, envMap, 0.5, 2);
    expect(material.envMapIntensity).toBe(0.175);
    expect(material.version).toBe(1);
    expect(material.color.getHex()).toBe(0x123456);
    expect(material.lightMapIntensity).toBe(0.8);

    material.roughness = 2;
    applyZoneEnvResponse(material, next, envMap, 2, -1);
    expect(material.roughness).toBe(1);
    expect(material.envMapIntensity).toBe(0);
  });
});
