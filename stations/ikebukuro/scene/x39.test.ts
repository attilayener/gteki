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

it("closes the x39 enclosure and slab edge in the golden view", async () => {
  const bundle = await loadBundle("stations/ikebukuro");
  const scene = await loadScene("ikebukuro", bundle);
  try {
    const enclosure = scene.root.getObjectByName("ikebukuro-exit-stair-enclosures")!;
    const desktop = new THREE.Vector3(176.5203, 34.8748, 181.585);
    // The two missing desktop bottom rays cross the north wall below its upper panel.
    const eastWall = [[175.425, 29.633, 178.31], [176.114, 30.905, 178.31]];
    const westWall = [172.387, 30.706, 178.31];
    // The sliver beside the upper slab looks through its exposed 0.32 m edge.
    const slabEdge = [174.405, 32.63, 180.035];
    // Between bottom probes, a ray passes below the east return beyond the surveyed floor.
    const floorEdge = [175.308, 29.29, 178.442];
    const points = [...eastWall, westWall, slabEdge, floorEdge].map(point => new THREE.Vector3(...point as [number, number, number]));
    const covered = points.map(point => {
      const distance = desktop.distanceTo(point);
      const ray = new THREE.Raycaster(desktop, point.clone().sub(desktop).normalize(), 0, distance + 0.01);
      const [hit] = ray.intersectObject(enclosure, false);
      return !!hit && hit.point.distanceTo(point) < 0.01;
    });
    expect(covered, "east return, east return, west return, upper slab fascia, floor edge").toEqual([true, true, true, true, true]);
  } finally {
    scene.dispose?.();
  }
}, 30_000);
