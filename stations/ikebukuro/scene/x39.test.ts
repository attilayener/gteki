import * as THREE from "three";
import { assert, expect, it } from "vitest";
import { stubRenderer } from "../../../packages/godot/src/headless-dom.ts";
import { loadBundle } from "../../../packages/godot/src/load-bundle.ts";
import { loadScene } from "../../../packages/godot/src/route-clip-audit.ts";

it("keeps the x39 lower turn visible beside the upper landing", async () => {
  const bundle = await loadBundle("stations/ikebukuro");
  const scene = await loadScene("ikebukuro", bundle, "low");
  try {
    // Renderer coordinates from the main phone golden camera and the lower turn.
    const camera = new THREE.Vector3(176.473, 34.875, 181.675);
    const lowerTurn = new THREE.Vector3(172.83, 29.84, 178.51);
    const ray = new THREE.Raycaster(camera, lowerTurn.clone().sub(camera).normalize(), 0, camera.distanceTo(lowerTurn) + 0.01);
    const meshes: THREE.Mesh[] = [];
    scene.root.traverseVisible(object => {
      if (object instanceof THREE.Mesh && ray.layers.test(object.layers)) meshes.push(object);
    });
    const [hit] = ray.intersectObjects(meshes, false);
    expect(hit?.point.y, hit?.object.name).toBeCloseTo(lowerTurn.y, 2);

    // Feed the street camera to the scene's render hook so it attaches the overlay.
    const world = new THREE.Scene();
    world.fog = new THREE.Fog(0, 25, 180);
    world.add(scene.root);
    const streetCamera = new THREE.PerspectiveCamera();
    streetCamera.position.copy(camera);
    streetCamera.updateMatrixWorld();
    const floor = meshes.find(mesh => mesh.userData.gteki_source === "plateau"
      && (mesh.userData.gteki_role ?? mesh.name) === "floor");
    assert(floor instanceof THREE.Mesh && floor.material instanceof THREE.Material, "Expected the station floor render probe");
    floor.onBeforeRender(stubRenderer(), world, streetCamera, floor.geometry, floor.material, null as never);
    scene.update?.(0, 0);

    const railway = scene.root.getObjectByName("ctx_rail_all");
    assert(railway instanceof THREE.Mesh && railway.material instanceof THREE.Material, "Expected the built railway overlay");
    // CPU raycasts ignore clipping. For intersection clipping, every plane must clip this point.
    const { clippingPlanes, clipIntersection } = railway.material;
    const clipsLowerTurn = clipIntersection && clippingPlanes != null && clippingPlanes.length > 0
      && clippingPlanes.every(plane => plane.distanceToPoint(lowerTurn) < 0);
    expect(clipsLowerTurn, "Railway overlay must clip the x39 lower turn").toBe(true);
  } finally {
    scene.dispose?.();
  }
}, 30_000);
