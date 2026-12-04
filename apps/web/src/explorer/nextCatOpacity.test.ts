// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { expect, it } from "vitest";
import { fadeUniform } from "./avatarGlb.fixture.ts";
import { createAvatarRig } from "./avatarSelection.ts";
import { Explorer } from "./explorer.ts";
import { FOLLOW } from "./followCamera.ts";

it("draws the next-mode cat fully opaque at the desktop and phone Walk clearances", async () => {
  const asset = Uint8Array.from(readFileSync(new URL("../../public/avatars/cat.glb", import.meta.url)));
  // The Node runner parses the shipped mesh and materials without browser image decoding.
  const gltf = await new GLTFLoader().register(() => ({
    name: "geometry-only", loadTexture: async () => new THREE.Texture(),
  })).parseAsync(asset.buffer, "");
  const explorer = Object.create(Explorer.prototype) as Explorer;
  Object.assign(explorer, {
    previewNext: new URLSearchParams("?next=1").get("next") === "1",
    catAvatar: true, firstPerson: false, cameraFade: 1, camera: new THREE.PerspectiveCamera(),
    avatar: new THREE.Group(), qaAvatarFade: null,
  });
  const avatarRig = createAvatarRig({
    kind: "cat", quality: "high", previewNext: explorer["previewNext"], loader: { loadAsync: async () => gltf },
  });
  explorer["avatarRig"] = avatarRig;
  explorer["avatar"].add(avatarRig.root);
  await avatarRig.loadGlb();
  try {
    const bounds = explorer["catWorldBox"]();
    const materials = new Set<THREE.Material>();
    avatarRig.root.traverse((object) => {
      if (object instanceof THREE.Mesh) for (const material of [object.material].flat()) materials.add(material);
    });
    expect(materials.size).toBeGreaterThan(0);
    // Minimum clearances and the 1.21 s sample from both #1907 clips (2026-12-04 JST).
    for (const clearance of [1.0260098, 1.029265, 1.1586148, 1.1624205]) {
      const camera = explorer["camera"];
      bounds.getCenter(camera.position);
      camera.position.z = bounds.max.z + clearance;
      explorer["boomActual"] = camera.position.length();
      expect(bounds.distanceToPoint(camera.position)).toBeGreaterThan(FOLLOW.fadeStart);
      explorer["applyAvatarFade"](1 / 60, false);
      expect(explorer["cameraFade"]).toBe(1);
      for (const material of materials) {
        expect(material.opacity).toBe(1);
        expect(material.transparent).toBe(false);
        expect(material.depthWrite).toBe(true);
        expect(fadeUniform(material)?.value ?? 1).toBe(1);
      }
    }
  } finally {
    avatarRig.dispose();
  }
});
