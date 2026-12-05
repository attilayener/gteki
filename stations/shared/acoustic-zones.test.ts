// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { describe, expect, it } from "vitest";
import {
  ACOUSTIC_PROFILES,
  clampAudioGains,
  computeEmitterGain,
  resolveAcousticMix,
  type AcousticZone,
} from "./acoustic-zones.js";

const pos = (x: number, y = 0, z = 0) => ({ x, y, z });
const concourse: AcousticZone = {
  id: "concourse", kind: "concourse-tiled", min: pos(-10, -1, -5), max: pos(0, 2, 5),
};
const retail: AcousticZone = {
  id: "retail", kind: "depato-retail", min: pos(0, -1, -5), max: pos(10, 2, 5),
};
const platform: AcousticZone = {
  id: "platform", kind: "platform-vault", min: pos(-10, -8, -5), max: pos(0, -2, 5),
};
const zones = [concourse, retail, platform];
const start = pos(-2);

describe("acoustic profiles", () => {
  it("models the decay and characteristic bed for each space", () => {
    const expected = {
      "concourse-tiled": [1.4, "crowd-murmur"],
      "platform-vault": [2.4, "train-rumble"],
      "depato-retail": [0.7, "retail-hush"],
      "exit-street-portal": [0.3, "street-traffic-and-signals"],
      "escalator-shaft": [1.1, "mechanical-hum"],
    } as const;
    for (const kind of Object.keys(expected) as (keyof typeof expected)[]) {
      const profile = ACOUSTIC_PROFILES[kind];
      expect([profile.rt60Seconds, profile.bed]).toEqual(expected[kind]);
      expect(profile.bedGain).toBeGreaterThan(0);
      expect(profile.bedGain).toBeLessThanOrEqual(1);
    }
    const tiled = ACOUSTIC_PROFILES["concourse-tiled"];
    const vault = ACOUSTIC_PROFILES["platform-vault"];
    const street = ACOUSTIC_PROFILES["exit-street-portal"];
    const shaft = ACOUSTIC_PROFILES["escalator-shaft"];
    expect(vault.lowpassHz).toBeLessThan(tiled.lowpassHz);
    expect(street.wetGain).toBeLessThan(0.1);
    expect(shaft.resonanceHz).toBeGreaterThan(0);
    expect(shaft.resonanceQ).toBeGreaterThan(tiled.resonanceQ);
  });
});

