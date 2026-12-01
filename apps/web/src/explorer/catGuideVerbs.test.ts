// @vitest-environment jsdom
import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { expect, it } from "vitest";
import { Explorer } from "./explorer.ts";
import { LABEL_CLASS } from "./labelDeclutter.ts";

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

it("keeps a projected platform label out of the portrait guide verb row", () => {
  const obj = new CSS2DObject(document.createElement("button"));
  obj.position.set(106, -303, -2);
  obj.updateMatrixWorld();
  const label = {
    obj, poiId: "platform", connectorNodeIds: [], state: "faded", klass: LABEL_CLASS.other,
    routable: true, selected: false, size: { w: 200, h: 28 }, identityOffsetY: 0, decluttered: false,
  };
  const host = document.createElement("div");
  const catVerbBar = document.createElement("div");
  // jsdom has no box layout. Supply the measured dock from the portrait guide.
  host.getBoundingClientRect = () => new DOMRect(0, 0, 390, 844);
  catVerbBar.getBoundingClientRect = () => new DOMRect(238, 705, 136, 44);
  host.append(catVerbBar);
  const explorer = Object.assign(Object.create(Explorer.prototype) as { updateDeclutter(): void }, {
    host, catVerbBar, catVerbPhone: { matches: true }, mode: "guide", viewSize: { w: 390, h: 844 },
    camera: new THREE.OrthographicCamera(-195, 195, 422, -422, 0.05, 100),
    poiLabels: [label], identityRegions: [], declutterDirty: true,
  });
  explorer.updateDeclutter();
  expect(label.decluttered).toBe(true);
});
