// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import type { Edge, Node, Poi, Source, StationBundle } from "@gteki/schema";
import type { SceneContext, StationScene } from "@gteki/scene-api";
import type { Object3D, Vector3 } from "three";
import { cutRegions, disposePortalCuts, type CutRegion, type PortalCutResources } from "../../../apps/web/src/explorer/portalCut.ts";
import { depatoBundle, depatoLayout, readDepatoFloors, type DepatoInput, type DepatoLayout, type PlanPoint } from "../../ikebukuro/scene/depato/layout.ts";
import { buildDepatoInterior } from "../../ikebukuro/scene/depato/interior.ts";
import floorData from "../data/depato-floors.json";
import rollout from "../data/depato-rollout.json";
import { stableHypot } from "./stable-hypot.ts";

// PLATEAU roof parapets in renderer metres. The preview decks clear the parapet caps.
const isetanRoofs = new Map([["isetan-shinjuku-main", 32.22], ["isetan-shinjuku-mens", 39.32]]);
const fullStores = new Set(["takashimaya-shinjuku", "shinjuku-marui-main", "shinjuku-marui-annex"]);
const lumineStores = new Set(["lumine-1-shinjuku", "lumine-2-shinjuku", "lumine-est-shinjuku", "newoman-shinjuku"]);
const estTreatment: DepatoInput["floorTreatments"] = {
  "1F": {
    palette: { accent: "#8a4e48", band: "#dfc6bc", floor: "warm-grey" },
    display: "categories", finish: "retail-tile", directory: "framed", replaceStock: true,
    // The east door meets the cross-aisle between the café and the north fashion run.
    // The facing rows leave a 4.1 m clear aisle. Listing indices follow the sourced 1F directory.
    features: [
      { point: [158.4, -489.5], listing: 0, facing: 1, goods: ["#b9895c", "#e4cc9b", "#8d5942"] },
      { point: [158.4, -485], listing: 1, facing: 1, goods: ["#b76f73", "#c4ad70", "#a5a387"] },
      { point: [158.4, -480.5], listing: 2, facing: 1, goods: ["#694438", "#99765a", "#bf9b71"] },
      { point: [163.6, -494], listing: 3, facing: -1, goods: ["#777e91", "#c2a081", "#696451"] },
      { point: [158.4, -476], listing: 4, facing: 1, goods: ["#6f6b63", "#cebea6", "#9c7868"] },
      { point: [163.6, -467.6], listing: 5, facing: -1, goods: ["#a57f59", "#d1b38b", "#7a6455"] },
      { point: [163.6, -480.5], listing: 6, facing: -1, goods: ["#536580", "#9299a1", "#d6b699"] },
      { point: [163.6, -485], listing: 7, facing: -1, goods: ["#aa8567", "#c1ad83", "#77665b"] },
      { point: [163.6, -489.5], listing: 8, facing: -1, goods: ["#9c7059", "#647569", "#ba9b6f"] },
      { point: [163.6, -476], listing: 9, facing: -1, goods: ["#af7f96", "#dbc5bc", "#776180"] },
      { point: [158.4, -467.6], listing: 10, facing: 1, goods: ["#655c5a", "#6f7d90", "#987d65"] },
      { point: [158.4, -463.2], listing: 11, facing: 1, goods: ["#a56a48", "#cead75", "#5d6657"] },
    ],
    seating: [[165, -468.4], [165, -466.3]],
  },
};
const entrancePublishers = new Map([
  ["www.keionet.com", "株式会社京王百貨店"],
  ["www.lumine.ne.jp", "株式会社ルミネ"],
  ["www.newoman.jp", "株式会社ルミネ"],
  ["www.takashimaya.co.jp", "株式会社高島屋"],
  ["www.odakyu-dept.co.jp", "株式会社小田急百貨店"],
  ["www.mistore.jp", "株式会社三越伊勢丹ホールディングス"],
  ["www.0101.co.jp", "株式会社丸井"],
]);
const floorStores = readDepatoFloors(floorData);
const newomanPaletteB = typeof location !== "undefined" && new URLSearchParams(location.search).get("qaNewomanPalette") === "b";
const newomanTreatments: DepatoInput["floorTreatments"] = {
  "1F": {
    palette: {
      accent: newomanPaletteB ? "#526a65" : "#805f49",
      band: newomanPaletteB ? "#c7d6d0" : "#ddcbb7",
      floor: "dark-concrete",
    },
    display: "categories", finish: "retail-tile", directory: "framed", replaceStock: true,
    // The east door opens between the coffee counter and the stair approach.
    // The two gallery runs leave the south turn and the west stair bypass clear.
    features: [
      { point: [260.7, -194], facing: -1, listing: 0, display: "dining", goods: ["#ad7c53", "#d6ae7a", "#d7c0a3"] }, // PUPA
      { point: [253.2, -208], facing: 1, listing: 1, display: "food", goods: ["#a06f47", "#cc985d", "#d6b484"] }, // LE PAIN
      { point: [260.7, -188.8], facing: -1, listing: 2, display: "dining", goods: ["#a68b75", "#c0a79a", "#d9c9b8"] }, // LE CAFÉ
      { point: [253.2, -184.4], facing: 1, listing: 3, display: "food", goods: ["#768463", "#a0ac7b", "#b6a385"] }, // THE MATCHA TOKYO
      { point: [253.2, -203.4], facing: 1, listing: 4, display: "dining", goods: ["#b4c2c6", "#d7d0c4", "#9e806a"] }, // Blue Bottle Coffee
      { point: [237.3, -200], facing: 1, listing: 5, display: "food", goods: ["#a57554", "#b6a16f", "#b2a597"] }, // AKOMEYA TOKYO
      { point: [253.2, -189.2], facing: 1, listing: 6, display: "beauty" }, // LE LABO
      { point: [237.3, -190], facing: 1, listing: 7, goods: ["#6e8c83", "#a17f66", "#d8c5a8"] }, // CABaN
      { point: [253.2, -194.1], facing: 1, listing: 8, display: "beauty" }, // OFFICINE UNIVERSELLE BULY
      { point: [237.3, -195], facing: 1, listing: 9, display: "beauty" }, // Aēsop
      { point: [260.7, -180.2], facing: -1, listing: 10, goods: ["#a78f9c", "#ddd0c1", "#737d8b"] }, // BACCA
      { point: [237.3, -184.8], facing: 1, listing: 11, goods: ["#967760", "#a78d76", "#6c7a80"] }, // SUPER a MARKET
    ],
    seating: [[257.4, -202.4], [257.8, -195.4], [257.8, -191.3], [257.8, -187.1], [255.3, -178.1]],
  },
};
export const layouts = rollout.stores.map(row => {
  const store = floorStores.find(s => s.id === row.id)!;
  const roof = isetanRoofs.get(row.id);
  const fullStore = fullStores.has(row.id);
  const odakyuOrKeio = row.id === "odakyu-shinjuku" || row.id === "keio-shinjuku";
  const [doorX, doorZ] = row.entrance.point as PlanPoint;
  const [inwardX, inwardZ] = row.entrance.inward as PlanPoint;
  const street = row.entrance.elevation;
  const elevations: Record<string, number> = { "1F": street, ...(roof === undefined ? {} : { RF: roof }) };
  let floors = fullStore || odakyuOrKeio || roof !== undefined ? store.floors : store.floors.filter(f => f.level === "1F" || f.level === "B1");
  const paidListings: Record<string, number> = {};
  if (lumineStores.has(row.id)) {
    floors = store.floors.filter((f, i, rows) => rows.findIndex(other => other.level === f.level) === i);
    if (row.id === "newoman-shinjuku") {
      // The three station areas are directory entries on 2F, including the paid-side listing.
      floors = floors.map(f => {
        if (f.level !== "2F") return f;
        const sections = store.floors.filter(other => other.level === f.level);
        const paid = sections.find(section => section.label.en === "Inside ticket gates")!;
        paidListings[f.level] = paid.tenants.length;
        return { ...f,
          label: { ja: sections.map(s => s.label.ja).join(" / "), en: sections.map(s => s.label.en).join(" / ") },
          tenants: [...sections.filter(s => s !== paid), paid].flatMap(s =>
            s.tenants.map(tenant => ({ ...tenant, zone_text: tenant.zone_text ?? s.label.en }))),
        };
      });
      // Both mezzanine flights need headroom above their lower runs.
      elevations.M2 = elevations["1F"]! + 3.2;
      for (let n = 2; n <= 7; n++) elevations[`${n}F`] = elevations.M2 + 3.2 + (n - 2) * 4.5;
    }
    if (row.id === "lumine-1-shinjuku" || row.id === "lumine-est-shinjuku") elevations.R = elevations["1F"]! + 36;
  }
  // Allow headroom beneath stacked escalators at the authored mezzanines.
  const mezzanineRise = 3.2;
  if (row.id === "odakyu-shinjuku") {
    elevations.MB3 = street - 9 - mezzanineRise;
    elevations.B3 = elevations.MB3 - mezzanineRise;
    elevations.M2F = street + mezzanineRise;
    for (let n = 2; n <= 8; n++) elevations[`${n}F`] = street + 2 * mezzanineRise + (n - 2) * 4.5;
    elevations.RF = elevations["8F"]! + 4.5;
  } else if (row.id === "keio-shinjuku") {
    elevations.MB = street - mezzanineRise;
    elevations.B1 = elevations.MB - mezzanineRise;
    // Keep the 8F ceiling below the lowest PLATEAU roof surface at 32.96 m.
    for (let n = 2; n <= 8; n++) elevations[`${n}F`] = street + (n - 1) * 4.1;
    elevations.RF = street + 36;
  } else if (row.id === "shinjuku-marui-main") {
    // Fit the public floors below the PLATEAU roof deck.
    Object.assign(elevations, Object.fromEntries(store.floors
      .filter(f => f.order >= 2 && f.level !== "RF")
      .map(f => [f.level, row.entrance.elevation + (f.order - 1) * 4.25])), { RF: 34.4 });
  }
  const layout: DepatoLayout = depatoLayout({
    store: { ...store, floors },
    footprint: row.footprint as PlanPoint[],
    poiId: row.poiId,
    sourceId: row.sourceTile,
    elevations,
    circulation: row.circulation,
    paidListings,
    ...(row.id === "newoman-shinjuku" ? { floorTreatments: newomanTreatments } : {}),
    ...(row.id === "lumine-est-shinjuku" ? { floorTreatments: estTreatment } : {}),
    ...(fullStore ? { lift: [row.circulation.aisleX - 8, (row.circulation.from + row.circulation.to) / 2] as PlanPoint } : {}),
    entrances: [{ ...row.entrance, point: row.entrance.point as PlanPoint, inward: row.entrance.inward as PlanPoint }],
  });
  // Clear the entry and the cross-aisle joining it to the stair bypass.
  const insideX = doorX + 4 * inwardX;
  const crossAisleZ = doorZ + 4 * inwardZ;
  const bypassX = layout.aisleX - 4;
  const crossAisleLeft = Math.min(insideX, bypassX) - 0.9;
  const crossAisleRight = Math.max(insideX, bypassX) + 0.9;
  layout.counters = layout.counters.filter(([x, z]) => {
    if (layout.input.lift) {
      const [liftX, liftZ] = layout.input.lift;
      const atDirectory = Math.abs(x - (bypassX - 2)) < 1 &&
        [layout.stair.from - 2, layout.stair.to + 2].some(stop => Math.abs(z - stop) < 4);
      if (Math.abs(x - bypassX) < 1.25 ||
        atDirectory || (x > liftX - 1.8 && x < bypassX && Math.abs(z - liftZ) < 4)) return false;
    }
    const depth = (x - doorX) * inwardX + (z - doorZ) * inwardZ;
    const across = (z - doorZ) * inwardX - (x - doorX) * inwardZ;
    const entryWidth = row.id === "shinjuku-marui-main" ? 4 : 2;
    const onEntry = depth > 0 && depth < 8 && Math.abs(across) < entryWidth;
    const onCrossAisle = x > crossAisleLeft && x < crossAisleRight && Math.abs(z - crossAisleZ) < 2.4;
    return !onEntry && !onCrossAisle;
  });
  return layout;
});

