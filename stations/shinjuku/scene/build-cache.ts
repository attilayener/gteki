/**
 * Reopen cache for the renderer-neutral part of a Shinjuku build (#72): `buildLayout` and
 * `protectFareAndAccess`. Keyed by the content of the bundle and plan, so reopening the station through
 * the shared explorer (`openStation` again, same parsed bundle or an equal one) skips both.
 *
 * The cache holds a pristine prepared layout, either as the verified bake text or a structural copy
 * of fresh data. `buildStation` appends walls to the layout, so each build gets its own decoded or
 * cloned snapshot. Both preserve Maps and shared references such as the gates.
 *
 * Only the latest content is kept: Shinjuku has one bundle, and a changed bundle replaces the entry.
 */
import type { StationBundle } from "@gteki/schema";
import { buildLayout, roomFloorFill, type Plan } from "./layout.ts";
import { layoutInputKey, readLayoutBake, type LayoutSnapshot } from "./layout-bake.ts";
import { adoptRestrictedAccess, protectFareAndAccess } from "./fare-fence.ts";

export interface PreparedLayout extends LayoutSnapshot {
  /** True when the snapshot was reused (no buildLayout, no fence derivation). */
  cached: boolean;
}
export interface PrepareOptions {
  pitchedCeilings?: boolean;
  /** Preloaded text, consumed only on a reuse cache miss. */
  layoutBakeText?: string | null;
  /** Reuse and fill the per-content snapshot. Off by default so tests that mutate inputs stay isolated. */
  reuse?: boolean;
  /** Passed to protectFareAndAccess; see its doc. Default true. */
  verifyGeneratedInput?: boolean;
}

/** `verified`: the snapshot's fences were confirmed against the generated table's input key. An unverified
 * snapshot (built with verifyGeneratedInput:false) never serves a verified request. */
let entry: { key: string; verified: boolean; snapshot: LayoutSnapshot | string } | null = null;

export function clearLayoutCache() {
  entry = null;
}

export function prepareLayout(bundle: StationBundle, plan: Plan, options: PrepareOptions = {}): PreparedLayout {
  const key = options.reuse ? layoutInputKey(bundle, plan, options.pitchedCeilings !== false) : "";
  const verify = options.verifyGeneratedInput !== false;
  if (entry && options.reuse && entry.key === key && (entry.verified || !verify)) {
    const copy = typeof entry.snapshot === "string"
      ? readLayoutBake(entry.snapshot, key, verify)!
      : structuredClone(entry.snapshot);
    adoptRestrictedAccess(copy.layout, plan, bundle);
    return { ...copy, cached: true };
  }
  const baked = options.reuse ? readLayoutBake(options.layoutBakeText, key, verify) : null;
  if (baked) {
    entry = { key, verified: verify, snapshot: options.layoutBakeText! };
    adoptRestrictedAccess(baked.layout, plan, bundle);
    return { ...baked, cached: true };
  }
  const layout = buildLayout(bundle, plan, options);
  const protection = protectFareAndAccess(layout, plan, bundle, { verifyGeneratedInput: options.verifyGeneratedInput });
  const snapshot = { layout, protection, roomFill: roomFloorFill(layout, plan) };
  if (options.reuse) entry = { key, verified: verify, snapshot: structuredClone(snapshot) };
  return { ...snapshot, cached: false };
}
