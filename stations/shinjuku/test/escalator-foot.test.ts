import { expect, it } from "vitest";
import * as THREE from "three";
import { loadShinjukuBundle } from "../data/bundle.ts";
import { assembleScene } from "../gteki/scene.ts";
import { withCanvasStub } from "./helpers/scene-digest.ts";

it("keeps the 453ea111 approach clear of the detached sleeve and overlapping skirt faces", async () => {
  const { bundle } = loadShinjukuBundle();
  const scene = await withCanvasStub(() => assembleScene({ THREE, bundle, quality: "low" } as never));
  try {
    scene.root.updateMatrixWorld(true);
    const walls: THREE.Mesh[] = [];
    const finishes: THREE.Mesh[] = [];
    scene.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const name = (object.material as THREE.Material).name;
      if (name === "mat.wall") walls.push(object);
      if (name === "mat.glass" || name === "mat.steel") finishes.push(object);
    });
    const downhill = new THREE.Vector3(-28.4, 0, 10.24).normalize();
    const sliver = new THREE.Vector3(-48.6555, -21.9, -164.0325);
    const towardHall = new THREE.Raycaster(sliver.clone().addScaledVector(downhill, -0.3), downhill, 0, 0.6);
    expect.soft(towardHall.intersectObjects(walls, false), "detached B3 sleeve in the 453ea111 sightline").toHaveLength(0);

    const camera = new THREE.Vector3(-44.652456, -20.983165, -166.610787);
    for (const x of [-48.639, -48.6555, -48.672]) {
      const point = new THREE.Vector3(x, -21.035, -164.0325);
      const throughSlot = new THREE.Raycaster(camera, point.sub(camera).normalize(), 0, 6);
      expect.soft(throughSlot.intersectObjects(walls, false)[0]?.distance,
        `continuous B3 cladding at x=${x}`).toBeCloseTo(4.76, 1);
    }

    // Across the inside of the guard, just uphill from the B3 comb, at skirt height.
    const outward = new THREE.Vector3(downhill.z, 0, -downhill.x).negate();
    const skirtLevel = new THREE.Vector3(-48.21, -23.74, -165.23)
      .addScaledVector(downhill, -1.6).add(new THREE.Vector3(0, 0.94, 0));
    const acrossSkirt = new THREE.Raycaster(skirtLevel, outward, 0.68, 0.73);
    const hits = acrossSkirt.intersectObjects(finishes, false);
    expect(hits.map(hit => (hit.object as THREE.Mesh<THREE.BufferGeometry, THREE.Material>).material.name),
      "only the skirt occupies the lower guard band").toEqual(["mat.steel"]);
  } finally {
    scene.dispose();
  }
}, 60_000);
