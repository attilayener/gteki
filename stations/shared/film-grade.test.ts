// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  applyFogToScene,
  blendFilmGradeProfiles,
  computeBloomParams,
  FILM_GRADE_PRESETS,
  resolveZoneFilmGrade,
} from "./film-grade";

const concourse = "concourse-fluorescent";
const arcade = "arcade-warm-night";
const platform = "platform-tunnel";
const plaza = "plaza-airy";

describe("film grade presets", () => {
  it("preserves true blacks and limits bloom to HDR highlights", () => {
    expect(Object.keys(FILM_GRADE_PRESETS)).toEqual([concourse, arcade, platform, plaza]);
    for (const profile of Object.values(FILM_GRADE_PRESETS)) {
      expect(profile.shadowLift).toBe(0);
      expect(profile.toneMappingExposure).toBeGreaterThanOrEqual(0.8);
      expect(profile.toneMappingExposure).toBeLessThanOrEqual(1.2);
      expect(profile.bloom.threshold).toBeGreaterThan(1);
    }
    expect(FILM_GRADE_PRESETS[concourse].whitePointKelvin).toBe(4200);
    expect(FILM_GRADE_PRESETS[concourse].bloom.threshold).toBeGreaterThanOrEqual(1.05);
    expect(FILM_GRADE_PRESETS[arcade].bloom.strength).toBeGreaterThan(FILM_GRADE_PRESETS[concourse].bloom.strength);
  });
});

describe("zone transitions", () => {
  it("eases from either end, interpolates the midpoint and clamps overshoot", () => {
    const from = FILM_GRADE_PRESETS[concourse];
    const to = FILM_GRADE_PRESETS[arcade];
    expect(blendFilmGradeProfiles(from, to, -0.1)).toEqual(from);
    expect(blendFilmGradeProfiles(from, to, 1.1)).toEqual(to);
    const midpoint = blendFilmGradeProfiles(from, to, 0.5);
    expect(midpoint.shadowLift).toBe(0);
    expect(midpoint.whitePointKelvin).toBe((from.whitePointKelvin + to.whitePointKelvin) / 2);
    expect(midpoint.toneMappingExposure).toBeCloseTo((from.toneMappingExposure + to.toneMappingExposure) / 2);
    expect(midpoint.bloom.threshold).toBeCloseTo((from.bloom.threshold + to.bloom.threshold) / 2);
    expect(midpoint.fog.color[0]).toBeCloseTo((from.fog.color[0] + to.fog.color[0]) / 2);
    expect(midpoint.fog).toMatchObject({ type: "exp2", density: (from.fog.density + to.fog.density) / 2 });
    expect(blendFilmGradeProfiles(from, to, 0.25).whitePointKelvin).toBeGreaterThan(
      THREE.MathUtils.lerp(from.whitePointKelvin, to.whitePointKelvin, 0.25),
    );
    expect(blendFilmGradeProfiles(from, to, 0.75).whitePointKelvin).toBeLessThan(
      THREE.MathUtils.lerp(from.whitePointKelvin, to.whitePointKelvin, 0.75),
    );
  });

  it("holds progress through boundary jitter and settles at both endpoints", () => {
    const middle = resolveZoneFilmGrade(concourse, arcade, 0.5);
    for (const jitter of [0.48, 0.52]) {
      expect(resolveZoneFilmGrade(concourse, arcade, jitter, middle.progress)).toEqual(middle);
    }
    const forward = resolveZoneFilmGrade(concourse, arcade, 0.65, middle.progress);
    expect(forward.progress).toBeCloseTo(0.6);
    expect(resolveZoneFilmGrade(concourse, arcade, 0.63, forward.progress)).toEqual(forward);
    expect(resolveZoneFilmGrade(concourse, arcade, 0.53, forward.progress).progress).toBeCloseTo(0.58);
    expect(resolveZoneFilmGrade(concourse, arcade, 1, forward.progress).profile).toEqual(FILM_GRADE_PRESETS[arcade]);
    expect(resolveZoneFilmGrade(concourse, arcade, 0, forward.progress).profile).toEqual(FILM_GRADE_PRESETS[concourse]);
  });

  it("clears fog at the model switch in either direction", () => {
    const exp2 = FILM_GRADE_PRESETS[platform];
    const linear = FILM_GRADE_PRESETS[plaza];
    for (const [from, to, expProgress, linearProgress] of [
      [exp2, linear, 0.499, 0.501],
      [linear, exp2, 0.501, 0.499],
    ] as const) {
      const expSide = blendFilmGradeProfiles(from, to, expProgress).fog;
      const linearSide = blendFilmGradeProfiles(from, to, linearProgress).fog;
      expect(expSide.type).toBe("exp2");
      if (expSide.type === "exp2") expect(expSide.density).toBeLessThan(0.000001);
      expect(blendFilmGradeProfiles(from, to, 0.5).fog).toMatchObject({ type: "exp2", density: 0 });
      expect(linearSide.type).toBe("linear");
      if (linearSide.type === "linear") expect(linearSide.near).toBeGreaterThan(200);
    }
  });
});

describe("applying a film grade", () => {
  it("disables phone bloom while preserving identical base exposure and fog", () => {
    const { profile } = resolveZoneFilmGrade(arcade, platform, 0.4);
    const desktop = computeBloomParams(profile, "desktop");
    const phone = computeBloomParams(profile, "phone");
    expect(desktop).toEqual(profile.bloom);
    expect(desktop.strength).toBeGreaterThan(0);
    expect(phone).toEqual({ ...desktop, strength: 0 });

    const desktopScene = new THREE.Scene();
    const phoneScene = new THREE.Scene();
    const desktopRenderer = { toneMapping: THREE.NoToneMapping, toneMappingExposure: 1 };
    const phoneRenderer = { toneMapping: THREE.NoToneMapping, toneMappingExposure: 1 };
    applyFogToScene(desktopScene, profile, { renderer: desktopRenderer });
    applyFogToScene(phoneScene, profile, { renderer: phoneRenderer });
    expect(phoneScene.fog).toEqual(desktopScene.fog);
    expect(phoneRenderer).toEqual(desktopRenderer);
    expect(desktopRenderer).toEqual({
      toneMapping: THREE.ACESFilmicToneMapping,
      toneMappingExposure: profile.toneMappingExposure,
    });
  });

  it("uses standard Three.js fog for both models and leaves state alone when off", () => {
    const scene = new THREE.Scene();
    const existing = new THREE.Fog(0x123456, 1, 2);
    scene.fog = existing;
    const renderer = { toneMapping: THREE.NoToneMapping, toneMappingExposure: 0.75 };
    const exp = FILM_GRADE_PRESETS[platform];
    const linear = FILM_GRADE_PRESETS[plaza];
    applyFogToScene(scene, exp, { enabled: false, renderer });
    expect(computeBloomParams(exp, "desktop", false)).toBeUndefined();
    expect(scene.fog).toBe(existing);
    expect(renderer).toEqual({ toneMapping: THREE.NoToneMapping, toneMappingExposure: 0.75 });
    applyFogToScene(scene, exp);
    expect(scene.fog).toBeInstanceOf(THREE.FogExp2);
    expect(scene.fog).toMatchObject({ density: exp.fog.density, color: new THREE.Color(...exp.fog.color) });
    applyFogToScene(scene, linear);
    expect(scene.fog).toBeInstanceOf(THREE.Fog);
    expect(scene.fog).toMatchObject({ near: linear.fog.near, far: linear.fog.far, color: new THREE.Color(...linear.fog.color) });
  });
});
