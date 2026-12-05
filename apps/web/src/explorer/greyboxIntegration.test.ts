import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { createRouter, routePolyline } from "@gteki/navigation";
import { createSyntheticBundle, syntheticEdge } from "../../../../packages/navigation/src/fixtures.ts";
import { Explorer } from "./explorer.ts";
import { greyboxSceneProbes, insideGreyboxOpening, nearGreybox, routeUsesGreybox } from "./greyboxScene.ts";
import { strings } from "../i18n.ts";
import { darkSampleDistances } from "./routeGroundQa.ts";
import { OverviewLook } from "./overviewLook.ts";
import { InteractionController } from "./interaction.ts";
import { prepareRayTrees } from "./meshBvh.ts";
import { castCamera } from "./raycast.ts";
import { floorProbe } from "./routeGaps.ts";
import type { SceneContext } from "@gteki/scene-api";
import { enuToRenderer } from "@gteki/geo";
import { loadShinjukuBundle } from "../../../../stations/shinjuku/data/bundle.ts";
import rollout from "../../../../stations/shinjuku/data/depato-rollout.json";
import { attachDepatoPreview, depatoPreviewBundle } from "../../../../stations/shinjuku/scene/depato.ts";

const bundle = () => createSyntheticBundle([syntheticEdge("hall", "start", "a")]);

function fixture() {
  const floor = new THREE.Mesh(new THREE.BoxGeometry(4, 0.2, 6), new THREE.MeshBasicMaterial());
  floor.position.set(0, -0.1, 0);
  const wall = new THREE.Mesh(new THREE.BoxGeometry(0.1, 3, 6), new THREE.MeshBasicMaterial());
  wall.position.set(2.1, 1.5, 0);
  const secondWall = wall.clone(); secondWall.position.x += 0.02;
  const root = new THREE.Group(); root.add(floor, wall, secondWall); root.updateMatrixWorld(true);
  const scene = { root, walkable: [floor], colliders: [wall, secondWall], walls: [{ a: { x: 2.05, y: -3 }, b: { x: 2.05, y: 3 }, zMin: 0, zMax: 3 }], dispose: vi.fn() };
  const keys = new Set<string>();
  const state = Object.assign(Object.create(Explorer.prototype), {
    interactionController: new InteractionController([]),
    catLight: { rim: { value: new THREE.Color(0) }, fur: { value: 1 } },
    loadGeneration: 0, disposed: false, mode: "walk", quality: "high", stationCaches: { remember: vi.fn() },
    releaseStationCaches: vi.fn(), clearStation: vi.fn(), ensureAudio: () => false,
    buildStationScene: async () => scene, overviewLook: { set: vi.fn() }, street: { restore: vi.fn(), attach: vi.fn() },
    portalCutResources: { geometries: [], materials: [], portalMeshes: new Map(), originals: new Map(), clippedMeshes: [], instances: [] }, portalExemptions: 0, renderer: {},
    scene: new THREE.Scene(), world: new THREE.Group(), overlays: new THREE.Group(), routeGroup: new THREE.Group(), sceneColliderTargets: new Set(),
    applyLighting: vi.fn(), cameraCut: { apply: () => [] }, attachShadows: vi.fn(), buildOccluders: vi.fn(),
    setupComposer: vi.fn(), frameAll: vi.fn(), events: {}, ray: new THREE.Raycaster(),
    pos: new THREE.Vector3(1, 0, 0), yaw: -Math.PI / 2, pitch: 0, camDistance: 3,
    input: { enabled: true, virtualKeys: keys, consumeLook: () => ({ dx: 0, dy: 0, zoom: 0 }), move: () => ({ x: 0, y: (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0) - (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0), run: false }) },
    timer: { getElapsed: () => 0 }, render: vi.fn(),
    step(dt: number) { (Explorer.prototype as unknown as { stepWalk(this: unknown, dt: number): void }).stepWalk.call(state, dt); },
  });
  const loaded = { key: "synthetic", bundle: bundle(), assetUrls: new Map(), scene: undefined };
  return { state, scene, loaded };
}