describe("resolveAcousticMix", () => {
  it("initializes at the listener's floor and uses a dry mix outside mapped space", () => {
    const low = resolveAcousticMix(pos(-2, -4), zones, undefined, 0);
    expect(low.activeZoneId).toBe(platform.id);
    expect(low.weights["platform-vault"]).toBe(1);
    expect(low.rt60Seconds).toBe(2.4);
    const outside = resolveAcousticMix(pos(-2, 0, 6), zones, undefined, 0);
    expect(outside.activeZoneId).toBeNull();
    expect(outside.dryGain).toBe(1);
    expect(outside.wetGain).toBe(0);
    expect(Object.values(outside.bedGains)).toEqual([0, 0, 0, 0, 0]);
  });

  it.each([
    { destination: retail, end: pos(2), name: "retail" },
    { destination: platform, end: pos(-2, -4), name: "the platform" },
  ])("crossfades from the concourse into $name", ({ destination, end }) => {
    const initial = resolveAcousticMix(start, zones, undefined, 0);
    const still = resolveAcousticMix(end, zones, initial, 0);
    expect(still.weights).toEqual(initial.weights);
    expect(still.wetGain).toBe(initial.wetGain);
    expect(still.dryGain).toBe(initial.dryGain);
    expect(still.lowpassHz).toBe(initial.lowpassHz);

    const step = resolveAcousticMix(end, zones, initial, 0.1);
    const weight = step.weights[destination.kind];
    const profile = ACOUSTIC_PROFILES[destination.kind];
    expect(step.activeZoneId).toBe(destination.id);
    expect(weight).toBeGreaterThan(0);
    expect(weight).toBeLessThan(1);
    expect(step.weights[concourse.kind]).toBeCloseTo(1 - weight);
    expect(step.wetGain).toBeCloseTo(initial.wetGain + (profile.wetGain - initial.wetGain) * weight);
    expect(step.dryGain).toBeCloseTo(1 - step.wetGain);
    expect(step.lowpassHz).toBeCloseTo(initial.lowpassHz + (profile.lowpassHz - initial.lowpassHz) * weight);
    expect(step.rt60Seconds).toBeCloseTo(initial.rt60Seconds + (profile.rt60Seconds - initial.rt60Seconds) * weight);
    expect(step.bedGains[concourse.kind]).toBeCloseTo(initial.bedGains[concourse.kind] * (1 - weight));
    expect(step.bedGains[destination.kind]).toBeCloseTo(profile.bedGain * weight);

    const splitStep = resolveAcousticMix(end, zones, step, 0.1);
    const wholeStep = resolveAcousticMix(end, zones, initial, 0.2);
    expect(splitStep.weights[destination.kind]).toBeCloseTo(wholeStep.weights[destination.kind], 12);
    const settled = resolveAcousticMix(end, zones, step, 3);
    expect(settled.weights[destination.kind]).toBeCloseTo(1, 5);
    expect(settled.bedGains[concourse.kind]).toBeCloseTo(0, 5);
    expect(initial.weights[concourse.kind]).toBe(1);
  });

  it("holds both sides of a doorway through jitter and moves out to dry smoothly", () => {
    const initial = resolveAcousticMix(start, zones, undefined, 0);
    const nearRetail = resolveAcousticMix(pos(0.1), zones, initial, 0.5);
    expect(nearRetail.activeZoneId).toBe(concourse.id);
    expect(nearRetail.weights).toEqual(initial.weights);
    const inRetail = resolveAcousticMix(pos(1), zones, nearRetail, 0.5);
    const nearConcourse = resolveAcousticMix(pos(-0.1), zones, inRetail, 0.5);
    expect(nearConcourse.activeZoneId).toBe(retail.id);
    const leaving = resolveAcousticMix(pos(11), zones, nearConcourse, 0.1);
    expect(leaving.activeZoneId).toBeNull();
    expect(leaving.wetGain).toBeGreaterThan(0);
    expect(leaving.wetGain).toBeLessThan(nearConcourse.wetGain);
  });

  it("allows a higher-priority shaft inside a concourse and holds it at the edge", () => {
    const shaft: AcousticZone = {
      id: "shaft", kind: "escalator-shaft", min: pos(-6, -1, -1), max: pos(-4, 2, 1),
    };
    const overlap = [shaft, concourse];
    const initial = resolveAcousticMix(start, overlap, undefined, 0);
    const edge = resolveAcousticMix(pos(-4.1), overlap, initial, 0.5);
    expect(edge.activeZoneId).toBe(concourse.id);
    const inside = resolveAcousticMix(pos(-5), overlap, edge, 0.5);
    expect(inside.activeZoneId).toBe(shaft.id);
    expect(resolveAcousticMix(pos(-3.9), overlap, inside, 0.5).activeZoneId).toBe(shaft.id);
    expect(resolveAcousticMix(pos(-3.5), overlap, inside, 0.5).activeZoneId).toBe(concourse.id);
  });
});

describe("computeEmitterGain", () => {
  it("attenuates by 3D distance, fades to zero at the range limit and scales by transmission", () => {
    const emitter = pos(0);
    expect(computeEmitterGain(emitter, emitter, 2, 10, 1)).toBe(1);
    expect(computeEmitterGain(pos(0, 2), emitter, 2, 10, 1)).toBe(1);
    const middle = computeEmitterGain(pos(0, 6), emitter, 2, 10, 1);
    expect(middle).toBeCloseTo(1 / 6);
    expect(computeEmitterGain(pos(0, 6), emitter, 2, 10, 0.25)).toBeCloseTo(middle * 0.25);
    expect(computeEmitterGain(pos(0, 6), emitter, 2, 10, 0)).toBe(0);
    expect(computeEmitterGain(pos(0, 9.99), emitter, 2, 10, 1)).toBeLessThan(0.00001);
    expect(computeEmitterGain(pos(0, 10), emitter, 2, 10, 1)).toBe(0);
    expect(computeEmitterGain(pos(0, 12), emitter, 2, 10, 1)).toBe(0);
    expect(() => computeEmitterGain(emitter, emitter, 2, 2, 1)).toThrow(RangeError);
  });
});

describe("clampAudioGains", () => {
  const gains = { wet: 1.4, dry: 0.8, crowd: -0.1, train: NaN, shaft: Infinity, retail: -Infinity };

  it("clips finite values and silences non-finite values without mutating input", () => {
    expect(clampAudioGains(gains)).toEqual({ wet: 1, dry: 0.8, crowd: 0, train: 0, shaft: 0, retail: 0 });
    expect(gains.wet).toBe(1.4);
  });

  it("honors mute and autoplay lock over reduced audio, which scales the clamped mix", () => {
    const reduced = clampAudioGains(gains, { reducedAudio: true });
    expect(reduced.wet).toBeCloseTo(0.35);
    expect(reduced.dry).toBeCloseTo(0.28);
    expect(reduced.train).toBe(0);
    for (const policy of [{ muted: true }, { autoplayLocked: true }]) {
      expect(Object.values(clampAudioGains(gains, { ...policy, reducedAudio: true })))
        .toEqual([0, 0, 0, 0, 0, 0]);
    }
  });
});
