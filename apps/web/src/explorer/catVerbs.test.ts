import * as THREE from "three";
import { expect, it } from "vitest";
import { buildCrowd } from "../../../../stations/ikebukuro/scene/crowd.ts";

it("a rub makes a nearby passer-by turn and pause, then resume walking", () => {
  const texture = new THREE.Texture();
  const crowd = buildCrowd(THREE, [{
    id: "concourse", from: "a", to: "b", verification: "verified",
    geometry: [{ x: 0, y: 0, z: 0 }, { x: 30, y: 0, z: 0 }],
  }], (x, y, z) => new THREE.Vector3(x, z, y), 1, texture, {}, undefined, [], undefined, [], true);
  try {
    const person = crowd.group.getObjectByName("crowd_low") as THREE.InstancedMesh;
    const matrix = new THREE.Matrix4();
    const feet = () => {
      person.getMatrixAt(0, matrix);
      return new THREE.Vector3().setFromMatrixPosition(matrix);
    };
    const start = feet();
    const cat = start.clone().add(new THREE.Vector3(0, 0, 0.6));
    const before = matrix.clone();
    crowd.reactToCat?.("rub", cat);
    crowd.update(0.4, 0.4);
    expect(feet().distanceTo(start)).toBeLessThan(0.001);
    expect(matrix.equals(before)).toBe(false);
    crowd.update(1.6, 2);
    expect(feet().distanceTo(start)).toBeGreaterThan(0.1);
  } finally {
    crowd.dispose();
    texture.dispose();
  }
});