describe("greybox station integration", () => {
  it("walks through a traversable graph corridor into a private floor without a scene", async () => {
    const { state, loaded } = fixture();
    Object.assign(state, { buildStationScene: async () => null, colliders: [], cameraBlockers: [], walls: [] });
    loaded.bundle.nodes.find((n) => n.id === "start")!.position = { x: -2, y: 5, z: 0 };
    loaded.bundle.nodes.find((n) => n.id === "a")!.position = { x: 2, y: 5, z: 0 };
    const station = { ...loaded, privateRegions: [{ kind: "polygon" as const, level: "concourse", y: 0, rings: [[
      { x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: -10 }, { x: 0, z: -10 },
    ]] }] };
    const router = createRouter(loaded.bundle);
    expect(router.route("start", "a").ok).toBe(true);
    expect(await state.loadStation(station, router)).toBe(true);
    state.pos.set(-1, 0, -5);
    expect(state.walkPath([{ x: 1, z: -5 }], { maxSeconds: 5 })).toMatchObject({ done: true, stuck: false });
    expect(state.pos.x).toBeGreaterThan(0.5);
    expect(state.pos.y).toBeCloseTo(0);
    expect(state.walkPath([{ x: -1, z: -5 }], { maxSeconds: 5 })).toMatchObject({ done: true, stuck: false });
    expect(state.pos.x).toBeLessThan(-0.5);
  });

  it("loads private floors through the graph-only fallback without refilling their holes", async () => {
    const { state, loaded } = fixture();
    Object.assign(state, { buildStationScene: async () => null, colliders: [], cameraBlockers: [], walls: [] });
    loaded.bundle.nodes.find((n) => n.id === "start")!.position = { x: -2, y: 5, z: 0 };
    loaded.bundle.nodes.find((n) => n.id === "a")!.position = { x: 12, y: 5, z: 0 };
    const ring = (a: number, b: number) => [{ x: a, z: -a }, { x: b, z: -a }, { x: b, z: -b }, { x: a, z: -b }];
    const station = { ...loaded, privateRegions: [{ kind: "polygon" as const, level: "concourse", y: 0, rings: [ring(0, 10), ring(3, 7)], exclusions: [[ring(3, 7)]] }] };
    expect(await state.loadStation(station, createRouter(loaded.bundle))).toBe(true);
    expect(state.greybox).toBeDefined();
    expect(state.world.children).toContain(state.greybox.root);
    const hits = (x: number) => new THREE.Raycaster(new THREE.Vector3(x, 0.5, -5), new THREE.Vector3(0, -1, 0)).intersectObjects(state.groundTargets, true);
    expect(hits(1).length).toBeGreaterThan(0);
    expect(hits(5)).toHaveLength(0);
    expect(hits(11).length).toBeGreaterThan(0);
    state.pos.set(1, 0, -5);
    expect(state.walkPath([{ x: 5, z: -5 }], { maxSeconds: 5 })).toMatchObject({ done: false, stuck: true });
    expect(state.pos.x).toBeLessThan(3);
    expect(state.colliderTargets).toContain(state.greybox.colliders[0]);
  });

  it("loads stairs and escalators as walkable connectors", async () => {
    const { state, loaded } = fixture();
    loaded.bundle = createSyntheticBundle([
      syntheticEdge("stairs", "a", "upper", { mode: "stairs", attributes: { sceneGap: true } }),
      syntheticEdge("escalator", "start", "upper", { mode: "escalator", attributes: { sceneGap: true } }),
    ]);
    loaded.bundle.nodes.find((node) => node.id === "upper")!.position.x = 12;
    await state.loadStation(loaded, createRouter(loaded.bundle));
    expect(state.connectors.stats.connectors).toEqual({ stairs: 1, escalator: 1, elevator: 0 });
    expect(state.connectors.walkable.length).toBeGreaterThan(1);
    expect(state.groundTargets).toContain(state.connectors.walkable[0]);
    const steps = [{ edgeId: "stairs", mode: "stairs", fromNodeId: "a", toNodeId: "upper" }, { edgeId: "escalator", mode: "escalator", fromNodeId: "start", toNodeId: "upper" }];
    expect(state.routeGroundCheck([], steps).verticalWithoutConnector).toBe(0);
  });

  it("reports a skipped short-run stair as missing", async () => {
    const { state, loaded } = fixture();
    loaded.bundle = createSyntheticBundle([syntheticEdge("vertical", "start", "upper", { mode: "stairs", attributes: { sceneGap: true } })]);
    loaded.bundle.nodes.find((node) => node.id === "upper")!.position = { x: 0.2, y: 0, z: 4 };
    const router = createRouter(loaded.bundle); await state.loadStation(loaded, router);
    const route = router.route("start", "upper"); if (!route.ok) throw new Error("missing route");
    const polyline = routePolyline(loaded.bundle, route, state.connectorRoutePaths());
    expect(state.connectors.stats.connectorsSkipped).toBe(1);
    expect(state.routeGroundCheck(polyline, route.steps).verticalWithoutConnector).toBe(1);
  });

  it("shows the legend for a route or walker near generated stairs and escalators", async () => {
    const context = { clearRect: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn() };
    vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => context }) });
    try {
      for (const mode of ["stairs", "escalator"] as const) {
        const { state, loaded } = fixture();
        loaded.bundle = createSyntheticBundle([syntheticEdge("vertical", "start", "upper", { mode, attributes: { sceneGap: true } })]);
        const notify = vi.fn(); state.events.onGreyboxLegend = notify;
        await state.loadStation(loaded, createRouter(loaded.bundle));
        expect(state.greybox.stats.runs).toBe(0);
        expect(state.connectors.stats.connectors[mode]).toBe(1);
        state.mode = "walk"; state.pos.set(5, 2, 100); state.updateGreyboxLegend();
        expect(notify).toHaveBeenLastCalledWith(false);
        state.trackOverlay = (material: THREE.Material) => material;
        const point = (x: number, z: number) => ({ x, y: 0, z, zKnown: true, stepIndex: 0, floorId: "concourse" });
        state.showRoute([point(0, 0), point(10, 4)]);
        expect(state.routeGroup.userData.greybox).toBe(true);
        expect(notify).toHaveBeenLastCalledWith(true);
        state.clearRoute();
        expect(notify).toHaveBeenLastCalledWith(false);
        state.pos.set(5, 2, 15.5); state.updateGreyboxLegend();
        expect(notify).toHaveBeenLastCalledWith(true);
        state.pos.set(5, 2, 16); state.updateGreyboxLegend();
        expect(notify).toHaveBeenLastCalledWith(false);
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it("shows both route glow lines only in overview and follows mode switches", () => {
    const context = { clearRect: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn() };
    vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => context }) });
    const point = (x: number, z: number) => ({ x, y: 0, z, zKnown: true, stepIndex: 0, floorId: "concourse" });
    const state = Object.assign(Object.create(Explorer.prototype), {
      mode: "walk", routeGroup: new THREE.Group(), routeTexture: null, routeLines: null,
      groundTargets: [], sceneGroundTargets: [], stationScene: null, ray: new THREE.Raycaster(),
      greyboxSegments: [], trackOverlay: (material: THREE.Material) => material,
      updateGreyboxLegend: vi.fn(), clearRoute: vi.fn(),
    });
    state.showRoute([point(0, 0), point(10, 4)]);
    const lines = [state.routeGroup.getObjectByName("route-glow"), state.routeGroup.getObjectByName("route-glow-occluded")];
    expect(lines.every((line: THREE.Object3D | undefined) => line?.visible === false)).toBe(true);

    Object.assign(state, {
      guideIdentityHoldS: 0, fadeStale: false, camera: { far: 500, updateProjectionMatrix: vi.fn() },
      orbit: { enabled: true, target: new THREE.Vector3() }, avatar: { visible: true }, input: { enabled: false },
      pos: new THREE.Vector3(), firstPerson: false, restoreZone: vi.fn(), zoneSnap: false,
      events: {}, street: { restore: vi.fn() }, setFov: vi.fn(), overviewLook: { set: vi.fn() },
      graph: { setXray: vi.fn() }, updateGreyboxLegend: vi.fn(),
    });
    state.setMode("overview");
    expect(lines.every((line: THREE.Object3D | undefined) => line?.visible === true)).toBe(true);
    state.setMode("guide");
    expect(lines.every((line: THREE.Object3D | undefined) => line?.visible === false)).toBe(true);
    vi.unstubAllGlobals();
  });

  it("builds floor and targets and walks through a portal in the original collider", async () => {
    const { state, loaded } = fixture();
    expect(await state.loadStation(loaded, createRouter(loaded.bundle))).toBe(true);
    expect(state.greybox.stats.runs).toBe(1);
    expect(state.greyboxOpenings).toHaveLength(1);
    expect(state.world.children).toContain(state.greybox.root);
    expect(state.groundTargets).toContain(state.greybox.walkable[0]);
    expect(state.colliderTargets).toContain(state.greybox.colliders[0]);
    expect(state.groundAt(4, 0.4, 0, 1)).toBeCloseTo(0);
    const point = (x: number, y: number) => ({ x, y, z: 0, zKnown: true, stepIndex: 0, floorId: "concourse" });
    const vertical = [{ mode: "stairs", fromNodeId: "isolated", toNodeId: "upper" }];
    expect(state.routeGroundCheck([point(0, 0), point(10, 0)], vertical)).toMatchObject({ samples: 21, noFloor: 0, verticalWithoutConnector: 1 });
    expect(state.routeGroundCheck([point(0, 8), point(10, 8)], [])).toMatchObject({ samples: 21, noFloor: 21, verticalWithoutConnector: 0 });
    expect(state.sceneColliderTargets.size).toBe(2);
    expect(state.blockedByColliders(new THREE.Vector3(1.5, 0, 0), new THREE.Vector3(2.35, 0, 0))).toBeNull();
    const result = state.walkPath([{ x: 5, z: 0 }], { maxSeconds: 10 });
    expect(result).toMatchObject({ done: true, stuck: false });
    expect(state.pos.x).toBeGreaterThan(4.5);
    expect(state.pos.y).toBeCloseTo(0);
    const obstacle = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.5, 0.4), new THREE.MeshBasicMaterial());
    obstacle.position.set(2.3, 0.75, 0); obstacle.updateMatrixWorld(true);
    state.colliderTargets.push(obstacle);
    expect(state.blockedByColliders(new THREE.Vector3(1.5, 0, 0), new THREE.Vector3(2.35, 0, 0))).not.toBeNull();
    state.colliderTargets.pop();
    expect(state.blockedByColliders(new THREE.Vector3(1.5, 0, 2.3), new THREE.Vector3(2.2, 0, 2.3))).not.toBeNull();
    state.mode = "guide";
    state.guideIdentityHoldS = 0;
    state.guide = { pts: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 0, 0)], cum: [0, 10], steps: [-1, 0], s: 2.05, paused: true, stops: [], holding: false, spans: [] };
    state.stepGuide(0.016);
    expect(state.pos.x).toBeCloseTo(2.05);
  });

  it("cuts away the ceiling in overview and restores it in walk mode", async () => {
    const { state, loaded } = fixture();
    state.overviewLook = new OverviewLook(); state.mode = "overview";
    await state.loadStation(loaded, createRouter(loaded.bundle));
    const shell = state.greybox.walkable[0] as THREE.Mesh;
    const ray = new THREE.Raycaster(new THREE.Vector3(5, 10, 0), new THREE.Vector3(0, -1, 0), 0, 9.9);
    expect((shell.material as THREE.Material).side).toBe(THREE.FrontSide);
    expect(ray.intersectObject(shell)).toHaveLength(0);
    expect(state.greybox.root.getObjectByName("greybox-lights")?.visible).toBe(false);
    state.overviewLook.set(state.scene, state.world, false);
    expect((shell.material as THREE.Material).side).toBe(THREE.DoubleSide);
    expect(ray.intersectObject(shell).some((hit) => Math.abs(hit.point.y - 2.6) < 0.001)).toBe(true);
    expect(state.greybox.root.getObjectByName("greybox-lights")?.visible).toBe(true);
  });

  it("cuts the near face of a thick wall and leaves its far face solid", async () => {
    const { state, scene, loaded } = fixture();
    const wall = scene.colliders[0]!, second = scene.colliders[1]!;
    scene.root.remove(second); scene.colliders.splice(1, 1);
    wall.geometry = new THREE.BoxGeometry(1.2, 3, 6); wall.position.x = 2.65;
    wall.material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    scene.root.updateMatrixWorld(true);
    const original = wall.geometry;
    await state.loadStation(loaded, createRouter(loaded.bundle));
    const box = state.greyboxOpenings[0];
    expect(box.center.x).toBeCloseTo(2.05); expect(box.depth).toBe(0.6);
    const hits = castCamera(new THREE.Raycaster(new THREE.Vector3(1, 1, 0), new THREE.Vector3(1, 0, 0), 0, 4), [wall], new Set([wall]));
    expect(hits.length).toBeGreaterThan(0); expect(hits[0]!.point.x).toBeCloseTo(3.25);
    const cut = wall.geometry; wall.geometry = original;
    state.colliders = [wall]; state.colliderTargets = [wall]; state.sceneColliderTargets = new Set([wall]); state.portalExemptions = 0;
    expect(state.blockedByColliders(new THREE.Vector3(1, 0, 0), new THREE.Vector3(4, 0, 0))).not.toBeNull();
    expect(state.portalExemptions).toBeGreaterThan(0);
    wall.geometry = cut;
  });

  it("leaves a parallel partition outside the route corridor untouched", async () => {
    const { state, scene, loaded } = fixture();
    const partition = scene.colliders[1]!;
    partition.position.set(2.1, 1.5, 5); scene.root.updateMatrixWorld(true);
    const original = partition.geometry;
    await state.loadStation(loaded, createRouter(loaded.bundle));
    expect(partition.geometry).toBe(original);
    expect(castCamera(new THREE.Raycaster(new THREE.Vector3(1, 1, 5), new THREE.Vector3(1, 0, 0), 0, 3), [partition], new Set([partition])).length).toBeGreaterThan(0);
  });

  it("keeps an extracted instanced floor in its ground targets", async () => {
    const { state, scene, loaded } = fixture();
    const floor = scene.walkable[0]!; scene.root.remove(floor);
    const instanced = new THREE.InstancedMesh(floor.geometry, floor.material, 1);
    instanced.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, -0.1, 0));
    scene.root.add(instanced); scene.walkable[0] = instanced; scene.root.updateMatrixWorld(true);
    await state.loadStation(loaded, createRouter(loaded.bundle));
    const replacement = state.portalCutResources.instances.find((entry: { owner: THREE.Object3D }) => entry.owner === instanced)?.copy;
    expect(replacement).toBeDefined();
    expect(state.sceneGroundTargets).toContain(replacement); expect(state.groundTargets).toContain(replacement);
    expect(state.colliderTargets).not.toContain(replacement); expect(state.sceneGroundTargets).not.toContain(instanced);
    expect(floorProbe(new THREE.Raycaster(), state.sceneGroundTargets)({ x: 1.9, y: 0, z: 0 })).toBe(true);
  });

  it("keeps an unchanged visual-only instance batched and out of physical targets", async () => {
    const { state, scene, loaded } = fixture();
    const decoration = new THREE.InstancedMesh(new THREE.BoxGeometry(0.4, 1, 0.4), new THREE.MeshBasicMaterial(), 1);
    decoration.setMatrixAt(0, new THREE.Matrix4().makeTranslation(2.1, 1, 0));
    const originalMatrix = decoration.instanceMatrix.array.slice();
    scene.root.add(decoration); scene.root.updateMatrixWorld(true);
    await state.loadStation(loaded, createRouter(loaded.bundle));
    const copy = state.portalCutResources.instances.find((entry: { owner: THREE.Object3D }) => entry.owner === decoration)?.copy;
    expect(copy).toBeUndefined(); expect(decoration.children).toHaveLength(0);
    expect(decoration.instanceMatrix.array).toEqual(originalMatrix);
    expect(state.sceneGroundTargets).not.toContain(decoration);
    expect(state.groundTargets).not.toContain(decoration); expect(state.colliderTargets).not.toContain(decoration);
    expect(state.walkable).not.toContain(decoration); expect(state.colliders).not.toContain(decoration);
  });

  it("records the hit face normal and exempts an oblique wall crossing", () => {
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(6, 3), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    wall.position.y = 1.5; wall.rotation.y = Math.PI / 4; wall.updateMatrixWorld(true);
    prepareRayTrees([wall]);
    const hit = greyboxSceneProbes([wall], []).wallHit({ x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 });
    expect(hit?.wallNormal?.x).toBeCloseTo(Math.SQRT1_2); expect(hit?.wallNormal?.z).toBeCloseTo(Math.SQRT1_2);
    const state = Object.assign(Object.create(Explorer.prototype), {
      interactionController: new InteractionController([]),
      colliders: [wall], colliderTargets: [wall], sceneColliderTargets: new Set([wall]), ray: new THREE.Raycaster(), portalExemptions: 0,
      greyboxOpenings: [{ center: new THREE.Vector3(), along: new THREE.Vector3(0, 0, 1), across: new THREE.Vector3(1, 0, 0), wallNormal: hit!.wallNormal!, width: 2, depth: 0.6, height: 2.3 }],
    });
    expect(state.blockedByColliders(new THREE.Vector3(0, 0, -0.8), new THREE.Vector3(0, 0, 0.5))).toBeNull();
    expect(state.portalExemptions).toBeGreaterThan(0);
  });

  it("detects scene wall intersections and bounds openings in the passage frame", () => {
    const scene = greyboxSceneProbes([], [{ ax: 2, az: -3, bx: 2, bz: 3, yMin: 0, yMax: 3 }]);
    expect(scene.wallHit({ x: 1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 })).toEqual({ x: 2, y: 0, z: 0 });
    const box = { center: new THREE.Vector3(2, 0, 0), along: new THREE.Vector3(1, 0, 0), across: new THREE.Vector3(0, 0, 1), width: 2, depth: 0.6, height: 2.3 };
    expect(insideGreyboxOpening(new THREE.Vector3(2, 1, 0), box)).toBe(true);
    expect(insideGreyboxOpening(new THREE.Vector3(2, 1, 2), box)).toBe(false);
  });

  it("finds collider surfaces by their closest point and uses indexed walls", () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
    mesh.position.set(3, 1, -4); mesh.rotation.y = Math.PI / 7; mesh.updateMatrixWorld(true);
    prepareRayTrees([mesh]);
    const face = new THREE.Vector3(1.2, 0, 0.13).applyMatrix4(mesh.matrixWorld);
    const probes = greyboxSceneProbes([mesh], [{ ax: 20, az: -5, bx: 20, bz: 5, yMin: 0, yMax: 3 }]);
    expect(probes.colliderNear({ x: face.x, y: -face.z, z: face.y }, 0.21)).toBe(true);
    expect(probes.colliderNear({ x: 50, y: 0, z: 0 }, 0.3)).toBe(false);
    expect(probes.wallHit({ x: 19, y: 0, z: 0 }, { x: 21, y: 0, z: 0 })).toEqual({ x: 20, y: 0, z: 0 });
  });

  it("samples dark share with a test renderer and restores the camera", async () => {
    const { state, loaded } = fixture();
    await state.loadStation(loaded, createRouter(loaded.bundle));
    const shell = state.greybox.root.getObjectByName("greybox-shell") as THREE.Mesh;
    const material = shell.material as THREE.MeshLambertMaterial;
    // With no scene lights the emissive contribution is the only illumination; convert to display sRGB.
    const shellLuminance = () => {
      const color = material.emissive.clone().multiplyScalar(material.emissiveIntensity).convertLinearToSRGB();
      return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
    };
    expect(shellLuminance()).toBeGreaterThanOrEqual(0.25);
    const intensity = material.emissiveIntensity;
    material.emissiveIntensity = 0;
    expect(shellLuminance()).toBeLessThan(0.25);
    material.emissiveIntensity = intensity;
    const readPixels = vi.fn((_x, _y, _w, _h, _format, _type, pixels: Uint8Array) => pixels.fill(255));
    state.renderer = { getContext: () => ({ drawingBufferWidth: 10, drawingBufferHeight: 10, RGBA: 6408, UNSIGNED_BYTE: 5121, readPixels }), render: vi.fn() };
    state.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    state.camera.position.set(20, 10, 5);
    state.avatar = new THREE.Group(); state.avatar.position.set(1, 0, 0);
    state.composer = null;
    state.guideAllStops = [];
    const route = [{ x: 0, y: 0, z: 0, zKnown: true, stepIndex: -1, floorId: "concourse" }, { x: 10, y: 0, z: 0, zKnown: true, stepIndex: 0, floorId: "concourse" }];
    const share = await state.routeGroundCheck(route, []).darkShare();
    expect(share).toBeGreaterThanOrEqual(0);
    expect(share).toBeLessThanOrEqual(1);
    expect(readPixels).toHaveBeenCalledTimes(2);
    expect(state.camera.position.toArray()).toEqual([20, 10, 5]);
    expect(state.avatar.position.toArray()).toEqual([1, 0, 0]);
  });

  it("retains late guide stops within the 40-frame cap", () => {
    const samples = darkSampleDistances(500, [5, 495, 500]);
    expect(samples).toHaveLength(40);
    expect(samples).toEqual(expect.arrayContaining([5, 495, 500]));
    expect(samples).toContain(0);
    expect(() => darkSampleDistances(500, Array.from({ length: 41 }, (_, i) => i))).toThrow(RangeError);
  });

  it("detects a route crossing and walk proximity in 3D", () => {
    const runs = [{ line: new THREE.Line3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 0, 0)), halfWidth: 1 }];
    expect(routeUsesGreybox([{ x: 5, y: -2, z: 0 }, { x: 5, y: 2, z: 0 }], runs)).toBe(true);
    expect(nearGreybox(new THREE.Vector3(5, 0, 15.9), runs, 15)).toBe(true);
    expect(nearGreybox(new THREE.Vector3(5, 0, 16.1), runs, 15)).toBe(false);
    expect(nearGreybox(new THREE.Vector3(5, 20, 0), runs, 15)).toBe(false);
  });

  it("updates the localized legend when a route or nearby walk needs it", () => {
    const notify = vi.fn();
    const state = Object.assign(Object.create(Explorer.prototype), {
      interactionController: new InteractionController([]),
      routeGroup: new THREE.Group(), mode: "overview", pos: new THREE.Vector3(5, 0, 0),
      greyboxSegments: [{ line: new THREE.Line3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 0, 0)), halfWidth: 1 }],
      greyboxLegendVisible: false, events: { onGreyboxLegend: notify },
    });
    state.routeGroup.userData.greybox = true;
    state.updateGreyboxLegend();
    expect(notify).toHaveBeenLastCalledWith(true);
    state.routeGroup.userData.greybox = false;
    state.mode = "walk";
    state.updateGreyboxLegend();
    expect(notify).toHaveBeenCalledTimes(1);
    state.pos.set(5, 0, 17);
    state.updateGreyboxLegend();
    expect(notify).toHaveBeenLastCalledWith(false);
    state.mode = "overview";
    state.updateGreyboxLegend();
    expect(notify).toHaveBeenLastCalledWith(true);
    expect(strings("ja").greyboxLegend).toBe("概略表示・非実測");
    expect(strings("en").greyboxLegend).toBe("Approximate, not surveyed");
  });

  it("shows the legend inside the mounted NEWoMan interior without a route", async () => {
    const root = new THREE.Group();
    for (const store of rollout.stores) {
      const facade = new THREE.Group();
      facade.name = `department-store:${store.buildingId}`;
      root.add(facade);
    }
    const bundle = depatoPreviewBundle(loadShinjukuBundle().bundle);
    const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
    const stationScene = attachDepatoPreview(ctx, { root, walkable: [], dispose() {} });
    const state = Object.assign(Object.create(Explorer.prototype), {
      previewNext: true, stationScene, mode: "walk", routeGroup: new THREE.Group(),
      pos: new THREE.Vector3(256.58, 0.02, -198.16), greyboxSegments: [],
      greyboxLegendVisible: false, events: {},
    });
    vi.stubGlobal("document", { fonts: { load: async () => [] } });
    try {
      stationScene.approach!(state.pos);
      await Promise.resolve();
      expect(root.getObjectByName("depato-interior:newoman-shinjuku")).toBeDefined();
      state.updateGreyboxLegend();
      expect(state.greyboxLegendVisible).toBe(true);
    } finally {
      stationScene.dispose();
      vi.unstubAllGlobals();
    }
  });
});
