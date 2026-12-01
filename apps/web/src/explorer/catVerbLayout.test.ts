// @vitest-environment jsdom
import * as THREE from "three";
import { expect, it } from "vitest";
import { Explorer } from "./explorer.ts";

it("keeps phone verb controls on the same side as the cat crosses the screen", () => {
  const host = document.createElement("div");
  const avatar = new THREE.Group();
  const explorer = Object.assign(Object.create(Explorer.prototype) as {
    buildCatVerbBar(): HTMLElement;
    stepCatVerbs(dt: number, speed: number): void;
  }, {
    host, avatar, previewNext: true, catAvatar: true, catVerbPhone: { matches: true }, station: { key: "shinjuku" },
    phase: "ready", mode: "walk", catPose: null, catStillSeconds: 0,
    camera: new THREE.PerspectiveCamera(), catScreen: new THREE.Vector3(),
    input: { move: () => ({ x: 1, y: 0 }) },
  });
  const bar = explorer.buildCatVerbBar();
  Object.assign(explorer, { catVerbBar: bar });
  avatar.position.set(-1, 0, -2);
  explorer.stepCatVerbs(0.05, 1);
  expect(bar.hidden).toBe(false);
  const initialLayout = bar.className;

  avatar.position.x = 1;
  explorer.stepCatVerbs(0.05, 1);
  expect(bar.className).toBe(initialLayout);
});
