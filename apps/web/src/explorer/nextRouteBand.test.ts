// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";
import { expect, it, vi } from "vitest";
import { Explorer } from "./explorer.ts";

it("keeps the next-mode walking band just above the floor with depth testing", () => {
  const floor = new THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>(new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2));
  const routeGroup = new THREE.Group();
  const explorer = Object.create(Explorer.prototype) as Explorer;
  Object.assign(explorer, {
    previewNext: true, mode: "walk", routeGroup,
    ray: new THREE.Raycaster(), groundTargets: [floor], greyboxSegments: [], greyboxLegendVisible: false,
    routeStairCat: new THREE.Vector4(),
  });
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => ({
      clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    }) }),
  });
  try {
    explorer.showRoute([-2, 2].map((x, i) => ({ x, y: 0, z: 0, zKnown: true, stepIndex: i - 1, floorId: "B1" })));
    const band = routeGroup.getObjectByName("route-ribbon")!.children[0] as
      THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
    band.geometry.computeBoundingBox();
    expect(band.material.depthTest).toBe(true);
    expect(band.geometry.boundingBox!.min.y).toBeGreaterThan(0);
    expect(band.geometry.boundingBox!.max.y).toBeLessThan(0.02);
  } finally {
    vi.unstubAllGlobals();
    explorer.clearRoute();
    floor.geometry.dispose();
    floor.material.dispose();
  }
});
