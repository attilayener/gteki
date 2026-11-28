import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as THREE from "three";
import type { StationScene } from "@gteki/scene-api";
import { loadShinjukuBundle } from "../data/bundle.ts";
import { buildScene, planBundle } from "../gteki/scene.ts";
import { prepareLayout } from "../scene/build-cache.ts";
import { escalatorShellGeometry, soffitGeometry, HEAD_BAND, SHELL_RISE, STREET_UNDERSIDE } from "../scene/build.ts";
import { buildLayout, pointInRings, soffitHeight, RUN_WALL_OFFSET, type Plan, type SlabPoly, type XY, type XYZ } from "../scene/layout.ts";
import plan from "../data/plan.json" with { type: "json" };
import baseline from "./fixtures/scene-digest.json" with { type: "json" };
import { exactHash, geometryBytesHash, withCanvasStub } from "./helpers/scene-digest.ts";
import { prepareRayTrees } from "../../../apps/web/src/explorer/meshBvh.ts";
import { castAll } from "../../../apps/web/src/explorer/raycast.ts";

const { bundle } = loadShinjukuBundle();
let layout: ReturnType<typeof buildLayout>;
let runs: typeof layout.runs;
const v3 = (p: XYZ) => new THREE.Vector3(p.x, p.z, -p.y);

