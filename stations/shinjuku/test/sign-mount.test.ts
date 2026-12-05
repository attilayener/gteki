import { expect, it } from "vitest";
import * as THREE from "three";
import { loadShinjukuBundle } from "../data/bundle.ts";
import { assembleScene } from "../gteki/scene.ts";
import { withCanvasStub } from "./helpers/scene-digest.ts";

it("seats both B3 hanger rods at 453ea111 on the ceiling or the exposed escalator truss", () => {
  const { bundle } = loadShinjukuBundle();
  const scene = withCanvasStub(() => assembleScene({ THREE, bundle, quality: "low" } as never));
  try {
    const sign = scene.root.getObjectByName("sign:n:453ea111f1524cef8f3ac139bbf2e26b")!;
    const panel = scene.root.getObjectByName("level-B3")!.getObjectByName("preview-shaft-finishes")!;
    const up = new THREE.Vector3(0, 1, 0);
    const down = new THREE.Vector3(0, -1, 0);
    for (const panelVisible of [true, false]) {
      // The opening exposes the two truss contact points recorded in the #1991 probe.
      panel.visible = panelVisible;
      scene.styleGeneratedShell?.(new THREE.Group());
      scene.root.updateMatrixWorld(true);
      const supports: THREE.Mesh[] = [];
      const rods: THREE.Mesh[] = [];
      scene.root.traverseVisible((o) => {
        if (!(o instanceof THREE.Mesh) || !(o.material instanceof THREE.MeshStandardMaterial)) return;
        if (["mat.ceiling", "mat.escTruss", "mat.stair"].includes(o.material.name)) supports.push(o);
        if (o.material.metalness === 0.8 && o.material.color.getHex() === 0x888888) rods.push(o);
      });
      for (const side of [-1, 1]) {
        const origin = sign.position.clone().add(new THREE.Vector3(
          sign.userData.signHalfWidthX * side * 0.7 / 0.95,
          sign.userData.signHalfHeight + 0.031,
          sign.userData.signHalfWidthZ * side * 0.7 / 0.95,
        ));
        const surface = new THREE.Raycaster(origin, up).intersectObjects(supports, false)
          .find((hit) => hit.face!.normal.y < 0)!;
        const above = origin.clone().setY(sign.position.y + 4);
        const top = new THREE.Raycaster(above, down).intersectObjects(rods, false)[0]!;
        if (!panelVisible) expect.soft(surface.point.y - (sign.position.y + 0.725)).toBeGreaterThan(0.75);
        expect.soft(top.point.y, `rod ${side} with panel ${panelVisible}`).toBeCloseTo(surface.point.y, 2);
      }
    }
  } finally { scene.dispose(); }
}, 60_000);
