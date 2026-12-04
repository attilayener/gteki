import { readFileSync } from "node:fs";
import * as THREE from "three";
import { expect, it, vi } from "vitest";
import type { SceneContext } from "@gteki/scene-api";
import { parseStationFiles } from "@gteki/schema";
import { createRouter, routePolyline } from "../../../packages/navigation/src/index.ts";
import { createSearchIndex } from "../../../packages/search/src/index.ts";
import { buildScene, previewBundle } from "../gteki/scene.ts";
import { buildDepatoInterior } from "./depato/interior.ts";
import * as sunshine from "./sunshine.ts";

it("routes both Fountain Plaza names from East Exit 35 to the Alpa B1 audience floor in next preview only", async () => {
  const read = (file: string): unknown => JSON.parse(readFileSync(new URL(`../gteki/${file}.json`, import.meta.url), "utf8"));
  const parsed = parseStationFiles(read("station"), read("graph"), read("pois"));
  if (!parsed.ok) throw new Error("Ikebukuro bundle failed to parse");
  const preview = await previewBundle(parsed.bundle);
  const search = createSearchIndex(preview);
  const router = createRouter(preview);
  for (const query of ["噴水広場", "Fountain Plaza"]) {
    const hit = search.search(query)[0];
    expect(hit?.poi.id).toBe("sunshine-city-fountain-plaza");
    const route = router.route(["x35"], hit!.poi.connectorNodeIds);
    if (!route.ok) throw new Error(route.message);
    const arrival = preview.nodes.find(node => node.id === route.nodeIds.at(-1));
    expect(arrival).toMatchObject({
      id: expect.stringMatching(/^depato-sunshine-city-alpa-B1-/),
      floorId: "depato-sunshine-city-alpa-B1-floor",
    });
  }
  expect(parsed.bundle.pois.some(poi => poi.id === "sunshine-city-fountain-plaza")).toBe(false);
});

it("guides the Plaza visitor to the observatory lift on B1 while default Sunshine search still ends at Exit 35", async () => {
  const read = (file: string): unknown => JSON.parse(readFileSync(new URL(`../gteki/${file}.json`, import.meta.url), "utf8"));
  const parsed = parseStationFiles(read("station"), read("graph"), read("pois"));
  if (!parsed.ok) throw new Error("Ikebukuro bundle failed to parse");

  const hit = createSearchIndex(parsed.bundle).search("Sunshine City")[0];
  expect(hit?.poi.id).toBe("landmark-sunshine-city");
  const defaultRoute = createRouter(parsed.bundle).route(["c_g2"], hit!.poi.connectorNodeIds);
  expect(defaultRoute.ok && defaultRoute.nodeIds.at(-1)).toBe("x35");

  const preview = await previewBundle(parsed.bundle);
  const plaza = preview.pois.find(poi => poi.id === "sunshine-city-fountain-plaza")!;
  const route = createRouter(preview).route(plaza.connectorNodeIds, ["depato-sunshine-city-60-B1-lift-7"]);
  if (!route.ok) throw new Error(route.message);
  expect(route.nodeIds).toContain("depato-sunshine-city-alpa-B1-odori-east");
  expect(route.nodeIds.at(-1)).toBe("depato-sunshine-city-60-B1-lift-7");
  expect(route.nodeIds.every(id => /-B1-/.test(id))).toBe(true);
  expect(routePolyline(preview, route).at(-1)).toMatchObject({ x: 602, y: -19.4, z: 27.1 });
});

it("loads the visible B1 tower shell on the first frame at the observatory lift", async () => {
  const read = (file: string): unknown => JSON.parse(readFileSync(new URL(`../gteki/${file}.json`, import.meta.url), "utf8"));
  const parsed = parseStationFiles(read("station"), read("graph"), read("pois"), read("tenants"));
  if (!parsed.ok) throw new Error("Ikebukuro bundle failed to parse");
  const bundle = await previewBundle(parsed.bundle);
  const ctx = {
    THREE, bundle, previewNext: true, quality: "low",
    enuToRenderer: p => [p.x, p.z, -p.y],
  } satisfies Partial<SceneContext>;
  const tower = sunshine.sunshineLayouts()[0]!;
  const interior = buildDepatoInterior(ctx as SceneContext, tower, undefined);
  const buildSunshine = vi.spyOn(sunshine, "buildSunshineScene").mockImplementation(async (_ctx, _base, stores) => {
    stores.push(interior);
    return { root: interior.root, walkable: interior.walkable, dispose: interior.dispose };
  });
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
    const scene = await buildScene(ctx as SceneContext);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(601.93, 27.448, 16.76);
    scene.setCameraFocus?.(null, null, null, new THREE.Vector3(150, 32, 0));
    scene.approach?.(new THREE.Vector3(602, 27.121, 17.92));
    scene.update?.(0, 0, camera);
    const shell = scene.root.getObjectByName("retail-shell-B1") as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | undefined;
    expect(shell?.parent?.visible).toBe(true);
    expect(shell?.material.vertexColors).toBe(true);
    expect(shell?.material.fog).toBe(false);
  } finally {
    interior.dispose();
    buildSunshine.mockRestore();
    vi.unstubAllGlobals();
  }
});
