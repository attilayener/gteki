import * as THREE from "three";
import { expect, it } from "vitest";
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
  } finally {
    scene.dispose?.();
  }
}, 30_000);
