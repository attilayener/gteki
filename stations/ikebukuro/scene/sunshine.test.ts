import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parseStationFiles } from "@gteki/schema";
import { createRouter } from "../../../packages/navigation/src/index.ts";
import { createSearchIndex } from "../../../packages/search/src/index.ts";
import { previewBundle } from "../gteki/scene.ts";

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
