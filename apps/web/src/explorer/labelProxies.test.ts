// @vitest-environment jsdom
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createRouter } from "@gteki/navigation";
import type { SceneContext } from "@gteki/scene-api";
import { createSyntheticBundle } from "../../../../packages/navigation/src/fixtures.ts";
import { Explorer } from "./explorer.ts";
import { CameraCut } from "./cameraCut.ts";
import { OcclusionSweep } from "./labelVisibility.ts";
import { clearClippedPortals, explorerTargets, setClippedPortals } from "./raycast.ts";

describe("label occlusion proxies", () => {
  it("hides a pill behind a late-mounted depato wall and reads the destination through its opening", async () => {
    const bundle = createSyntheticBundle();
    const [side, destination] = bundle.pois;
    Object.assign(side!, { connectorNodeIds: [], displayPosition: { x: 3, y: 0, z: 0 } });
    bundle.nodes.push({ ...bundle.nodes[0]!, id: "depato-test-door" });
    Object.assign(destination!, { connectorNodeIds: ["depato-test-door"], displayPosition: { x: 0, y: 0, z: 1.3 } });
    bundle.pois = [side!, destination!];

    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.05, 100);
    camera.position.set(0, 1.2, 8);
    const scene = new THREE.Scene();
    const world = new THREE.Group();
    const poiGroup = new THREE.Group();
    scene.add(world, poiGroup);
    let mount!: NonNullable<SceneContext["mountChunk"]>;
    const explorer = Object.assign(Object.create(Explorer.prototype), {
      scene, world, poiGroup, camera, overlays: new THREE.Group(),
      previewNext: true, quality: "high", mode: "walk", pos: new THREE.Vector3(0, 0, 6),
      loadGeneration: 0, renderer: {}, walkable: [], colliders: [], cameraBlockers: [],
      sceneGroundTargets: [], sceneColliderTargets: new Set(), signMeshes: new Set(), identityBoards: [],
      releaseStationCaches() {}, clearStation() {}, stationCaches: { remember() {} },
      async buildStationScene(_station: unknown, ctx: SceneContext) { mount = ctx.mountChunk!; return null; },
      interactionController: { setSpecs() {} }, catLight: { rim: { value: new THREE.Color() }, fur: {} },
      street: { restore() {} }, overviewLook: { set() {} }, setupComposer() {}, frameAll() {},
      cameraCut: new CameraCut(), occluders: [], poiLabels: [], events: {},
      labelAt: new THREE.Vector3(), labelCamPos: new THREE.Vector3(), labelCamQuat: new THREE.Quaternion(),
      labelSweep: new OcclusionSweep(), viewSize: { w: 800, h: 500 },
    }) as Explorer;
    await explorer.loadStation({
      key: "shinjuku", bundle, assetUrls: new Map(), issues: [], scene: null, sceneImportError: null,
    }, createRouter(bundle));
    explorer.showPois(bundle, p => p.id, [destination!.id], destination!.id);
    const layout = explorer as unknown as { updateLabels(dt: number): void };
    const visibility = () => {
      for (let frame = 0; frame < 4; frame++) layout.updateLabels(1 / 60);
      return poiGroup.children.map(pill => pill.visible);
    };
    expect(visibility()).toEqual([true, true]);

    const wall = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 0.2), new THREE.MeshBasicMaterial());
    wall.position.set(2.1, 2, 2);
    const header = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1, 0.2), wall.material);
    header.position.set(0, 3.3, 2);
    wall.visible = header.visible = false;
    const chunk = { walkable: [], colliders: [wall, header], labelOccluders: [wall, header] };
    mount(chunk);
    expect(visibility()).toEqual([false, true]);

    const panel = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.8, 0.2), wall.material);
    panel.position.set(0, 1.4, 2);
    panel.visible = false;
    mount({ walkable: [], colliders: [panel], labelOccluders: [panel] });
    expect(visibility()).toEqual([false, false]);
  });

  it("are walls and floors only: a hidden camera-only blocker never hides a POI label", () => {
    const plane = (y: number) => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial());
      mesh.position.y = y;
      return mesh;
    };
    const floor = plane(0);
    const wall = plane(1);
    const blocker = plane(2.6);
    blocker.visible = false;
    const root = new THREE.Group().add(floor, wall, blocker);
    const t = explorerTargets([floor], [wall], [blocker]);
    // buildOccluders reads only these fields; call it on a stand-in rather than a WebGL-backed Explorer.
    const state = { occluders: [] as { mesh: THREE.Object3D }[], proxies: new Set<THREE.Object3D>(), cameraTargets: t.camera, skyTargets: t.sky, labelSweepDoneAt: 0 };
    (Explorer.prototype as unknown as { buildOccluders(this: typeof state, root: THREE.Object3D): void }).buildOccluders.call(state, root);
    expect([...state.proxies]).toEqual(expect.arrayContaining([floor, wall]));
    expect(state.proxies.has(blocker)).toBe(false);
    // Still a candidate, but only while drawn (it is hidden), as for any visual mesh.
    expect(state.occluders.map((o) => o.mesh)).toContain(blocker);
  });
});

