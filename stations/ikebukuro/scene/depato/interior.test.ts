// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { enuToRenderer } from "../../../../packages/geo/src/index.ts";
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import * as THREE from "three";
import { expect, it, vi } from "vitest";
import * as portalCut from "../../../../apps/web/src/explorer/portalCut.ts";
import { loadShinjukuBundle } from "../../../shinjuku/data/bundle.ts";
import { depatoPreviewBundle, layouts as shinjukuLayouts } from "../../../shinjuku/scene/depato.ts";
import manifest from "../../gteki/station.json";
import graph from "../../gteki/graph.json";
import pois from "../../gteki/pois.json";
import tenants from "../../gteki/tenants.json";
import { sunshineBundle, sunshineLayouts } from "../sunshine.ts";
import { buildDepatoInterior } from "./interior.ts";
import { buildPilotScene, ikebukuroDepatoLayouts, previewBundle } from "./pilot.ts";
import { buildTobuInterior } from "./tobu-interior.ts";

it("keeps the Northeast B1 station passage and shopfronts outside the PARCO rollout cut", async () => {
  const ik = parseStationFiles(manifest, graph, pois, tenants);
  if (!ik.ok) throw new Error("Ikebukuro station files failed validation");
  const ctx = { THREE, bundle: previewBundle(ik.bundle), enuToRenderer, quality: "low" } as SceneContext;

  // Capture the station shell cuts before the hook builds the store interiors.
  const captured = new Error("Station shell cut regions captured");
  const cut = vi.spyOn(portalCut, "cutRegions").mockImplementationOnce(() => { throw captured; });
  try {
    const base = () => ({ root: new THREE.Group(), walkable: [], dispose() {} });
    await expect(buildPilotScene(ctx, base, [])).rejects.toBe(captured);
    const [, regions] = cut.mock.calls[0]!;
    const isCut = (point: THREE.Vector3) => regions.some(region =>
      region.bounds.containsPoint(point) && region.planes.every(plane => plane(point) >= 0));

    expect(isCut(new THREE.Vector3(89, 28.45, -119)), "PARCO B1 store interior").toBe(true);
    // Renderer-space samples from the guide edge, bay captures, and wall ray beneath the exit sign.
    const passage = {
      "passage floor by the deli": new THREE.Vector3(77.14, 28.45, -114.34),
      "guide path midpoint": new THREE.Vector3(80.75, 28.45, -111.75),
      "deli shopfront": new THREE.Vector3(74.83, 30.03, -108.97),
      "Wagashi shopfront": new THREE.Vector3(80.79, 30.03, -106.38),
      "passage wall beneath the exit sign": new THREE.Vector3(71.473, 30.249, -110.921),
    };
    expect(Object.entries(passage).filter(([, point]) => isCut(point)).map(([name]) => name)).toEqual([]);
  } finally {
    cut.mockRestore();
  }
});

it("builds tenant board atlases for every department-store preview", () => {
  const ik = parseStationFiles(manifest, graph, pois, tenants);
  if (!ik.ok) throw new Error("Ikebukuro station files failed validation");
  const previews = [
    { bundle: depatoPreviewBundle(loadShinjukuBundle().bundle), layouts: shinjukuLayouts },
    { bundle: sunshineBundle(previewBundle(ik.bundle)), layouts: [...ikebukuroDepatoLayouts(), ...sunshineLayouts()] },
  ];

  // Node has no canvas. Use full-em glyph widths to exercise the real packers conservatively.
  vi.stubGlobal("document", {
    createElement: () => ({
      getContext: () => ({
        font: "",
        measureText(text: string) { return { width: text.length * Number(this.font.match(/([\d.]+)px/)![1]) }; },
        fillRect() {},
        fillText() {},
      }),
    }),
  });
  try {
    const camera = new THREE.PerspectiveCamera();
    for (const { bundle, layouts } of previews) {
      for (const layout of layouts) {
        const store = layout.input.store.id;
        const ctx = { THREE, bundle, enuToRenderer, quality: store === "tobu-ikebukuro" ? "high" : "low" } as SceneContext;
        const build = store === "tobu-ikebukuro" ? buildTobuInterior : buildDepatoInterior;
        const interior = build(ctx, layout, store === "tobu-ikebukuro" ? new THREE.Texture() : undefined);
        try {
          const { level, point: [x, z] } = layout.input.entrances[0]!;
          interior.setAvatar({ x, y: layout.height(level), z });
          expect(() => interior.update(camera), store).not.toThrow();
          expect(interior.root.userData.depato, `${store} finished building`).toBeDefined();
          if (store === "tobu-ikebukuro") {
            const matrix = new THREE.Matrix4();
            const shoppers: THREE.Vector3[] = [];
            interior.root.traverse(object => {
              if (object.name !== "crowd_low") return;
              const mesh = object as THREE.InstancedMesh;
              for (let i = 0; i < mesh.count; i++) {
                mesh.getMatrixAt(i, matrix);
                shoppers.push(new THREE.Vector3().setFromMatrixPosition(matrix));
              }
            });
            expect(shoppers.length).toBeGreaterThan(1);
            const smallestGap = Math.min(...shoppers.flatMap((a, i) => shoppers.slice(i + 1).map(b => a.distanceTo(b))));
            expect(smallestGap).toBeGreaterThanOrEqual(0.5);
          }
        } finally {
          interior.dispose();
        }
      }
    }
  } finally {
    vi.unstubAllGlobals();
  }
}, 30_000);
