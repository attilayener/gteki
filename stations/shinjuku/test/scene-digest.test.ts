import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { loadShinjukuBundle } from "../data/bundle.ts";
import planJson from "../data/plan.json" with { type: "json" };
import type { Plan } from "../scene/layout.ts";
import expected from "./fixtures/scene-digest.json" with { type: "json" };
import { buildStation } from "../scene/build.ts";
import { clearLayoutCache, prepareLayout } from "../scene/build-cache.ts";
import generated from "../scene/fare-restricted.generated.json" with { type: "json" };
import { protectFareAndAccess } from "../scene/fare-fence.ts";
import { buildLayout } from "../scene/layout.ts";
import { exactHash, fullDigest, protectOnly, stationDigest, visualDigest, withCanvasStub, type FullDigest } from "./helpers/scene-digest.ts";

/**
 * #72 guard. test/fixtures/scene-digest.json was captured from the unmodified code at fe8d3b6 (the #61
 * candidate head). Colliders, walls, floors, fences, camera blockers, restricted-area output and the
 * post-build layout are compared byte for byte; visual meshes are compared as per-material triangle sets,
 * so re-batching is allowed but a changed, dropped or added triangle is not.
 * #49 intentionally adds the visual escalator shell to the wall/ceiling entries only; all
 * physical fields retain their original values. Removing those two batches reproduced
 * the previous visual digest before updating the fixture.
 * #342 adds original identity faces/cases/hangers and their sign semantics; the fixture was
 * regenerated from the build. All physical, spawn and fare-protection fields remain unchanged.
 * The vertical transport pass (docs/visual/vertical-gap.md) restyles stair and escalator visuals: regenerated; protect,
 * station, walkable, colliders and camera blockers are unchanged, and `semantic` differs only in one portal mesh's
 * child index (49 -> 54, two meshes added before it).
 * Vertical batch 3 adds 16 luminaires under the escalator shell soffits (the instanced linear-light batch, +384 triangles);
 * regenerated, every other field unchanged.
 * #789 (2026-11-04 JST) repairs 13 node display heights and removes eight approximation flags.
 * Regenerated with the existing helper and fare cache: physical buffers follow the repaired levels.
 * #870 replaces the platform door leaves with openings that line up with the train doors; the
 * psd/psdLeaf/accent visual triangle sets change, every physical field and propWall stays identical.
 * #342 (2026-11-06 JST) moves identity:spawn 4 m ahead / 0.5 m left of the Explorer spawn at 70 degrees and gate 1 toward its paid side;
 * regenerated, only the two identity visual hashes change.
 * #858 item 12 (2026-11-06 JST) adds one merged wall-props mesh; only the visual map gains its material
 * entry. protect, station, walkable, colliders, camera blockers, walls, semantic and spawn are unchanged.
 * #1032 (2026-11-09 JST): corner wall piece kept
 * #860 (2026-11-09 JST): raised train changes the five visible train material triangle hashes.
 * #1059 (2026-11-09 JST): small-profile car changes the five visible train material triangle hashes.
 * 2026-11-12 JST: fixture remeasured after rebasing on #1213; unchanged.
 * #1192 (2026-11-13 JST): restore 1.10 m of B3 wall and collider; regenerate affected
 * wall/cladding hashes. Floors, fences, camera blockers, props and spawn remain unchanged.
 * #1169 (2026-11-14 JST): shaft stripe UV datums change the wall visual hash only.
 * #1238/#1243 (2026-11-16 JST): stair insets change visual sets (#1238.1 split out); physical fields unchanged.
 * Slim railings and tiled top treads change visual sets, stair/nosing camera buffers and nosing semantics.
 */
const { bundle } = loadShinjukuBundle();
const plan = planJson as unknown as Plan;
const base = expected as unknown as FullDigest;

