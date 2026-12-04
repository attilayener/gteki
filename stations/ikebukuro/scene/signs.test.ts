import * as THREE from "three";
import { expect, it, vi } from "vitest";
import { buildSigns, type SignSpec } from "./signs.ts";

it.each([
  { scenario: "all rays miss", surveyed: 3, ceilingHeight: 3, missing: [] },
  { scenario: "the outer ray hits an upper floor", surveyed: 3, ceilingHeight: 3.1, missing: [] },
  { scenario: "there is no usable ceiling", surveyed: undefined, ceilingHeight: undefined, missing: [-1, 1] },
])("resolves hanging sign mounts when $scenario", ({ scenario, surveyed, ceilingHeight, missing }) => {
  // Only canvas painting is stubbed. Raycasts and the resulting mount geometry are real.
  vi.stubGlobal("document", {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => new Proxy({ measureText: (text: string) => ({ width: text.length * 25 }) }, {
        get: (target, key) => Reflect.get(target, key) ?? (() => undefined),
      }),
    }),
  });
  try {
    const sign: SignSpec = {
      id: "exit-sign", position: { x: 0, y: 0, z: 2.5 }, facing: { x: 0, y: -1 },
      exits: [{ id: "exit-4", label: "4", ja: "西口", en: "West Exit" }], gates: [],
    };
    if (surveyed !== undefined) sign.ceilingZ = surveyed;
    const toRenderer = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);
    const frame = { facePlaneM: 0.028 };
    const ceilings: THREE.Mesh[] = [];
    if (scenario === "the outer ray hits an upper floor") {
      const layout = buildSigns(THREE, [sign], toRenderer, 1, 1, 4096, frame);
      const width = layout.layouts[0]!.widthM;
      layout.dispose();
      for (const [span, height] of [[width * 2, 6], [width / 2, 3.1]] as const) {
        const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(span, 1));
        ceiling.rotation.x = Math.PI / 2;
        ceiling.position.y = height;
        ceiling.updateMatrixWorld();
        ceilings.push(ceiling);
      }
    }
    const built = buildSigns(THREE, [sign], toRenderer, 1, 1, 4096, frame, [], ceilings);
    const mounts = built.group.getObjectByName("ikebukuro-sign-mounts") as THREE.Mesh | undefined;
    if (ceilingHeight === undefined) {
      expect(mounts).toBeUndefined();
      expect(built.group.userData.missingCeiling).toEqual(missing.map((side) => ({ id: sign.id, side })));
    } else {
      expect(mounts).toBeDefined();
      mounts!.geometry.computeBoundingBox();
      expect(mounts!.geometry.boundingBox!.max.y).toBeCloseTo(ceilingHeight);
      expect(mounts!.userData.missingCeiling).toEqual(missing);
    }
    built.dispose();
  } finally {
    vi.unstubAllGlobals();
  }
});
