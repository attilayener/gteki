// @vitest-environment jsdom
import * as THREE from "three";
import { expect, it } from "vitest";
import { Explorer } from "./explorer.ts";

it("shows the cat verbs during the Shinjuku preview guide", () => {
  const explorer = Object.assign(Object.create(Explorer.prototype) as {
    buildCatVerbBar(): HTMLElement;
    stepCatVerbs(dt: number, speed: number): void;
  }, {
    host: document.createElement("div"), avatar: new THREE.Group(),
    camera: new THREE.PerspectiveCamera(), catScreen: new THREE.Vector3(),
    previewNext: true, catAvatar: true, catVerbPhone: { matches: false },
    station: { key: "shinjuku" }, phase: "ready", mode: "guide", guide: { s: 20, spans: [] },
    catPose: null, catStillSeconds: 0, input: { move: () => ({ x: 0, y: 0 }) },
  });
  const bar = explorer.buildCatVerbBar();
  Object.assign(explorer, { catVerbBar: bar });

  explorer.stepCatVerbs(0.05, 1);

  expect(bar.hidden).toBe(false);
});
