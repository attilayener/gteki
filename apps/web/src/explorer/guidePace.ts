import { escalatorHeight } from "@gteki/scene-api";
import type { Instruction, PolylinePoint, RouteStep } from "@gteki/navigation";
import type { EdgeMode } from "@gteki/schema";
import { instructionPoints } from "@gteki/navigation";
import { ESCALATOR_MPS } from "@gteki/scene-api";

/** Guide speed tiers the HUD cycles through (m/s): walking pace, the avatar's run, and a fast-forward for long routes. */
export const GUIDE_TIERS = [
  { id: "walk", mps: 1.6 },
  { id: "run", mps: 3.4 },
  { id: "fast", mps: 6.8 },
] as const;

export type GuideTierId = (typeof GUIDE_TIERS)[number]["id"];

export const DEFAULT_GUIDE_TIER: GuideTierId = "run";

/** Every instruction but a wait stays on screen at least this long, so its text is readable at any tier. */
export const MIN_INSTRUCTION_S = 1.8;

/** The guide never crawls: a span's cap is floored here so a tiny instruction span cannot stall progress. */
export const MIN_GUIDE_MPS = 0.2;

/** On the fast tier connector speeds are time-lapsed by this factor (dwell caps are not). */
export const FAST_CONNECTOR_SCALE = 2;

/** Believable top speeds (m/s along the path) on connectors; other modes are uncapped. */
export const CONNECTOR_MPS: Partial<Record<EdgeMode, number>> = { stairs: 0.9, escalator: ESCALATOR_MPS, elevator: 1.5, gate: 1.6 };

/** A stretch [fromS, toS) of the polyline where the guide may not go faster than `maxMps`; `scales` caps stretch on the fast tier. */
export interface PaceSpan {
  fromS: number;
  toS: number;
  maxMps: number;
  scales: boolean;
  /** Explicit connector identity; dwell-only spans leave this unset. */
  mode?: EdgeMode;
}

export function isGuideTier(value: unknown): value is GuideTierId {
  return GUIDE_TIERS.some((t) => t.id === value);
}

export function nextGuideTier(id: GuideTierId): GuideTierId {
  const i = GUIDE_TIERS.findIndex((t) => t.id === id);
  return GUIDE_TIERS[(i + 1) % GUIDE_TIERS.length]!.id;
}

export function guideTierSpeed(id: GuideTierId): number {
  return GUIDE_TIERS.find((t) => t.id === id)!.mps;
}