function approachIds(row: typeof rollout.stores[number]) {
  const { waypoints, detachedDoorApproach } = row.streetApproach;
  return waypoints.map((_, i) => i < waypoints.length - 1 ? `depato-${row.id}-approach-${i}`
    : detachedDoorApproach ? `depato-${row.id}-modeled-end` : row.entrance.outsideNode);
}

export function depatoPreviewBundle(bundle: StationBundle): StationBundle {
  return rollout.stores.reduce((current, row, index) => {
    const exit = current.nodes.find(n => n.id === row.streetApproach.exitNode)!;
    const ids = approachIds(row);
    const streetNode = (id: string, [x, y, z]: number[]): Node => ({
      id, floorId: exit.floorId, position: { x: x!, y: -z!, z: y! },
      kind: "junction", inOut: "outside", sourceRefs: [],
    });
    const { waypoints, detachedDoorApproach } = row.streetApproach;
    const approach = waypoints.map((point, i) => streetNode(ids[i]!, point));
    const detached = detachedDoorApproach ? [streetNode(row.entrance.outsideNode, detachedDoorApproach)] : [];
    const route = [{ ...exit, position: { ...exit.position, z: exit.renderZ ?? exit.position.z } }, ...approach];
    const evidence = { sourceIds: [row.sourceTile], checkedDate: row.entrance.checkedAt.slice(0, 10),
      method: "Authored preview walk at modeled street grade, fitted to PLATEAU context" };
    const edges = approach.map((to, i): Edge => {
      const from = route[i]!;
      const a = from.position, b = to.position;
      return { id: `${from.id}__${to.id}`, from: from.id, to: to.id, direction: "both", mode: "walk",
        lengthM: stableHypot(b.x - a.x, b.y - a.y, b.z! - a.z!), geometry: [a, b],
        paid: false, crossesFareBoundary: false, wheelchair: null, steps: false, hours: null,
        closed: false, verification: "verified", geometryEvidence: evidence, accessEvidence: evidence };
    });
    const withInterior = depatoBundle({
      ...current, nodes: [...current.nodes, ...approach, ...detached], edges: [...current.edges, ...edges],
    }, layouts[index]!);
    const door = withInterior.nodes.find(n => n.id === `depato-${row.id}-1F-door0`)!;
    const streetEdgeCount = current.edges.length + edges.length;
    const url = row.entrance.source;
    const registered = current.sources.find(source => source.url === url || source.downloadUrls?.includes(url));
    const publisher = url ? entrancePublishers.get(new URL(url).hostname) : undefined;
    const title = `${layouts[index]!.input.store.name.ja} 1F 入口`;
    const entranceSource: Source | undefined = registered ?? (publisher ? {
      id: `depato-${row.id}-1f-entrance`, title, publisher, url,
      license: null, rights: "REFERENCE_ONLY", usage: "facts-only",
      decision: { url: "https://github.com/nurockplayer/gteki/issues/1596#issuecomment-7378799742", date: "2026-12-03" },
      attribution: `${publisher} — ${title} (public entrance fact only)`,
      modified: false, retrievedAt: null, datasetDate: evidence.checkedDate,
      notes: "Date of the public entrance observation recorded in the rollout.",
    } : undefined);
    const sources = entranceSource && !registered ? [...current.sources, entranceSource] : current.sources;
    const doorAccess = entranceSource?.datasetDate
      ? { sourceIds: [entranceSource.id], checkedDate: evidence.checkedDate, method: url } : null;
    const goal = detachedDoorApproach ? approach.at(-1)! : door;
    const dx = door.position.x - goal.position.x, dy = door.position.y - goal.position.y;
    const octant = (Math.round(Math.atan2(dx, dy) / (Math.PI / 4)) + 8) % 8;
    const distance = Math.round(stableHypot(dx, dy));
    const ja = ["北", "北東", "東", "南東", "南", "南西", "西", "北西"][octant];
    const en = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][octant];
    return { ...withInterior, sources, edges: withInterior.edges.map((edge, i): Edge => {
      if (i < streetEdgeCount) return edge;
      const accessEvidence = edge.from === row.entrance.outsideNode && edge.to === door.id ? doorAccess : null;
      return { ...edge, verification: accessEvidence ? "verified" : "geometry_only", accessEvidence,
        attributes: { ...edge.attributes, deferredScene: true } };
    }), pois: withInterior.pois.map((p): Poi => p.id === row.poiId
      ? { ...p, floorId: goal.floorId, displayPosition: { ...door.position, z: row.entrance.elevation + 1.3 },
        connectorNodeIds: [goal.id], ...(detachedDoorApproach ? { notes: [...p.notes ?? [],
          { at: "modeled_end", lang: "ja", text: `入口は${ja} 約${distance}m（未整備区間）` },
          { at: "modeled_end", lang: "en", text: `Entrance about ${distance} m ${en} (unmodeled section)` },
        ] } : {}) } : p) };
  }, bundle);
}

