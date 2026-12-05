// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors

// Perceptual presets for underground stations. RT60 and filter settings are design targets.
export const ACOUSTIC_PROFILES = {
  "concourse-tiled": {
    rt60Seconds: 1.4, wetGain: 0.27, lowpassHz: 6200,
    bed: "crowd-murmur", bedGain: 0.24, resonanceHz: 0, resonanceQ: 0,
  },
  "platform-vault": {
    rt60Seconds: 2.4, wetGain: 0.42, lowpassHz: 2100,
    bed: "train-rumble", bedGain: 0.3, resonanceHz: 0, resonanceQ: 0,
  },
  "depato-retail": {
    rt60Seconds: 0.7, wetGain: 0.13, lowpassHz: 3200,
    bed: "retail-hush", bedGain: 0.12, resonanceHz: 0, resonanceQ: 0,
  },
  "exit-street-portal": {
    rt60Seconds: 0.3, wetGain: 0.04, lowpassHz: 10500,
    bed: "street-traffic-and-signals", bedGain: 0.22, resonanceHz: 0, resonanceQ: 0,
  },
  "escalator-shaft": {
    rt60Seconds: 1.1, wetGain: 0.33, lowpassHz: 4800,
    bed: "mechanical-hum", bedGain: 0.19, resonanceHz: 1200, resonanceQ: 5,
  },
} as const;

export type AcousticZoneKind = keyof typeof ACOUSTIC_PROFILES;
type Position = Readonly<{ x: number; y: number; z: number }>;

/** A box in station-space metres with a unique ID. */
export interface AcousticZone {
  readonly id: string;
  readonly kind: AcousticZoneKind;
  readonly min: Position;
  readonly max: Position;
}

export interface AcousticMix {
  readonly activeZoneId: string | null;
  /** Profile crossfade weights. Any remainder goes to the unmapped dry mix. */
  readonly weights: Readonly<Record<AcousticZoneKind, number>>;
  readonly rt60Seconds: number;
  readonly wetGain: number;
  readonly dryGain: number;
  readonly lowpassHz: number;
  readonly bedGains: Readonly<Record<AcousticZoneKind, number>>;
}

export interface AudioGainPolicy {
  readonly muted?: boolean;
  readonly reducedAudio?: boolean;
  readonly autoplayLocked?: boolean;
}

const KINDS = Object.keys(ACOUSTIC_PROFILES) as AcousticZoneKind[];
const HYSTERESIS_METRES = 0.25;
const CROSSFADE_SECONDS = 0.25;
const DRY_LOWPASS_HZ = 20_000;

function contains(zone: AcousticZone, pos: Position, margin: number): boolean {
  return pos.x >= zone.min.x - margin && pos.x <= zone.max.x + margin
    && pos.y >= zone.min.y - margin && pos.y <= zone.max.y + margin
    && pos.z >= zone.min.z - margin && pos.z <= zone.max.z + margin;
}

/**
 * Resolve a frame using elapsed seconds and the preceding mix, if any.
 * Earlier zones take precedence in overlaps. Allow a higher-priority zone
 * to take over once the listener enters its inset, and hold the active zone
 * until the listener leaves its expanded bounds.
 */
export function resolveAcousticMix(
  pos: Position, zones: readonly AcousticZone[], prevState: AcousticMix | undefined, dt: number,
): AcousticMix {
  const previous = zones.find((zone) => zone.id === prevState?.activeZoneId);
  const active = previous && contains(previous, pos, HYSTERESIS_METRES)
    ? zones.find((zone) => zone === previous || contains(zone, pos, -HYSTERESIS_METRES))
    : zones.find((zone) => contains(zone, pos, 0));
  const blend = Number.isFinite(dt) ? -Math.expm1(-Math.max(0, dt) / CROSSFADE_SECONDS) : 0;
  const weights = { "concourse-tiled": 0, "platform-vault": 0, "depato-retail": 0, "exit-street-portal": 0, "escalator-shaft": 0 };
  const bedGains = { ...weights };
  let rt60Seconds = 0;
  let wetGain = 0;
  let lowpassHz = DRY_LOWPASS_HZ;

  for (const kind of KINDS) {
    const target = active?.kind === kind ? 1 : 0;
    const previousWeight = prevState?.weights[kind] ?? target;
    const weight = previousWeight + (target - previousWeight) * blend;
    const profile = ACOUSTIC_PROFILES[kind];
    weights[kind] = weight;
    bedGains[kind] = profile.bedGain * weight;
    rt60Seconds += profile.rt60Seconds * weight;
    wetGain += profile.wetGain * weight;
    lowpassHz += (profile.lowpassHz - DRY_LOWPASS_HZ) * weight;
  }

  return { activeZoneId: active?.id ?? null, weights, rt60Seconds, wetGain, dryGain: 1 - wetGain, lowpassHz, bedGains };
}

function unitGain(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

/** Inverse-distance gain with a smooth range fade. Occlusion is transmission from 0 to 1. */
export function computeEmitterGain(
  listenerPos: Position, emitterPos: Position, refDist: number, maxDist: number, occlusionFactor: number,
): number {
  if (!(0 < refDist && refDist < maxDist && Number.isFinite(maxDist))) {
    throw new RangeError("Emitter distances must satisfy 0 < refDist < maxDist < Infinity");
  }
  const distance = Math.hypot(listenerPos.x - emitterPos.x, listenerPos.y - emitterPos.y, listenerPos.z - emitterPos.z);
  const t = unitGain((Math.min(distance, maxDist) - refDist) / (maxDist - refDist));
  const rangeFade = (1 - t) ** 2 * (1 + 2 * t);
  return unitGain(refDist / Math.max(refDist, distance) * rangeFade) * unitGain(occlusionFactor);
}

/** Clamp a flat set of named gains before applying the output policy. */
export function clampAudioGains<K extends string>(
  gains: Readonly<Record<K, number>>, policy: AudioGainPolicy = {},
): Record<K, number> {
  const scale = policy.muted || policy.autoplayLocked ? 0 : policy.reducedAudio ? 0.35 : 1;
  const safe: Record<K, number> = { ...gains };
  for (const name in safe) safe[name] = unitGain(safe[name]) * scale;
  return safe;
}