export function expectIdentical(got: FullDigest) {
  expect(got.protect).toEqual(base.protect); // protectFareAndAccess + layout pads
  expect(got.station).toEqual(base.station); // layout and propWalls after buildStation
  for (const q of ["low", "high"] as const) {
    const g = got.scene[q], b = base.scene[q];
    // Collision-class buffers: byte-identical.
    expect(g.walkable, `${q} walkable`).toEqual(b.walkable);
    expect(g.colliders, `${q} colliders`).toEqual(b.colliders);
    expect(g.cameraBlockers, `${q} cameraBlockers`).toEqual(b.cameraBlockers);
    expect(g.cameraBlockerIsCollider, `${q} blocker identity`).toEqual(b.cameraBlockerIsCollider);
    expect(g.walls, `${q} walls`).toBe(b.walls);
    expect(g.semantic, `${q} roles/portals/signage`).toEqual(b.semantic);
    expect(g.spawnPoints, `${q} spawn`).toBe(b.spawnPoints);
    // Visual meshes: identical triangle sets per material.
    expect(g.visual, `${q} visual`).toEqual(b.visual);
  }
}

describe("#72 load-cost changes leave collision and fence geometry byte-identical", () => {
  it("a cold build (layout cache miss, then hit) matches the checked-in digest", async () => {
    clearLayoutCache();
    expectIdentical(await fullDigest(bundle, plan));
  }, 120_000);

  it("a reopen (every layout from the cache) matches the checked-in digest", async () => {
    clearLayoutCache();
    expect(prepareLayout(bundle, plan, { reuse: true }).cached).toBe(false); // prime
    expect(prepareLayout(bundle, plan, { reuse: true }).cached).toBe(true);
    expectIdentical(await fullDigest(bundle, plan));
  }, 120_000);

  it("buildStation mutates its own copy: repeated cached builds never see each other's walls", () => {
    clearLayoutCache();
    const digests = [0, 1, 2].map(() => withCanvasStub(() => {
      const built = buildStation(bundle, plan, { quality: "low", reuseLayout: true, verifyRestrictedInput: true });
      const d = stationDigest(built);
      built.dispose();
      return d;
    }));
    for (const d of digests) expect(d).toEqual(base.station);
    // The snapshot itself is still the pristine post-protect layout.
    const { shaftCeilingPreview: _render, ...physical } = prepareLayout(bundle, plan, { reuse: true }).layout;
    expect(exactHash(physical)).toBe(base.protect.layoutAfterProtect);
  }, 120_000);

  it("publishes exactly the modelled stair-run edge ids", () => {
    const expectedEdges = prepareLayout(bundle, plan, { reuse: true }).layout.runs.filter((r) => r.mode === "stairs").map((r) => r.edgeId);
    const built = withCanvasStub(() => buildStation(bundle, plan, { quality: "low", reuseLayout: true }));
    expect(expectedEdges.length).toBeGreaterThan(0);
    expect(built.root.userData.modelledStairEdges).toEqual(expectedEdges);
    built.dispose();
  }, 120_000);

  it("every mesh drawn with a vertex-colour material carries a colour attribute", () => {
    withCanvasStub(() => {
      const built = buildStation(bundle, plan, { quality: "low" });
      const missing: string[] = [];
      built.root.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        if (mats.some((m) => m.vertexColors) && !o.geometry.attributes.color) missing.push(o.name || o.uuid);
      });
      built.dispose();
      expect(missing).toEqual([]);
    });
  }, 120_000);

  it("derives the street layer itself when the baked table is not used, with the same result", () => {
    // The scene hook adds the merged wall-props mesh (#858 item 12) on top of the station root;
    // buildStation has none, so drop that group from the hook-built fixture before comparing.
    const WALL_PROPS_VISUAL = '["MeshBasicMaterial","","ffffff",null,null,1,false,0,true,null,null,true,true,true,false,false,false]#visible=true#order=0#instanced=false';
    const stationVisual = { ...base.scene.low.visual };
    delete stationVisual[WALL_PROPS_VISUAL];
    for (const useBakedSurface of [true, false]) {
      const built = withCanvasStub(() => buildStation(bundle, plan, { quality: "low", useBakedSurface }));
      // The flag is set where the seed is chosen: the table was really used, or really not.
      expect(built.root.getObjectByName("surface-render-only")!.userData.bakedSurface, `table used, useBakedSurface=${useBakedSurface}`).toBe(useBakedSurface);
      expect(stationDigest(built), `useBakedSurface=${useBakedSurface}`).toEqual(base.station);
      // The scene hook also adds an empty viewer probe; compare drawn triangles only.
      const drawn = (v: FullDigest["scene"]["low"]["visual"]) => Object.fromEntries(Object.entries(v).filter(([, g]) => g.triangles > 0));
      expect(drawn(visualDigest(built.root)), `useBakedSurface=${useBakedSurface}`).toEqual(drawn(stationVisual));
      built.dispose();
    }
  }, 120_000);

  it("keys the cache by content: a changed bundle or plan never reuses the snapshot", () => {
    clearLayoutCache();
    expect(prepareLayout(bundle, plan, { reuse: true }).cached).toBe(false);
    expect(prepareLayout(bundle, plan, { reuse: true }).cached).toBe(true);
    // An equal copy is the same content (a re-parsed bundle after reopen).
    expect(prepareLayout(structuredClone(bundle), structuredClone(plan), { reuse: true }).cached).toBe(true);
    const moved = { ...bundle, nodes: bundle.nodes.map((n, i) => (i ? n : { ...n, position: { ...n.position, x: n.position.x + 0.001 } })) };
    expect(prepareLayout(moved, plan, { reuse: true }).cached).toBe(false);
    const level = plan.levels[0]!;
    const replanned = { ...plan, levels: [{ ...level, renderElevationM: level.renderElevationM + 0.001 }, ...plan.levels.slice(1)] };
    expect(prepareLayout(bundle, replanned, { reuse: true }).cached).toBe(false);
    // A snapshot built without the restricted-input check never serves a request that wants the check.
    clearLayoutCache();
    expect(prepareLayout(bundle, plan, { reuse: true, verifyGeneratedInput: false }).cached).toBe(false);
    expect(prepareLayout(bundle, plan, { reuse: true, verifyGeneratedInput: false }).cached).toBe(true);
    expect(prepareLayout(bundle, plan, { reuse: true }).cached).toBe(false); // verified request: rebuilt and verified
    expect(prepareLayout(bundle, plan, { reuse: true }).cached).toBe(true);
    expect(prepareLayout(bundle, plan, { reuse: true, verifyGeneratedInput: false }).cached).toBe(true); // verified serves unverified
    // Without reuse nothing is read or written.
    clearLayoutCache();
    expect(prepareLayout(bundle, plan).cached).toBe(false);
    expect(prepareLayout(bundle, plan, { reuse: true }).cached).toBe(false);
  }, 120_000);

  it("restricted input hashing is a pure check: skipping it yields the same fences as verifying it", () => {
    const verified = protectOnly(bundle, plan);
    expect(verified.cacheHit).toBe(true); // the key matched, so the table was used
    expect(protectOnly(bundle, plan, { verifyGeneratedInput: false })).toEqual(verified);
    expect(verified).toEqual(base.protect);
    // Shipped code still verifies at load (buildScene passes verifyRestrictedInput: true) as defence in depth.
    // Root CI (`root-test`, #148) runs this file: a fresh derivation that reproduces the table and its key
    // exactly is the CI guard, so a stale table fails here too.
    let fresh: { inputKey: string } | undefined;
    protectFareAndAccess(buildLayout(bundle, plan), plan, bundle, { recomputeRestricted: true, onRestricted: (r) => { fresh = r; } });
    expect(fresh?.inputKey).toBe(generated.inputKey);
    expect(fresh).toEqual(generated);
  }, 60_000);
});
