import { prepareRayTrees } from "../../../apps/web/src/explorer/meshBvh.ts";
import { castAll, explorerTargets } from "../../../apps/web/src/explorer/raycast.ts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { seeThroughMeshes, type StationScene } from "@gteki/scene-api";
import { CAT_NPC_FADE } from "../../../apps/web/src/explorer/followCamera.ts";
import { loadShinjukuBundle } from "../data/bundle.ts";
import { assembleScene, buildScene } from "../gteki/scene.ts";

const { bundle } = loadShinjukuBundle();

describe("shared-explorer scene hook: camera caps", () => {
  let scene: StationScene;
  let layoutZ: Map<string, number>;
  beforeAll(async () => {
    // Geometry only: stub canvas drawing as the enclosure test does.
    const context = new Proxy({}, { get: (_t, key) => (key === "createLinearGradient" || key === "createRadialGradient") ? () => ({ addColorStop() {} }) : () => undefined });
    vi.stubGlobal("document", { createElement: () => ({ width: 1, height: 1, getContext: () => context }) });
    scene = (await buildScene({ THREE, bundle, quality: "low" } as never)) as StationScene;
    layoutZ = new Map(bundle.nodes.map((n) => [n.id, n.renderZ ?? 0]));
    scene.root.updateMatrixWorld(true);
    const meshes: THREE.Object3D[] = [];
    meshes.push(...scene.walkable, ...(scene.colliders ?? []), ...(scene.cameraBlockers ?? []));
    prepareRayTrees(meshes);
  }, 60_000);
  afterAll(() => {
    scene?.dispose();
    vi.unstubAllGlobals();
  });

  it("exports the ceiling caps as camera blockers and as colliders (so the street probe sees roofs)", () => {
    const caps = (scene.cameraBlockers ?? []).filter((o) => scene.colliders?.includes(o));
    expect(caps.length).toBe(1);
    expect((caps[0] as THREE.Mesh).material).toMatchObject({ visible: false, side: THREE.DoubleSide });
  });

  it("tags hanging signs and fence sign panels as see-through signage, never blockers or colliders", () => {
    const signs = seeThroughMeshes(scene.root);
    const names = signs.map((o) => o.name);
    expect(names).toContain("sign-cases");
    expect(names.some((n) => n.startsWith("sign-faces:"))).toBe(true);
    expect(names).toContain("Restricted area");
    for (const o of signs) {
      expect(scene.cameraBlockers).not.toContain(o);
      expect(scene.colliders).not.toContain(o);
      expect(scene.walkable).not.toContain(o);
    }
  });

  it("drops a real B1 commuter inside the cat camera's near-fade band (#1792)", () => {
    const station = assembleScene({
      THREE: { ...THREE, PMREMGenerator: class {
        fromScene() { return new THREE.WebGLRenderTarget(1, 1); }
        dispose() {}
      } } as unknown as typeof THREE,
      renderer: {} as THREE.WebGLRenderer,
      bundle,
      quality: "low",
      enuToRenderer: ({ x, y, z }) => [x, z, -y],
    } as Parameters<typeof assembleScene>[0]);
    try {
      const people = station.root.getObjectByName("crowd_low") as THREE.InstancedMesh;
      const pose = new THREE.Matrix4();
      const index = Array.from({ length: people.count }, (_, i) => i).find(i => {
        people.getMatrixAt(i, pose);
        return Math.abs(pose.elements[13]! + 7.8) < 0.1;
      })!;
      people.getMatrixAt(index, pose);
      expect(pose.determinant()).not.toBe(0);
      const camera = new THREE.PerspectiveCamera();
      camera.position.setFromMatrixPosition(pose).add(new THREE.Vector3(2, 1.1, 0));
      station.setCameraNearFade!(CAT_NPC_FADE.startM, CAT_NPC_FADE.endM);
      station.update!(0, 0, camera);
      people.getMatrixAt(index, pose);
      expect(pose.determinant()).toBe(0);
    } finally {
      station.dispose();
    }
  });

  it("makes the drawn street paving and kerbs camera-only blockers", () => {
    const names = (scene.cameraBlockers ?? []).filter((o) => !scene.colliders?.includes(o) && !o.userData.gtekiCameraTargetOnly).map((o) => o.name).sort();
    expect(names).toEqual(["surface-ground", "surface-stone"]);
  });

  it("uses visible stair treads, nosing and landing floors as ordinary camera targets only", () => {
    const targets = explorerTargets(scene.walkable, scene.colliders ?? [], scene.cameraBlockers);
    const surfaces = targets.camera.filter((o) => o.userData.gtekiCameraTargetOnly) as THREE.Mesh[];
    const materials = surfaces.map((m) => (m.material as THREE.Material).name);
    expect(materials).toContain("mat.stair");
    expect(materials).toContain("mat.nosing");
    expect(materials.some((name) => name.startsWith("mat.floor"))).toBe(true);
    expect(materials).not.toContain("mat.steel");
    for (const m of surfaces) {
      expect(targets.blockers.has(m)).toBe(false);
      expect(targets.ground).not.toContain(m);
      expect(targets.collider).not.toContain(m);
      expect(targets.sky).not.toContain(m);
      expect(m.visible).toBe(true);
    }
  });

  it("caps the follow camera above underground nodes (except lift shafts and exit stairs open to the sky)", () => {
    const ray = new THREE.Raycaster();
    // The explorer's follow camera raycasts colliders + walkable (+ cameraBlockers once supported).
    const blockers = [...scene.cameraBlockers!, ...scene.walkable];
    const visible: THREE.Object3D[] = [];
    scene.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.visible && !m.name.startsWith("linear-light:") && !Array.isArray(m.material) && m.material.visible !== false) visible.push(m); });
    const open: string[] = [];
    for (const n of bundle.nodes) {
      const z = layoutZ.get(n.id)!;
      if (z >= -0.5 || n.kind === "elevator") continue; // a lift shaft is open vertically by design
      const eye = new THREE.Vector3(n.position.x, z + 1.62, -n.position.y);
      ray.set(eye, new THREE.Vector3(0, 1, 0));
      ray.far = 6;
      if (castAll(ray, blockers).length) continue;
      // Exit stairwells open to the street: allowed only near street level, with nothing drawn overhead
      // below street level (a canopy above street level is fine).
      ray.far = 60;
      const first = castAll(ray, visible)[0];
      if (z >= -4.5 && (!first || first.point.y >= -0.05)) continue;
      open.push(`${n.id} ${n.floorId} z${z} first:${first?.object.name}@${first?.point.y.toFixed(2)} parent:${first?.object.parent?.name}`);
    }
    expect(open).toEqual([]);
  }, 60_000);

  /** Up-rays from eye height over every roofed (E27 roof = 2) link sample near street level. */
  function roofedLinkSamples(visible: THREE.Object3D[], blockers: THREE.Object3D[]) {
    const ray = new THREE.Raycaster();
    const nodes = new Map(bundle.nodes.map((n) => [n.id, n]));
    const unroofed: string[] = [], uncapped: string[] = [];
    let samples = 0;
    for (const e of bundle.edges) {
      if (e.attributes?.roof !== 2 || e.mode === "elevator") continue;
      const a = nodes.get(e.from)!, b = nodes.get(e.to)!, za = layoutZ.get(e.from)!, zb = layoutZ.get(e.to)!;
      for (let k = 1; k < 10; k++) {
        const t = k / 10, z = za + (zb - za) * t;
        if (z < -4.5 || z > 0.1) continue;
        samples++;
        const eye = new THREE.Vector3(a.position.x + (b.position.x - a.position.x) * t, z + 1.62, -(a.position.y + (b.position.y - a.position.y) * t));
        ray.set(eye, new THREE.Vector3(0, 1, 0));
        ray.far = 60;
        const roof = castAll(ray, visible)[0], cap = castAll(ray, blockers)[0];
        // A cap alone is not a roof: something must be drawn there, and the camera must meet a cap no later.
        if (!roof) unroofed.push(`${e.id}@${t} z${z.toFixed(2)}${cap ? ` cap:${cap.object.name}@${cap.point.y.toFixed(2)}` : ""}`);
        // Fixtures (lights, signs) hang up to ~0.1 m under the slab that the cap follows.
        else if (!cap || cap.distance > roof.distance + 0.15) uncapped.push(`${e.id}@${t} roof:${roof.object.name}@${roof.point.y.toFixed(2)}`);
      }
    }
    return { samples, unroofed, uncapped };
  }
  const drawn = () => {
    const visible: THREE.Object3D[] = [];
    scene.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.visible && !m.name.startsWith("linear-light:") && !Array.isArray(m.material) && m.material.visible !== false) visible.push(m); });
    return visible;
  };

  it("caps the camera under the drawn roof of every roofed exit link (E27 roof = 2) near street level", () => {
    // MLIT pedestrian network spec, 屋根の有無: 1 = none, 2 = roofed. Above such a link the street probe and
    // follow camera must meet the roof that is drawn there, not read the space under it as open sky.
    const { samples, unroofed, uncapped } = roofedLinkSamples(drawn(), [...scene.cameraBlockers!, ...scene.walkable]);
    expect(samples).toBeGreaterThan(50);
    // Exit 4 landing joins two stair flights; its street slab is intentionally open to the sky.
    expect(unroofed).toEqual(["e:82c9a2c2cd704a348fbeb423d07cb125@0.5 z-1.68 cap:ceiling collider (invisible)@3.40"]);
    expect(uncapped).toEqual([]);
  }, 60_000);

  it("negative controls: a cap without its drawn glazing, or glazing without its cap, fails the roofed-link check", () => {
    const visible = drawn(), blockers = [...scene.cameraBlockers!, ...scene.walkable];
    // Drop the drawn street glazing (canopies + roofed-run glazing) but keep every cap.
    expect(roofedLinkSamples(visible.filter((o) => o.name !== "surface-glass"), blockers).unroofed.length)
      .toBeGreaterThan(roofedLinkSamples(visible, blockers).unroofed.length);
    // Keep the glazing but drop the merged ceiling/canopy cap.
    expect(roofedLinkSamples(visible, blockers.filter((o) => o.name !== "ceiling collider (invisible)")).uncapped.length).toBeGreaterThan(0);
  }, 60_000);

  it("never blocks the walker's horizontal rays along any graph edge", () => {
    const ray = new THREE.Raycaster();
    const caps = scene.cameraBlockers!.filter((o) => !o.userData.gtekiCameraTargetOnly);
    const nodes = new Map(bundle.nodes.map((n) => [n.id, n]));
    const hits: string[] = [];
    for (const e of bundle.edges) {
      const a = nodes.get(e.from)!, b = nodes.get(e.to)!;
      const za = layoutZ.get(a.id)!, zb = layoutZ.get(b.id)!;
      const len = Math.hypot(b.position.x - a.position.x, b.position.y - a.position.y);
      if (len < 0.3) continue;
      const dir = new THREE.Vector3(b.position.x - a.position.x, 0, -(b.position.y - a.position.y)).normalize();
      const n = Math.ceil(len / 0.5);
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const p = new THREE.Vector3(a.position.x + (b.position.x - a.position.x) * t, za + (zb - za) * t, -(a.position.y + (b.position.y - a.position.y) * t));
        for (const h of [0.5, 1.2]) {
          ray.set(p.clone().add(new THREE.Vector3(0, h, 0)), dir);
          ray.far = 0.6;
          if (castAll(ray, caps).length) hits.push(`${e.id}@${t.toFixed(2)}+${h}`);
        }
      }
    }
    expect(hits).toEqual([]);
  }, 60_000);
});