describe("#49 render-only escalator enclosure", () => {
  let scene: StationScene;
  let sides: THREE.Mesh, soffits: THREE.Mesh;
  // The shell is drawn with the wall/ceiling materials (FrontSide); a probe that must see a
  // surface from either side, including back faces, uses its own DoubleSide material (as the
  // passage-clearance check does).
  const doubleSide = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  let probes: { sides: THREE.Mesh; soffits: THREE.Mesh };
  beforeAll(async () => {
    scene = await withCanvasStub(() => buildScene({ THREE, bundle, quality: "low" } as never));
    // buildScene primes the cache for its plan-filtered bundle, not the full
    // navigation bundle. Read that same snapshot instead of building it twice.
    layout = prepareLayout(planBundle(bundle), plan as unknown as Plan, { reuse: true }).layout;
    runs = layout.runs.filter((r) => r.mode === "escalator");
    scene.root.updateMatrixWorld(true);
    sides = scene.root.getObjectByName("escalator-shell-sides") as THREE.Mesh;
    soffits = scene.root.getObjectByName("escalator-shell-soffits") as THREE.Mesh;
    probes = { sides: new THREE.Mesh(sides.geometry, doubleSide), soffits: new THREE.Mesh(soffits.geometry, doubleSide) };
    const targets: THREE.Object3D[] = [probes.sides, probes.soffits];
    scene.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) targets.push(o); });
    prepareRayTrees(targets);
  }, 60_000);
  afterAll(() => {
    doubleSide.dispose();
    scene?.dispose();
  });

  it("fills the gap between stair treads and the side wall (#1180)", () => {
    const r = layout.runs.find((run) => run.mode === "stairs" && Math.abs(run.a.z - run.b.z) > 0.05)!;
    const lo = r.a.z <= r.b.z ? r.a : r.b, hi = r.a.z <= r.b.z ? r.b : r.a;
    const dx = hi.x - lo.x, dy = hi.y - lo.y, length = Math.hypot(dx, dy);
    const steps = Math.max(2, Math.round((hi.z - lo.z) / 0.165));
    const i = Math.floor(steps / 2), t = (i + 0.5) / steps;
    const offset = r.width / 2 + 0.04;
    const top = lo.z + (hi.z - lo.z) * (i + 1) / steps;
    const origin = v3({ x: lo.x + dx * t - dy / length * offset, y: lo.y + dy * t + dx / length * offset, z: top + 0.2 });
    const stairs = scene.root.children.find((child) => child.name === "walkable" && (child as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material.color.equals(new THREE.Color("#c7c2b8")))!;
    const ray = new THREE.Raycaster(origin, new THREE.Vector3(0, -1, 0), 0, 0.25);
    expect(castAll(ray, [stairs])[0]?.distance).toBeCloseTo(0.2, 3);
  });

  it("separates every stair tread side and stringer from its side-wall plane by at least 3 mm (#1243)", () => {
    const meshes: THREE.Mesh[] = [];
    scene.root.traverse((o) => { if (o instanceof THREE.Mesh) meshes.push(o); });
    const stairMesh = meshes.find((m) => (m.material as THREE.Material).name === "mat.stair" && m.name === "walkable")!;
    const streetTreads = meshes.find((m) => m.userData.streetTread)!.geometry.attributes.position!;
    const stringerMesh = meshes.find((m) => (m.material as THREE.Material).name === "mat.nosing")!;
    const stairs = layout.runs.filter((r) => r.mode === "stairs");
    const stepCount = (r: typeof stairs[number]) => Math.abs(r.a.z - r.b.z) < 0.05 ? 1 : Math.max(2, Math.round(Math.abs(r.a.z - r.b.z) / 0.165));
    const positions = stairMesh.geometry.attributes.position!;
    const hasStreetTread = (r: typeof stairs[number]) => stepCount(r) > 1 && Math.abs(Math.max(r.a.z, r.b.z)) < 0.05;
    // Each box has 24 vertices. Street-level top treads are batched separately for the landing finish.
    let cursor = positions.count - stairs.reduce((n, r) => n + (stepCount(r) - Number(hasStreetTread(r))) * 24, 0);
    let streetCursor = 0;
    for (const r of stairs) {
      const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, length = Math.hypot(dx, dy);
      const wallOffset = r.width / 2 + RUN_WALL_OFFSET;
      const steps = stepCount(r);
      for (let i = 0; i < steps * 24; i++) {
        const streetTread = hasStreetTread(r) && i >= (steps - 1) * 24;
        const treadPositions = streetTread ? streetTreads : positions;
        const vertex = streetTread ? streetCursor++ : cursor++;
        const lateral = (-(treadPositions.getX(vertex) - r.a.x) * dy + (-treadPositions.getZ(vertex) - r.a.y) * dx) / length;
        expect(wallOffset - Math.abs(lateral), `${r.edgeId} tread vertex ${i}`).toBeGreaterThanOrEqual(0.003);
      }
    }
    expect(streetCursor).toBe(streetTreads.count);
    const byId = new Map(stairs.map((r) => [r.edgeId, r]));
    const walls = layout.runWalls.filter((w) => byId.has(w.runEdgeId!));
    const stringers = stringerMesh.geometry.attributes.position!;
    // The retained wall pieces contribute the final four-vertex stringer quads.
    cursor = stringers.count - walls.length * 4;
    expect(walls.length).toBeGreaterThan(0);
    for (const w of walls) {
      const r = byId.get(w.runEdgeId!)!;
      const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, length = Math.hypot(dx, dy);
      const side = Math.sign(-(w.a.x - r.a.x) * dy + (w.a.y - r.a.y) * dx);
      for (let i = 0; i < 4; i++, cursor++) {
        const inward = side * ((stringers.getX(cursor) - w.a.x) * dy - (-stringers.getZ(cursor) - w.a.y) * dx) / length;
        expect(inward, `${r.edgeId} stringer vertex ${i}`).toBeGreaterThanOrEqual(0.003);
        expect(inward).toBeLessThanOrEqual(0.007);
      }
    }
  });

  it("shares a roof and keeps only outer sides for antiparallel runs (#1086)", () => {
    const first = { ...runs[0]!, edgeId: "first", width: 1.25, a: { x: 0, y: 0, z: -10 }, b: { x: 10, y: 0, z: -10 } };
    const second = { ...first, edgeId: "second", a: { x: 10, y: 1.5, z: -10 }, b: { x: 0, y: 1.5, z: -10 } };
    const empty = { ...layout, levels: [], pads: [], linkStrips: [], streetPads: [], runs: [first], soffits: [], shaftFinishes: [], shaftCeilingPreview: undefined };
    const noLifts = { ...bundle, edges: [] };
    const single = escalatorShellGeometry(empty, noLifts);
    const paired = escalatorShellGeometry({ ...empty, runs: [first, second] }, noLifts);
    const raised = { ...second, a: { ...second.a, z: -9.85 }, b: { ...second.b, z: -9.85 } };
    const stepped = escalatorShellGeometry({ ...empty, runs: [first, raised] }, noLifts);
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const ray = new THREE.Raycaster(), mesh = new THREE.Mesh(paired.sides!, material);
    try {
      ray.set(new THREE.Vector3(5, -7.2, -0.75), new THREE.Vector3(0, 0, 1)); ray.far = 3;
      expect(ray.intersectObject(mesh).map((hit) => hit.point.z)).toEqual([expect.closeTo(1.075)]);
      ray.set(new THREE.Vector3(5, -7.2, -0.75), new THREE.Vector3(0, 0, -1));
      expect(ray.intersectObject(mesh).map((hit) => hit.point.z)).toEqual([expect.closeTo(-2.575)]);
      const area = (rings: XY[][]) => rings.reduce((sum, ring, i) => sum + (i ? -1 : 1) * Math.abs(ring.reduce((a, p, k) => {
        const q = ring[(k + 1) % ring.length]!; return a + p.x * q.y - q.x * p.y;
      }, 0)) / 2, 0);
      expect(paired.finishes.reduce((sum, finish) => sum + area(finish.rings), 0)).toBeCloseTo(11.2 * 3.65, 3);
      expect(single.finishes.reduce((sum, finish) => sum + area(finish.rings), 0)).toBeCloseTo(11.2 * 2.15, 3);
      expect(stepped.finishes.reduce((sum, finish) => sum + area(finish.rings), 0)).toBeCloseTo(11.2 * 3.65, 3);
      expect(stepped.finishes.every((finish) => Math.abs(soffitHeight(finish, { x: 5, y: 0.75 }) - (-10 + SHELL_RISE)) < 1e-6)).toBe(true);
      expect(single.sides!.index!.count).toBeGreaterThan(0);
    } finally {
      single.sides?.dispose(); single.soffits?.dispose(); paired.sides?.dispose(); paired.soffits?.dispose(); stepped.sides?.dispose(); stepped.soffits?.dispose(); material.dispose();
    }
  });

  it("encloses the underground voids of 22 runs, including eight reaching B6, and hands off to existing finish", () => {
    expect(runs).toHaveLength(22);
    const b6 = layout.levels.find((lv) => lv.label === "B6")!.z;
    expect(runs.filter((r) => Math.min(r.a.z, r.b.z) === b6)).toHaveLength(8);
    expect(sides).toBeInstanceOf(THREE.Mesh);
    expect(soffits).toBeInstanceOf(THREE.Mesh);
    // 2026-11-03 JST: per-flight finishes replace legacy pitched hull roofs.
    // Noncoincident shell backing remains to close the step between both planes.
    // #789: the restored c7fa5f74 run and corrected 4bee1c5e rise change the shell.
    // J7 pitched shaft ceilings default-on (2026-11-13 JST)
    expect([sides, soffits].map((m) => m.geometry.index!.count / 3)).toEqual([4120, 132]);
    const sharedPairs = [["904c66c3", "88ef3d09"], ["abdb4369", "7628a98a"], ["6113a228", "abdb4369"],
      ["2692fe08", "e1fa6530"], ["fd3365c8", "2692fe08"], ["06a78a8f", "4fc06b0d"], ["d1463e42", "06a78a8f"],
      ["2768d162", "ac906cd9"], ["fc787100", "2768d162"], ["fe73ae6f", "4b7d9463"], ["296f6709", "42a9f882"]];
    const misses: string[] = [];
    const roofs: (SlabPoly & { origin?: XY; slope?: XY })[] = [...layout.levels.flatMap((lv) => lv.ceilings),
      ...layout.soffits.filter((s) => !/^shaft-(roof|invert|collar):/.test(s.spaceId)), ...layout.shaftFinishes];
    // Mirrors the shell's handoff rule (#316): a finish covers only from above the head band,
    // at or below the shell top — or levelling off at the street slab underside.
    const covered = (p: XYZ, top: number) => roofs.some((s) => pointInRings(p, s.rings) &&
      soffitHeight(s, p) >= p.z + HEAD_BAND &&
      (soffitHeight(s, p) <= top + 1e-6 || (!s.slope && Math.abs(s.z - STREET_UNDERSIDE) < 1e-6)));
    // The same walking head bands that cut the shell: `voids` in escalatorShellGeometry.
    const runVoid = (r: (typeof runs)[number]): SlabPoly & { origin: XY; slope: XY } => {
      const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, l2 = dx * dx + dy * dy, length = Math.sqrt(l2);
      const u = { x: dx / length, y: dy / length }, half = r.width / 2 + 0.04;
      const at = (p: { x: number; y: number }, along: number, side: number) => ({ x: p.x + u.x * along - u.y * side, y: p.y + u.y * along + u.x * side });
      return { spaceId: `run:${r.edgeId}`, fare: null, category: "run",
        rings: [[at(r.a, -0.08, -half), at(r.b, 0.08, -half), at(r.b, 0.08, half), at(r.a, -0.08, half)]],
        z: r.a.z, origin: r.a, slope: { x: dx * (r.b.z - r.a.z) / l2, y: dy * (r.b.z - r.a.z) / l2 } };
    };
    const walkSurfaces = [...layout.levels.flatMap((lv) => lv.slabs), ...layout.pads, ...layout.linkStrips, ...layout.streetPads,
      ...layout.runs.map(runVoid)];
    const inHeadBand = (p: XYZ) => walkSurfaces.some((s) => pointInRings(p, s.rings) &&
      soffitHeight(s, p) - 0.2 <= p.z && p.z <= soffitHeight(s, p) + HEAD_BAND);
    const ray = new THREE.Raycaster();
    for (const r of runs) {
      const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, length = Math.hypot(dx, dy);
      for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const p = { x: r.a.x + dx * t, y: r.a.y + dy * t, z: r.a.z + (r.b.z - r.a.z) * t };
        ray.set(v3({ ...p, z: p.z + HEAD_BAND + 0.05 }), new THREE.Vector3(0, 1, 0));
        ray.far = 4;
        if (p.z + SHELL_RISE < STREET_UNDERSIDE - 0.001 && !covered(p, p.z + SHELL_RISE) && !castAll(ray, [probes.soffits]).length) {
          misses.push(`${r.edgeId}@${t}:roof`);
        }
        // Where a neighbouring walkway opens the body band, the upper side finish remains.
        for (const side of [-1, 1]) {
          ray.set(v3({ ...p, z: p.z + 2.8 }), new THREE.Vector3(-dy / length * side, 0, -dx / length * side));
          ray.far = r.width / 2 + 0.5;
          if (!castAll(ray, [probes.sides]).length) {
            // Crossing passages remain open, and existing ceilings take precedence over
            // the shell. Otherwise the side finish must be drawn at every sample — not
            // only mid-run as before #316. A street-bound flight hands off above the slab.
            const streetHandoff = Math.max(r.a.z, r.b.z) >= -0.5 && p.z + 2.8 >= STREET_UNDERSIDE;
            const atSide = { ...p, x: p.x - dy / length * side * (r.width / 2 + 0.45), y: p.y + dx / length * side * (r.width / 2 + 0.45) };
            const sharedSide = sharedPairs.some(([a, b]) => {
              const otherId = r.edgeId.includes(a!) ? b : r.edgeId.includes(b!) ? a : undefined;
              const other = otherId && runs.find((candidate) => candidate.edgeId.includes(otherId));
              return other && side * (-dy * (other.a.x + other.b.x - r.a.x - r.b.x) + dx * (other.a.y + other.b.y - r.a.y - r.b.y)) > 0;
            });
            if (!sharedSide && !streetHandoff && !covered(atSide, p.z + SHELL_RISE) && !inHeadBand({ ...atSide, z: p.z + 2.8 })) {
              misses.push(`${r.edgeId}@${t}:side${side}`);
            }
          }
        }
      }
    }
    expect(misses).toEqual([]);
  });

  it("keeps every shell vertex strictly below the street slab underside", () => {
    for (const mesh of [sides, soffits]) {
      const positions = mesh.geometry.attributes.position!;
      for (let i = 0; i < positions.count; i++) expect(positions.getY(i), `${mesh.name}:${i}`).toBeLessThan(STREET_UNDERSIDE);
    }
  });

  it("caps the first drawn roof at every near-street roofed-link sample", () => {
    const visible: THREE.Object3D[] = [];
    scene.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.visible && !m.name.startsWith("linear-light:") && !Array.isArray(m.material) && m.material.visible !== false) visible.push(m);
    });
    const nodes = new Map(bundle.nodes.map((n) => [n.id, n]));
    const ray = new THREE.Raycaster(), failures: string[] = [];
    let samples = 0;
    for (const e of bundle.edges) {
      if (e.attributes?.roof !== 2 || e.mode === "elevator") continue;
      const a = nodes.get(e.from)!, b = nodes.get(e.to)!;
      for (let k = 1; k < 10; k++) {
        const t = k / 10, z = (a.renderZ ?? 0) + ((b.renderZ ?? 0) - (a.renderZ ?? 0)) * t;
        if (z < -4.5 || z > 0.1) continue;
        samples++;
        ray.set(v3({ x: a.position.x + (b.position.x - a.position.x) * t, y: a.position.y + (b.position.y - a.position.y) * t, z: z + 1.62 }), new THREE.Vector3(0, 1, 0));
        ray.far = 60;
        const roof = castAll(ray, visible)[0];
        const cap = castAll(ray, [...scene.cameraBlockers!, ...scene.walkable])[0];
        if (!roof || !cap || cap.distance > roof.distance + 0.15) failures.push(`${e.id}@${t}:${roof?.object.name}`);
      }
    }
    expect(samples).toBeGreaterThan(50);
    // Exit 4: this flat link joins two stair flights and the street slab is intentionally open above its landing.
    expect(failures).toEqual(["e:82c9a2c2cd704a348fbeb423d07cb125@0.5:undefined"]);
  });

  it("uses existing roof footprints, holes and affine heights for both shell batches", () => {
    const r = runs.find((r) => Math.max(r.a.z, r.b.z) < -6)!;
    const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, length = Math.hypot(dx, dy);
    const at = (t: number, side = 0): XYZ => ({ x: r.a.x + dx * t - dy / length * side, y: r.a.y + dy * t + dx / length * side, z: r.a.z + (r.b.z - r.a.z) * t });
    const strip = (from: number, to: number, half: number) => [at(from, -half), at(to, -half), at(to, half), at(from, half)];
    const half = r.width / 2 + 0.45;
    const lower = { ...layout.soffits[0]!, spaceId: "test-rendered-roof", rings: [strip(0.2, 0.6, half + 1), strip(0.35, 0.45, half + 0.5)],
      z: r.a.z + 2.9, origin: r.a, slope: { x: dx * (r.b.z - r.a.z) / length ** 2, y: dy * (r.b.z - r.a.z) / length ** 2 } };
    // This roof crosses the shell height at t=.8; only its lower half wins.
    const crossing = { ...lower, rings: [strip(0.7, 0.9, half + 1)], z: r.a.z + SHELL_RISE - 0.8,
      slope: { x: lower.slope.x + dx / length ** 2, y: lower.slope.y + dy / length ** 2 } };
    const shell = escalatorShellGeometry({ ...layout, levels: [], pads: [], linkStrips: [], streetPads: [], runs: [r], soffits: [lower, crossing], shaftFinishes: [] }, { ...bundle, edges: [] });
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const meshes = { sides: new THREE.Mesh(shell.sides!, material), soffits: new THREE.Mesh(shell.soffits!, material) };
    const finishMeshes = [lower, crossing].map((s) => new THREE.Mesh(soffitGeometry(s), material));
    const ray = new THREE.Raycaster();
    try {
      for (const [t, drawn] of [[0.1, true], [0.3, false], [0.4, true], [0.5, false], [0.75, false], [0.85, true]] as const) {
        const p = at(t);
        ray.set(v3({ ...p, z: p.z + 2.5 }), new THREE.Vector3(0, 1, 0));
        ray.far = 2;
        // A lower roof is first in the draw, while shell backing closes its edge.
        const first = ray.intersectObjects([...finishMeshes, meshes.soffits], false)[0];
        expect(first, `roof@${t}`).toBeDefined();
        expect(first!.object === meshes.soffits, `first roof@${t}`).toBe(drawn);
        for (const side of [-1, 1]) {
          ray.set(v3({ ...p, z: p.z + 2.8 }), new THREE.Vector3(-dy / length * side, 0, -dx / length * side));
          ray.far = half + 0.1;
          // Keep the enclosing side below an adjoining roof; trim only above
          // that roof, where the old legacy-hull test removed the whole wall.
          expect(ray.intersectObject(meshes.sides, false).length > 0, `backing side${side}@${t}`).toBe(true);
          ray.set(v3({ ...p, z: p.z + SHELL_RISE - 0.025 }), new THREE.Vector3(-dy / length * side, 0, -dx / length * side));
          expect(ray.intersectObject(meshes.sides, false).length > 0, `side${side}@${t}`).toBe(drawn);
        }
      }
    } finally {
      shell.sides?.dispose();
      shell.soffits?.dispose();
      for (const mesh of finishMeshes) mesh.geometry.dispose();
      material.dispose();
    }
  });

  it("ignores surfaces below the run when handing off shell coverage (#316)", () => {
    const r = runs.find((r) => Math.max(r.a.z, r.b.z) < -6)!;
    const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, length = Math.hypot(dx, dy);
    const at = (t: number, side = 0): XYZ => ({ x: r.a.x + dx * t - dy / length * side, y: r.a.y + dy * t + dx / length * side, z: r.a.z + (r.b.z - r.a.z) * t });
    const strip = (from: number, to: number, half: number) => [at(from, -half), at(to, -half), at(to, half), at(from, half)];
    const half = r.width / 2 + 0.45;
    const slope = { x: dx * (r.b.z - r.a.z) / length ** 2, y: dy * (r.b.z - r.a.z) / length ** 2 };
    // A soffit under the steps (run-underside, shaft-invert) is not something a walker can
    // see above the head band, so it must not count as coverage (#316); before this rule
    // it suppressed the whole shell.
    const below = [
      { ...layout.soffits[0]!, spaceId: "run-underside:test", rings: [strip(0, 1, half + 1)], z: r.a.z - 0.4, origin: r.a, slope },
      { ...layout.soffits[0]!, spaceId: "shaft-invert:test", rings: [strip(0, 1, half + 1)], z: r.a.z - 4.2, origin: r.a, slope: { x: 0, y: 0 } },
    ];
    const empty = { ...layout, levels: [], pads: [], linkStrips: [], streetPads: [], runs: [r], shaftFinishes: [] };
    const plain = escalatorShellGeometry({ ...empty, soffits: [] }, { ...bundle, edges: [] });
    const shell = escalatorShellGeometry({ ...empty, soffits: below }, { ...bundle, edges: [] });
    expect(shell.sides!.index!.count).toBe(plain.sides!.index!.count);
    expect(shell.soffits!.index!.count).toBe(plain.soffits!.index!.count);
    expect(shell.soffits!.index!.count).toBeGreaterThan(0);
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    const meshes = { sides: new THREE.Mesh(shell.sides!, material), soffits: new THREE.Mesh(shell.soffits!, material) };
    const ray = new THREE.Raycaster();
    try {
      for (const t of [0.1, 0.5, 0.9]) {
        const p = at(t);
        ray.set(v3({ ...p, z: p.z + 2.5 }), new THREE.Vector3(0, 1, 0));
        ray.far = 2;
        expect(ray.intersectObject(meshes.soffits, false).length, `roof@${t}`).toBeGreaterThan(0);
        for (const side of [-1, 1]) {
          ray.set(v3({ ...p, z: p.z + 2.8 }), new THREE.Vector3(-dy / length * side, 0, -dx / length * side));
          ray.far = half + 0.1;
          expect(ray.intersectObject(meshes.sides, false).length, `side${side}@${t}`).toBeGreaterThan(0);
        }
      }
    } finally {
      shell.sides?.dispose();
      shell.soffits?.dispose();
      plain.sides?.dispose();
      plain.soffits?.dispose();
      material.dispose();
    }
  });

  it("keeps walking colliders and walls byte-identical, with rendered roof caps camera-only", () => {
    expect(scene.walkable).toHaveLength(442);
    expect(scene.colliders).toHaveLength(2);
    expect(scene.cameraBlockers).toHaveLength(13);
    // #645 step 2c: lift-door clearances split two restricted boundaries (+2 walls), then the
    // shaft-geometry cut removes 24 join:/return: pieces that lay inside a stop square.
    expect(scene.walls).toHaveLength(14886);
    for (const name of ["walkable", "colliders", "cameraBlockers"] as const) {
      const meshes = scene[name] ?? [];
      expect(meshes.map(geometryBytesHash), name).toEqual(baseline.scene.low[name]);
      for (const shell of [sides, soffits]) {
        expect(meshes).not.toContain(shell);
        expect(shell.userData.gteki_role).toBeUndefined();
      }
    }
    expect(exactHash(scene.walls)).toBe(baseline.scene.low.walls);
  });

  it("leaves every graph passage clear through the walking body/head band", () => {
    const nodes = new Map(bundle.nodes.map((n) => [n.id, n]));
    const ray = new THREE.Raycaster();
    const hits: string[] = [];
    for (const e of bundle.edges) {
      const za = layout.nodeZ.get(e.from)!, zb = layout.nodeZ.get(e.to)!;
      const points = e.geometry?.length ? e.geometry : [nodes.get(e.from)!.position, nodes.get(e.to)!.position];
      const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
      const total = lengths.reduce((a, b) => a + b, 0);
      let acc = 0;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!, b = points[i]!, length = lengths[i - 1]!;
        const z0 = za + (zb - za) * (total ? acc / total : 0);
        acc += length;
        const z1 = za + (zb - za) * (total ? acc / total : 1);
        const steps = Math.max(1, Math.ceil(Math.hypot(length, z1 - z0) / 0.25));
        for (let k = 0; k < steps; k++) for (const offset of [-0.3, 0, 0.3]) for (const h of [0.3, 1.2, 2.1]) {
          const at = (t: number) => v3({ x: a.x + (b.x - a.x) * t - (length ? (b.y - a.y) / length * offset : offset), y: a.y + (b.y - a.y) * t + (length ? (b.x - a.x) / length * offset : 0), z: z0 + (z1 - z0) * t + h });
          const start = at(k / steps), end = at((k + 1) / steps), dir = end.clone().sub(start);
          if (dir.length() < 1e-8) continue;
          ray.set(start, dir.clone().normalize());
          ray.far = dir.length();
          if (castAll(ray, [probes.sides, probes.soffits]).length) hits.push(`${e.id}:${k}:${offset}:${h}`);
        }
      }
    }
    expect(hits.slice(0, 30)).toEqual([]);
  }, 120_000);
});
