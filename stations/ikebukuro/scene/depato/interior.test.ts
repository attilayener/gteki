// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { enuToRenderer } from "../../../../packages/geo/src/index.ts";
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import * as THREE from "three";
import { expect, it, vi } from "vitest";
import { loadShinjukuBundle } from "../../../shinjuku/data/bundle.ts";
import { depatoPreviewBundle, layouts as shinjukuLayouts } from "../../../shinjuku/scene/depato.ts";
import manifest from "../../gteki/station.json";
import graph from "../../gteki/graph.json";
import pois from "../../gteki/pois.json";
import tenants from "../../gteki/tenants.json";
import { sunshineBundle, sunshineLayouts } from "../sunshine.ts";
import { buildDepatoInterior } from "./interior.ts";
import { ikebukuroDepatoLayouts, previewBundle } from "./pilot.ts";
import { buildTobuInterior } from "./tobu-interior.ts";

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
      const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
      for (const layout of layouts) {
        const store = layout.input.store.id;
        const build = store === "tobu-ikebukuro" ? buildTobuInterior : buildDepatoInterior;
        const interior = build(ctx, layout);
        try {
          const { level, point: [x, z] } = layout.input.entrances[0]!;
          interior.setAvatar({ x, y: layout.height(level), z });
          expect(() => interior.update(camera), store).not.toThrow();
          expect(interior.root.userData.depato, `${store} finished building`).toBeDefined();
        } finally {
          interior.dispose();
        }
      }
    }
  } finally {
    vi.unstubAllGlobals();
  }
}, 30_000);