export function attachDepatoPreview(ctx: SceneContext, scene: StationScene): StationScene {
  const { THREE } = ctx;
  const resources: PortalCutResources = {
    geometries: [], materials: [], portalMeshes: new Map(), originals: new Map(), clippedMeshes: [], instances: [],
  };
  const pavementMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, visible: false });
  const facadeCuts = new Map<Object3D, CutRegion[]>();
  const facades = rollout.stores.map(row => scene.root.getObjectByName(`department-store:${row.buildingId}`)!);
  const pavement = rollout.stores.map((row, index) => {
    const exit = ctx.bundle.nodes.find(n => n.id === row.streetApproach.exitNode)!;
    const start = new THREE.Vector3(exit.position.x, exit.renderZ ?? exit.position.z!, -exit.position.y);
    const points = [start, ...row.streetApproach.waypoints.map(([x, y, z]) => new THREE.Vector3(x, y, z))];
    start.addScaledVector(start.clone().sub(points[1]!).setY(0).normalize(), 0.35);
    const end = points.at(-1)!;
    end.addScaledVector(end.clone().sub(points.at(-2)!).setY(0).normalize(), 0.35);
    const strip = points.map((point, i) => {
      // Bisect the turn so a long leg cannot flip the strip across a short one.
      const incoming = point.clone().sub(points[Math.max(i - 1, 0)]!).setY(0).normalize();
      const outgoing = points[Math.min(i + 1, points.length - 1)]!.clone().sub(point).setY(0).normalize();
      const direction = incoming.add(outgoing);
      const side = new THREE.Vector3(direction.z, 0, -direction.x).normalize().multiplyScalar(1.8);
      return [point.clone().add(side), point.clone().sub(side)] as const;
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(strip.slice(1).flatMap(([c, d], i) => {
      const [a, b] = strip[i]!;
      return [a, b, c, b, d, c].flatMap(p => p.toArray());
    }), 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, pavementMaterial);
    mesh.name = `depato-${row.id}-street-support`;
    mesh.userData.gteki_role = "walkable";
    const building = facades[index]!;
    const [x, z] = row.entrance.point, [nx, nz] = row.entrance.inward;
    const y = row.entrance.elevation;
    const across = (p: Vector3) => (p.x - x!) * -nz! + (p.z - z!) * nx!;
    const depth = (p: Vector3) => (p.x - x!) * nx! + (p.z - z!) * nz!;
    const region: CutRegion = {
      key: row, clip: null, accepts: normal => Math.abs(normal.y) < 0.1,
      bounds: new THREE.Box3(new THREE.Vector3(x! - 2.6, y - 0.08, z! - 2.6),
        new THREE.Vector3(x! + 2.6, y + 2.8, z! + 2.6)),
      planes: [
        p => 2 - across(p), p => 2 + across(p),
        p => 0.6 - depth(p), p => 0.6 + depth(p),
        p => p.y - y + 0.08,
        p => y + 2.8 - p.y,
      ],
    };
    const regions = facadeCuts.get(building) ?? [];
    regions.push(region);
    if (isetanRoofs.has(row.id) || row.id === "odakyu-shinjuku" || row.id === "keio-shinjuku") {
      const layout = layouts[index]!;
      const roofIndex = layout.floors.findIndex(floor => floor.category === "rooftop");
      const roof = layout.floors[roofIndex]!;
      const lower = layout.floors[roofIndex - 1]!;
      const { x: aisle, from, to, width } = layout.stair;
      // The desktop and phone follow cameras trail either flight beyond the well ends.
      const min = new THREE.Vector3(aisle - width / 2, layout.height(lower.level) - 1, from - 3.8);
      const max = new THREE.Vector3(aisle + width / 2, layout.height(roof.level) + 3, to + 3.8);
      regions.push({
        key: roof, clip: null, accepts: normal => Math.abs(normal.y) > 0.5,
        bounds: new THREE.Box3(min, max),
        planes: [
          p => p.x - min.x, p => max.x - p.x,
          p => p.y - min.y, p => max.y - p.y,
          p => p.z - min.z, p => max.z - p.z,
        ],
      });
    }
    if (row.id === "shinjuku-marui-main") {
      regions.push({
        key: {}, clip: null, accepts: () => true,
        bounds: new THREE.Box3(new THREE.Vector3(x! - 20, y, z! - 20), new THREE.Vector3(x! + 20, y + 5, z! + 20)),
        planes: [p => 14 - across(p), p => 14 + across(p), p => depth(p) - 0.2,
          p => 16 - depth(p), p => p.y - y, p => y + 5 - p.y],
      });
    }
    facadeCuts.set(building, regions);
    return mesh;
  });
  for (const [building, regions] of facadeCuts) cutRegions(building, regions, resources);
  scene.root.add(...pavement);
  // The NEWoMan well already has guards. A generated cross-rail closes the stacked mezzanine flights.
  scene.root.userData.modelledStairwellRailEdges = ctx.bundle.edges
    .filter(e => e.mode === "escalator" && e.id.startsWith("depato-newoman-shinjuku-"))
    .map(e => e.id);

  const interiors = new Map<number, ReturnType<typeof buildDepatoInterior>>();
  const pending = new Set(layouts.keys());
  // Open the view through the door at the kit's own approach range.
  const previewRange = 40;
  let avatar: { x: number; y: number; z: number } | null = null;
  let disposed = false;
  async function mount(i: number) {
    const layout = layouts[i]!;
    await document.fonts.load('600 32px "GTEki Sign JP"', [
      layout.input.store.name.ja, layout.input.store.name.en,
      ...layout.floors.flatMap(f => [f.label.ja, f.label.en, ...f.tenants.flatMap(t => [t.ja, t.en])]),
    ].join(""));
    if (disposed) return;
    const interior = buildDepatoInterior(ctx, layout, scene.generatedMeshEnvMap);
    interior.setAvatar(avatar);
    interiors.set(i, interior);
    scene.root.add(interior.root, interior.connectorRoot);
    interior.root.updateWorldMatrix(true, true);
    interior.connectorRoot.updateWorldMatrix(true, true);
    ctx.mountChunk?.(interior);
  }
  return {
    ...scene,
    walkable: [...scene.walkable, ...pavement],
    insideIllustrativeInterior(position) {
      for (const interior of interiors.values()) if (interior.occupies(position)) return true;
      return false;
    },
    approach(position) {
      scene.approach?.(position);
      for (const i of pending) {
        const { point: [x, z], elevation } = rollout.stores[i]!.entrance;
        if (stableHypot(position.x - x!, position.y - elevation, position.z - z!) >= previewRange) continue;
        pending.delete(i);
        void mount(i);
      }
    },
    setCameraFocus(...args) {
      scene.setCameraFocus?.(...args);
      avatar = args[3] ?? null;
      interiors.forEach(i => i.setAvatar(avatar));
    },
    update(dt, elapsed, camera) {
      scene.update?.(dt, elapsed, camera);
      if (!camera || !interiors.size) return;
      const p = avatar ?? camera.position;
      const distances = layouts.map((l, n) => {
        if (!interiors.has(n)) return Infinity;
        const facade = fullStores.has(l.input.store.id) || lumineStores.has(l.input.store.id) ? facades[n] : null;
        const top = facade || isetanRoofs.has(l.input.store.id) || l.input.store.id === "odakyu-shinjuku" || l.input.store.id === "keio-shinjuku" ? l.floors.at(-1)!.level : "1F";
        const inside = l.contains([p.x, p.z]) && p.y >= Math.min(l.height("B1"), l.height(l.floors[0]!.level)) - 1 && p.y <= l.height(top) + 4;
        // Some LOD2 roof/setback faces cross the illustrative upper-floor plates.
        if (facade && !lumineStores.has(l.input.store.id)) facade.visible = !inside || p.y < l.height("1F") + 2;
        return inside ? 0 : stableHypot(p.x - l.input.entrances[0]!.point[0], p.y - l.height("1F"), p.z - l.input.entrances[0]!.point[1]);
      });
      const active = distances.indexOf(Math.min(...distances));
      layouts.forEach((l, n) => {
        if (lumineStores.has(l.input.store.id)) {
          facades[n]!.visible = n !== active || distances[n] !== 0 || p.y <= l.height("1F") + 0.5;
        }
      });
      // Keep the detail loaded for the approach and release it after leaving the storefront.
      interiors.forEach((i, n) => { if (n !== active || distances[n]! >= previewRange) i.update(camera, dt, elapsed, false); });
      if (distances[active]! < previewRange) interiors.get(active)!.update(camera, dt, elapsed);
    },
    dispose() {
      disposed = true;
      disposePortalCuts(resources);
      interiors.forEach(i => i.dispose());
      pavement.forEach(mesh => mesh.geometry.dispose());
      pavementMaterial.dispose();
      scene.dispose();
    },
  };
}