describe("label blocker classification", () => {
  /** A quad facing +z, `z` m along the view axis, `size` wide. */
  const quad = (z: number, size = 4) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.position.z = z;
    return mesh;
  };
  type Stand = { occluders: { mesh: THREE.Object3D }[]; proxies: Set<THREE.Object3D>; skyTargets: THREE.Object3D[]; signMeshes: Set<THREE.Object3D>; labelSweepDoneAt: number; scene: THREE.Scene; camera: THREE.PerspectiveCamera; cameraCut: CameraCut };
  const proto = Explorer.prototype as unknown as {
    buildOccluders(this: Stand, root: THREE.Object3D): void;
    refreshOccluders(this: Stand): void;
    labelOccluded(this: Stand, label: unknown): string;
  };
  /** Camera at z = 10 looking down -z; the label at z = 0. */
  const classify = (blockers: THREE.Mesh[], signs: THREE.Mesh[], previous = "none") => {
    const scene = new THREE.Scene();
    const root = new THREE.Group().add(...blockers);
    scene.add(root);
    const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 2000);
    camera.position.set(0, 0, 10);
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    const state: Stand = { occluders: [], proxies: new Set(), skyTargets: [], signMeshes: new Set(signs), labelSweepDoneAt: 0, scene, camera, cameraCut: new CameraCut() };
    proto.buildOccluders.call(state, root);
    proto.refreshOccluders.call(state);
    const obj = new THREE.Object3D();
    scene.add(obj);
    obj.updateMatrixWorld(true);
    return proto.labelOccluded.call(state, { obj, occluded: previous });
  };

  it("reports none, geometry or sign by what the view ray meets", () => {
    const wall = quad(5);
    const sign = quad(4);
    expect(classify([], [])).toBe("none");
    expect(classify([wall], [])).toBe("geometry");
    expect(classify([sign], [sign])).toBe("sign");
  });

  it("keeps a clipped FrontSide collision proxy two-sided outside its opening", () => {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial({ side: THREE.FrontSide }));
    wall.position.z = 5; wall.rotation.y = Math.PI;
    const scene = new THREE.Scene(), root = new THREE.Group().add(wall); scene.add(root);
    const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 100); camera.position.z = 10;
    scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
    const state: Stand = { occluders: [], proxies: new Set(), skyTargets: [wall], signMeshes: new Set(), labelSweepDoneAt: 0, scene, camera, cameraCut: new CameraCut() };
    setClippedPortals(wall, [{ center: new THREE.Vector3(3, -1, 5), along: new THREE.Vector3(0, 0, 1), across: new THREE.Vector3(1, 0, 0), width: 1, depth: 0.6, height: 2 }]);
    try {
      proto.buildOccluders.call(state, root); proto.refreshOccluders.call(state);
      const obj = new THREE.Object3D(); scene.add(obj); obj.updateMatrixWorld(true);
      expect(proto.labelOccluded.call(state, { obj, occluded: "none" })).toBe("geometry");
    } finally { clearClippedPortals(wall); }
  });

  it("reports geometry when a wall stands anywhere along a ray a sign also blocks", () => {
    const sign = quad(8);
    expect(classify([sign, quad(2)], [sign])).toBe("geometry");
    expect(classify([quad(2), sign], [sign])).toBe("geometry");
  });

  it.each([
    [0.1, "sign"],
    [-0.3, "sign"],
    [-1, "none"],
  ])("classifies a sign at z = %s as %s", (z, expected) => {
    const sign = quad(z);
    expect(classify([sign], [sign])).toBe(expected);
  });

  it.each([-0.3, 0.1])("ignores a wall at z = %s within or behind the anchor margin", (z) => {
    expect(classify([quad(z)], [])).toBe("none");
  });

  it("ignores a sign the ray misses", () => {
    const sign = quad(4, 0.2);
    sign.position.x = 3;
    expect(classify([sign], [sign])).toBe("none");
  });
});

