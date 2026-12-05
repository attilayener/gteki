// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";

export type FilmGradeMood =
  | "concourse-fluorescent"
  | "arcade-warm-night"
  | "platform-tunnel"
  | "plaza-airy";

type FogColor = readonly [red: number, green: number, blue: number];
type FogProfile = { readonly color: FogColor } & (
  | { readonly type: "linear"; readonly near: number; readonly far: number }
  | { readonly type: "exp2"; readonly density: number }
);

export interface FilmGradeProfile {
  /** Fixture white point for the mood, in kelvin. */
  readonly whitePointKelvin: number;
  readonly toneMappingExposure: number;
  readonly shadowLift: 0;
  /** Distances are in station metres, and fog colors are linear RGB. */
  readonly fog: FogProfile;
  /** Threshold is scene-linear luminance, before tone mapping. */
  readonly bloom: { readonly threshold: number; readonly strength: number; readonly radius: number };
}

export const FILM_GRADE_PRESETS = {
  "concourse-fluorescent": {
    whitePointKelvin: 4200,
    toneMappingExposure: 1.06,
    shadowLift: 0,
    fog: { type: "exp2", color: [0.024, 0.027, 0.029], density: 0.007 },
    bloom: { threshold: 1.12, strength: 0.12, radius: 0.25 },
  },
  "arcade-warm-night": {
    whitePointKelvin: 3100,
    toneMappingExposure: 1.02,
    shadowLift: 0,
    fog: { type: "exp2", color: [0.036, 0.024, 0.02], density: 0.013 },
    bloom: { threshold: 1.08, strength: 0.24, radius: 0.32 },
  },
  "platform-tunnel": {
    whitePointKelvin: 3900,
    toneMappingExposure: 0.98,
    shadowLift: 0,
    fog: { type: "exp2", color: [0.01, 0.014, 0.021], density: 0.009 },
    bloom: { threshold: 1.2, strength: 0.1, radius: 0.22 },
  },
  "plaza-airy": {
    whitePointKelvin: 4800,
    toneMappingExposure: 1.1,
    shadowLift: 0,
    fog: { type: "linear", color: [0.03, 0.035, 0.04], near: 55, far: 220 },
    bloom: { threshold: 1.25, strength: 0.08, radius: 0.2 },
  },
} as const satisfies Record<FilmGradeMood, FilmGradeProfile>;

const { clamp, lerp, smoothstep } = THREE.MathUtils;

function blendFog(from: FogProfile, to: FogProfile, progress: number, amount: number): FogProfile {
  const color: FogColor = [
    lerp(from.color[0], to.color[0], amount),
    lerp(from.color[1], to.color[1], amount),
    lerp(from.color[2], to.color[2], amount),
  ];
  if (from.type === "exp2" && to.type === "exp2") {
    return { type: "exp2", color, density: lerp(from.density, to.density, amount) };
  }
  if (from.type === "linear" && to.type === "linear") {
    return { type: "linear", color, near: lerp(from.near, to.near, amount), far: lerp(from.far, to.far, amount) };
  }

  // Three.js supports one fog equation per scene. Pass through zero extinction
  // by reducing density on the exp2 side and pushing the linear fog out of view.
  const distance = Math.abs(progress - 0.5);
  if (distance === 0) return { type: "exp2", color, density: 0 };
  const weight = smoothstep(distance, 0, 0.2);
  const fog = progress < 0.5 ? from : to;
  return fog.type === "exp2"
    ? { type: "exp2", color, density: fog.density * weight }
    : { type: "linear", color, near: fog.near / weight, far: fog.far / weight };
}

/** Blend with normalized time or distance progress. */
export function blendFilmGradeProfiles(from: FilmGradeProfile, to: FilmGradeProfile, t: number): FilmGradeProfile {
  if (t <= 0) return from;
  if (t >= 1) return to;
  const amount = smoothstep(t, 0, 1);
  return {
    whitePointKelvin: lerp(from.whitePointKelvin, to.whitePointKelvin, amount),
    toneMappingExposure: lerp(from.toneMappingExposure, to.toneMappingExposure, amount),
    shadowLift: 0,
    fog: blendFog(from.fog, to.fog, t, amount),
    bloom: {
      threshold: lerp(from.bloom.threshold, to.bloom.threshold, amount),
      strength: lerp(from.bloom.strength, to.bloom.strength, amount),
      radius: lerp(from.bloom.radius, to.bloom.radius, amount),
    },
  };
}

/** Feed the returned progress into the next sample for the same ordered zone pair. */
export function resolveZoneFilmGrade(from: FilmGradeMood, to: FilmGradeMood, t: number, previousProgress = t) {
  const target = clamp(t, 0, 1);
  const band = Math.min(0.05, target, 1 - target);
  const progress = clamp(previousProgress, target - band, target + band);
  return { progress, profile: blendFilmGradeProfiles(FILM_GRADE_PRESETS[from], FILM_GRADE_PRESETS[to], progress) };
}

export function applyFogToScene(
  scene: THREE.Scene,
  profile: FilmGradeProfile,
  { enabled = true, renderer }: {
    enabled?: boolean;
    renderer?: { toneMapping: THREE.ToneMapping; toneMappingExposure: number };
  } = {},
): void {
  if (!enabled) return;
  const { fog } = profile;
  const color = new THREE.Color(...fog.color);
  scene.fog = fog.type === "linear"
    ? new THREE.Fog(color, fog.near, fog.far)
    : new THREE.FogExp2(color, fog.density);
  if (renderer) {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = profile.toneMappingExposure;
  }
}

/** Skip the bloom pass when strength is zero. Undefined leaves the host's existing setup alone. */
export function computeBloomParams(profile: FilmGradeProfile, tier: "desktop" | "phone", enabled = true) {
  if (!enabled) return undefined;
  return tier === "phone" ? { ...profile.bloom, strength: 0 } : profile.bloom;
}
