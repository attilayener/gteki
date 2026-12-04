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

function checkDirectories(check: (frame: THREE.Box3, interior: ReturnType<typeof buildDepatoInterior>,
  routes: THREE.Line3[], label: string) => void) {
  const ik = parseStationFiles(manifest, graph, pois, tenants);
  if (!ik.ok) throw new Error("Ikebukuro station files failed validation");
  const sunshine = sunshineLayouts();
  const previews = [
    { bundle: depatoPreviewBundle(loadShinjukuBundle().bundle), layouts: shinjukuLayouts },
    { bundle: sunshineBundle(previewBundle(ik.bundle)), layouts: [...ikebukuroDepatoLayouts(), ...sunshine] },
  ];
  const camera = new THREE.PerspectiveCamera();
  for (const { bundle, layouts } of previews) for (const plan of layouts) {
    const store = plan.input.store.id;
    const tobu = store === "tobu-ikebukuro";
    const ctx = { THREE, bundle, enuToRenderer, quality: "low" } as SceneContext;
    const interior = tobu ? buildTobuInterior(ctx, plan) : buildDepatoInterior(ctx, plan, undefined, sunshine.find(s => s === plan)?.plaza);
    try {
      const { level, point: [x, z] } = plan.input.entrances[0]!;
      interior.setAvatar({ x, y: plan.height(level), z });
      interior.update(camera);
      const floors = new Map(bundle.nodes.map(node => [node.id, node.floorId]));
      for (const floor of plan.floors) {
        const y = plan.height(floor.level);
        const floorId = `depato-${store}-${floor.level}-floor`;
        const routes = bundle.edges.filter(edge => edge.mode === "walk" &&
          (floors.get(edge.from) === floorId || floors.get(edge.to) === floorId)).flatMap(edge =>
          edge.geometry.slice(1).map((b, i) => {
            const a = edge.geometry[i]!;
            return new THREE.Line3(new THREE.Vector3(a.x, y + 1, -a.y), new THREE.Vector3(b.x, y + 1, -b.y));
          }));
        const frames: THREE.Box3[] = [];
        interior.root.traverse(object => {
          if (!(object instanceof THREE.Mesh) || object instanceof THREE.InstancedMesh) return;
          const position = object.geometry.getAttribute("position");
          if (object.geometry.index || position.count % 36 !== 0) return;
          // The frames are merged, non-indexed box meshes with 36 vertices per box.
          for (let i = 0; i < position.count; i += 36) {
            if (Math.abs(position.getY(i) - y - (tobu ? 2.3 + 0.475 * Math.min(1, 2 / plan.floors.length) + 0.0375 : 1.96)) > 0.001) continue;
            const frame = new THREE.Box3();
            for (let j = i; j < i + 36; j++) frame.expandByPoint(new THREE.Vector3().fromBufferAttribute(position, j));
            const size = frame.getSize(new THREE.Vector3());
            if (Math.abs(size.y - (tobu ? 0.075 : 1.96)) > 0.001 ||
                Math.abs(Math.hypot(size.x, size.z) - Math.hypot(1.56, 0.085)) > 0.09) continue;
            if (tobu) frame.min.y = y;
            frames.push(frame);
          }
        });
        expect(frames.length, floorId).toBeGreaterThan(0);
        for (const frame of frames) check(frame, interior, routes, floorId);
      }
    } finally {
      interior.dispose();
    }
  }
}

it("matches the directory colliders to their rendered frames", () => {
  checkDirectories((frame, interior, _, floor) => {
    const center = frame.getCenter(new THREE.Vector3());
    const colliders = interior.colliders.map(mesh => new THREE.Box3().setFromObject(mesh));
    const collider = colliders.find(box => box.containsPoint(center) &&
      box.getSize(new THREE.Vector3()).distanceTo(frame.getSize(new THREE.Vector3())) < 0.1);
    expect(collider, floor).toBeDefined();
    expect(collider!.min.distanceTo(frame.min), floor).toBeLessThan(0.1);
    expect(collider!.max.distanceTo(frame.max), floor).toBeLessThan(0.1);
    expect(colliders.some(box => box !== collider && Math.abs(box.max.y - box.min.y - 0.95) < 0.001 &&
      box.intersectsBox(frame)), floor).toBe(false);
  });
}, 30_000);

it("keeps generated walk links clear of directory frames", () => {
  checkDirectories((frame, _, routes, floor) => {
    const walkerSpace = frame.clone().expandByScalar(0.3);
    const ray = new THREE.Ray(), hit = new THREE.Vector3();
    const blocked = routes.some(({ start, end }) => walkerSpace.containsPoint(start) ||
      (ray.set(start, end.clone().sub(start).normalize()).intersectBox(walkerSpace, hit) !== null &&
        start.distanceToSquared(hit) <= start.distanceToSquared(end)));
    expect(blocked, floor).toBe(false);
  });
}, 30_000);