function cumulativeS(polyline: readonly PolylinePoint[]): number[] {
  const cum = [0];
  for (let i = 1; i < polyline.length; i++) {
    const a = polyline[i - 1]!;
    const b = polyline[i]!;
    cum.push(cum[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
  }
  return cum;
}

/** Length (m) of the polyline: the distance the guide covers end to end. */
export function polylineLengthM(polyline: readonly PolylinePoint[]): number {
  return cumulativeS(polyline).at(-1) ?? 0;
}

/** Connector caps per polyline segment (by the step it belongs to) and a dwell cap per non-wait instruction. */
export function guidePaceSpans(polyline: readonly PolylinePoint[], steps: readonly Pick<RouteStep, "mode">[], instructions: readonly Instruction[]): PaceSpan[] {
  const cum = cumulativeS(polyline);
  const spans: PaceSpan[] = [];
  for (let i = 1; i < polyline.length; i++) {
    const mode = steps[polyline[i]!.stepIndex]?.mode;
    const cap = mode === undefined ? undefined : CONNECTOR_MPS[mode];
    if (cap !== undefined && cum[i]! > cum[i - 1]!) spans.push({ fromS: cum[i - 1]!, toS: cum[i]!, maxMps: cap, scales: mode !== "escalator", mode });
  }
  for (const ins of instructions) {
    if (ins.kind === "wait") continue;
    const pts = instructionPoints(polyline, ins);
    if (pts.length < 2) continue;
    const fromS = cum[polyline.indexOf(pts[0]!)]!;
    const toS = cum[polyline.indexOf(pts[pts.length - 1]!)]!;
    if (toS > fromS) spans.push({ fromS, toS, maxMps: (toS - fromS) / MIN_INSTRUCTION_S, scales: false });
  }
  // Ease down/up on the landing, leaving the entire ride at the step band's speed.
  // Short constant-speed slices use the same exact integration as every other pace cap.
  const rides = spans.filter((sp) => sp.mode === "escalator");
  for (const ride of rides) {
    for (const boarding of [true, false]) {
      const edge = boarding ? ride.fromS : ride.toS;
      if (rides.some((other) => other !== ride && (boarding ? other.toS : other.fromS) === edge)) continue;
      for (let i = 0; i < 40; i++) {
        const near = i * 0.05, far = (i + 1) * 0.05;
        const fromS = Math.max(0, boarding ? edge - far : edge + near);
        const toS = Math.min(cum.at(-1)!, boarding ? edge - near : edge + far);
        if (toS > fromS) spans.push({ fromS, toS, maxMps: ESCALATOR_MPS + (GUIDE_TIERS[2].mps - ESCALATOR_MPS) * ((near + far) / 4) ** 2, scales: false });
      }
    }
  }
  return spans;
}

/** Stair lens hint from route semantics, including shallow connectors below the vertical-speed threshold. */
export function guideOnStairs(s: number, spans: readonly PaceSpan[]): boolean {
  return spans.some((sp) => (sp.mode === "stairs" || sp.mode === "escalator") && s >= sp.fromS && s < sp.toS);
}

/** Keep stair framing until the follow boom has cleared the last stair segment. */
export function guideStairCamera(s: number, spans: readonly PaceSpan[], boomM: number): boolean {
  return spans.some((sp) => sp.mode === "stairs" && s >= sp.fromS && s < sp.toS + boomM);
}

/** True while `s` is on an escalator span: the rider stands still and the steps carry them. */
export function guideOnEscalator(s: number, spans: readonly PaceSpan[]): boolean {
  return spans.some((sp) => sp.mode === "escalator" && s >= sp.fromS && s < sp.toS);
}

/** The escalator span containing `s`, or starting within `leadM` ahead of it. */
export function escalatorSpanAt(s: number, spans: readonly PaceSpan[], leadM = 0): PaceSpan | undefined {
  return spans.find((sp) => sp.mode === "escalator" && s >= sp.fromS - leadM && s < sp.toS);
}

/** The guide's speed (m/s) at distance `s`: the tier's, capped by every span containing `s`, never below MIN_GUIDE_MPS. */
export function guideSpeedAt(s: number, tier: GuideTierId, spans: readonly PaceSpan[]): number {
  if (guideOnEscalator(s, spans)) return ESCALATOR_MPS;
  let mps = guideTierSpeed(tier);
  for (const sp of spans) {
    if (s < sp.fromS || s >= sp.toS) continue;
    mps = Math.min(mps, sp.scales && tier === "fast" ? sp.maxMps * FAST_CONNECTOR_SCALE : sp.maxMps);
  }
  return Math.max(MIN_GUIDE_MPS, mps);
}

/**
 * Distance (m) the guide covers in `dt` seconds from `s`, integrating the speed piecewise so a frame that crosses a
 * span edge uses each side's own speed (a short instruction's dwell cap is never skipped by a big step).
 */
export function pacedDistance(s: number, dt: number, tier: GuideTierId, spans: readonly PaceSpan[]): number {
  let at = s;
  let remaining = dt;
  for (let i = 0; i < 64 && remaining > 0; i++) {
    const v = guideSpeedAt(at, tier, spans);
    let edge = Infinity;
    for (const sp of spans) {
      if (sp.fromS > at && sp.fromS < edge) edge = sp.fromS;
      if (sp.toS > at && sp.toS < edge) edge = sp.toS;
    }
    if (v * remaining <= edge - at) return at + v * remaining - s;
    remaining -= (edge - at) / v;
    at = edge;
  }
  return at + guideSpeedAt(at, tier, spans) * Math.max(0, remaining) - s;
}

/**
 * Seconds the guide takes to cover `totalM` at `tier` (stops at waits excluded). Speed is constant between span edges,
 * so this sums each stretch at the speed pacedDistance would use there: the two agree exactly.
 */
export function pacedDuration(totalM: number, tier: GuideTierId, spans: readonly PaceSpan[], fromS = 0): number {
  const edges = new Set<number>([fromS, totalM]);
  for (const sp of spans) for (const e of [sp.fromS, sp.toS]) if (e > fromS && e < totalM) edges.add(e);
  const at = [...edges].sort((a, b) => a - b);
  let seconds = 0;
  for (let i = 1; i < at.length; i++) seconds += (at[i]! - at[i - 1]!) / guideSpeedAt(at[i - 1]!, tier, spans);
  return seconds;
}

/** The pace (m/s) the guide averages over the route at `tier`: length over paced duration; the tier's speed for an empty route. */
export function effectivePace(totalM: number, tier: GuideTierId, spans: readonly PaceSpan[]): number {
  return totalM > 0 ? totalM / pacedDuration(totalM, tier, spans) : guideTierSpeed(tier);
}

/** What the HUD shows for the tier: the route's effective pace and the tier's top speed, one decimal each; `approx` unless they round alike (open corridor). */
export function paceReadout(totalM: number, tier: GuideTierId, spans: readonly PaceSpan[]): { pace: string; top: string; approx: boolean } {
  const pace = effectivePace(totalM, tier, spans).toFixed(1);
  const top = guideTierSpeed(tier).toFixed(1);
  return { pace, top, approx: pace !== top };
}

/** Ride elevation over the whole route step, including any intermediate polyline samples. Speed stays in route distance. */
export function guideEscalatorHeight(p: { x: number; z: number; segment: number }, points: readonly { x: number; y: number; z: number }[], steps: readonly number[]): number {
  const step = steps[p.segment + 1]!;
  const a = points[Math.max(0, steps.indexOf(step) - 1)]!, b = points[steps.lastIndexOf(step)]!;
  const lo = a.y <= b.y ? a : b, hi = a.y <= b.y ? b : a;
  const length = Math.hypot(hi.x - lo.x, hi.z - lo.z);
  const along = ((p.x - lo.x) * (hi.x - lo.x) + (p.z - lo.z) * (hi.z - lo.z)) / length;
  return lo.y + escalatorHeight(along, length, hi.y - lo.y);
}
