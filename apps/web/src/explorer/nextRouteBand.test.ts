// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";
import type { RenderItem } from "three/src/renderers/webgl/WebGLRenderLists.js";
import { expect, it, vi } from "vitest";
import { Explorer } from "./explorer.ts";

it("draws the next-mode bands between the floor and characters without writing depth", () => {
  const floor = new THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>(new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2));
  const routeGroup = new THREE.Group();
  const cat = new THREE.Mesh(floor.geometry, floor.material);
  const avatarRoot = new THREE.Group().add(cat);
  const walker = new THREE.Mesh(floor.geometry, floor.material);
  walker.userData.gteki_role = "ambient_crowd";
  const commuter = new THREE.Mesh(floor.geometry, floor.material);
  new THREE.Group().add(commuter).userData.gteki_role = "character";
  const setOpaqueSort = vi.fn<(sort: ((a: RenderItem, b: RenderItem) => number) | null) => void>();
  const explorer = Object.create(Explorer.prototype) as Explorer;
  Object.assign(explorer, {
    previewNext: true, mode: "walk", routeGroup,
    renderer: { setOpaqueSort }, avatarRig: { root: avatarRoot },
    ray: new THREE.Raycaster(), groundTargets: [floor], greyboxSegments: [], greyboxLegendVisible: false,
    routeStairCat: new THREE.Vector4(),
  });
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => ({
      clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    }) }),
  });
  try {
    explorer.showRoute([-2, 0, 2].map((x, i) => ({
      x, y: 0, z: 0, zKnown: true, stepIndex: i - 1, floorId: "B1",
      sceneGap: i === 2 ? true as const : undefined,
    })));
    const bands = [routeGroup.getObjectByName("route-ribbon")!.children[0], routeGroup.getObjectByName("route-no-model")] as
      THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[];
    const item = (object: typeof floor | typeof bands[number], z: number, groupOrder = 0): RenderItem => ({
      object, id: object.id, geometry: object.geometry, material: object.material,
      materialVariant: 0, groupOrder, renderOrder: object.renderOrder, z, group: null,
    });
    for (const band of bands) {
      expect(band.material.transparent).toBe(false);
      expect(band.material.blending).toBe(THREE.CustomBlending);
      expect(band.material.depthTest).toBe(true);
      expect(band.material.depthWrite).toBe(false);
      const sort = setOpaqueSort.mock.lastCall![0]!;
      const bandItem = item(band, 1, 5);
      expect(sort(item(floor, 3, 10), bandItem)).toBeLessThan(0);
      for (const character of [cat, walker, commuter]) {
        expect(sort(bandItem, item(character, 2))).toBeLessThan(0);
      }
    }
  } finally {
    vi.unstubAllGlobals();
    explorer.clearRoute();
    floor.geometry.dispose();
    floor.material.dispose();
  }
});
