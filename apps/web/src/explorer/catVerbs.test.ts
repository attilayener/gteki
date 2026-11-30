import { readFileSync } from "node:fs";
import * as THREE from "three";
import { expect, it } from "vitest";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { buildCrowd } from "../../../../stations/ikebukuro/scene/crowd.ts";
import { CAT_AVATAR_HEIGHT_M } from "./avatarSelection.ts";
import { loadGlbAvatar } from "./avatarGlb.ts";
import { Explorer } from "./explorer.ts";

it("holds the shipped cat's haunches down after the free-walk sit command", async () => {
  const bytes = Uint8Array.from(readFileSync(new URL("../../public/avatars/cat.glb", import.meta.url)));
  // The skin and animation are real. The Node run does not need to decode the coat texture.
  const loader = new GLTFLoader().register(() => ({
    name: "test-material", loadMaterial: async () => new THREE.MeshBasicMaterial(),
  }));
  const rig = await loadGlbAvatar("/avatars/cat.glb", {
    cat: true, quality: "low", heightM: CAT_AVATAR_HEIGHT_M,
    loader: { loadAsync: () => loader.parseAsync(bytes.buffer, "") },
  });
  const explorer = Object.assign(Object.create(Explorer.prototype), {
    previewNext: true, catAvatar: true, station: { key: "shinjuku" }, phase: "ready", mode: "walk",
    avatarRig: rig, avatar: new THREE.Group(), camera: new THREE.PerspectiveCamera(),
    catScreen: new THREE.Vector3(), catVerbBar: { classList: { toggle() {} } },
    input: { move: () => ({ x: 0, y: 0 }) }, ensureAudio: () => false,
  });
  const hip = rig.root.getObjectByName("hindleg_hip_L")!;
  const hipHeight = () => hip.getWorldPosition(new THREE.Vector3()).y;
  try {
    rig.update(0.05, 0);
    const standing = hipHeight();
    explorer.catVerb("sit");
    for (let frame = 0; frame < 38; frame++) {
      explorer.stepCatVerbs(0.05, 0);
      rig.update(0.05, 0);
    }
    expect(hipHeight()).toBeLessThan(standing - 0.025);
  } finally {
    rig.dispose();
  }
});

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
    crowd.update(1.5, 1.9);
    expect(feet().distanceTo(start)).toBeLessThan(0.001);
    expect(person.geometry.getAttribute("catReaction").getX(0)).toBeGreaterThan(0.7);
    expect(person.geometry.getAttribute("catReaction").getY(0)).toBeGreaterThan(0.8);
    crowd.update(1.2, 3.1);
    expect(feet().distanceTo(start)).toBeGreaterThan(0.1);
  } finally {
    crowd.dispose();
    texture.dispose();
  }
});
