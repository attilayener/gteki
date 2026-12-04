import type { BuildScene, SceneContext } from "@gteki/scene-api";
import type { Edge, Poi, StationBundle } from "@gteki/schema";
import { cutRegions, disposePortalCuts, type CutRegion, type PortalCutResources } from "../../../../apps/web/src/explorer/portalCut.ts";
import footprintData from "../../data/depato-footprint.json";
import floorData from "../../data/depato-floors.json";
import rolloutData from "../../data/depato-rollout.json";
import { depatoBundle, depatoLayout, readDepatoFloors, type DepatoInput, type PlanPoint } from "./layout.ts";
import { buildDepatoInterior } from "./interior.ts";
import { removeLandmarkContext } from "../landmarks.ts";
import { buildTobuInterior } from "./tobu-interior.ts";

// PLATEAU context low GLB, ctx_bldg_t01_00: southern store wing of the connected
// station building, clipped at z=70/180 and x=0 (authored internal partitions).
// Source vertices are unchanged; this is a footprint, not a copied store floor plan.
const footprint = footprintData.footprint as PlanPoint[];
const floorStores = readDepatoFloors(floorData);
const store = floorStores.find(s => s.id === "seibu-ikebukuro")!;
const esola = rolloutData.stores.find(row => row.id === "esola-ikebukuro")!;
const esolaApproach = esola.streetApproach!;
const tobuId = "tobu-ikebukuro";
const upperBank = { transfer: "8F", x: -70, from: -142, to: -130 };
const towerPlate: PlanPoint[] = [[-78, -145], [-51, -145], [-52, -118], [-78, -118]];
const lift = {
  x: -75.5, z: -120.5, entrance: "1F", destinations: ["11F", "12F", "13F", "14F", "15F"],
  source: "https://www.tobu-dept.jp/ikebukuro/event/detail/8830",
};
// Street waypoints from the Exit 18 stair top around the northwest corner to the existing retail apron.
const tobuApproach = [
  [-108, -155, 33.14], [-120, -150, 33.09], [-125, -122, 32.98],
  [-126, -81, 32.8], [-125, -49, 32.68],
];
// Keep the accepted 1F stagger and 2.8 m side aisles. Numbers identify listings on this floor.
const seibuRetailRows = [
  { z: 113.5, start: 23.85, bays: [[9], [10, 3.9, 2.1], [4, 4.9], [8]] },
  { z: 120, start: 19.95, bays: [[0], [1], [null], [3, 4.9], [2], [7, 4.9]] },
  { z: 126.75, start: 31.65, bays: [[5], [6], [12, 4.9]] },
  { z: 133.25, start: 23.85, bays: [[11], [13]] },
] as const;

const plan = () => depatoLayout({
  store: { ...store, floors: store.floors.filter((f,i,all) => ["B2", "B1", "1F"].includes(f.level) && all.findIndex(other => other.level === f.level) === i) },
  footprint, elevations: { "1F": 32.2 },
  poiId: "shop-ikb-seibu-honten", sourceId: "sogo-seibu-ikebukuro-floorguide-2026-10",
  floorTreatments: {
    B1: {
      display: "showcases", finish: "food-hall", directory: "framed",
      features: [
        { point: [24.6055, 131], listing: 57, goods: ["#633b2b", "#875238", "#a36c4d"] },
        { point: [29.2055, 131], listing: 62, goods: ["#b96d27", "#d69643", "#ebb760"] },
        { point: [24.6055, 138], listing: 66, goods: ["#567148", "#769454", "#a5b474"] },
        { point: [29.2055, 138], listing: 72, goods: ["#974964", "#c16a87", "#de99ad"] },
      ],
      wallMarker: [26.9055, 167.03],
    },
    "1F": {
      display: "categories", finish: "retail-tile", replaceStock: true,
      features: seibuRetailRows.flatMap(({ z, start, bays }) => {
        let x: number = start;
        return bays.flatMap(([listing, spacing = 3.9, stagger = 0]) => {
          const point: PlanPoint = [x, z + stagger];
          const facing = x < 25.8 ? 1 : -1;
          x += spacing;
          return listing === null ? [] : [{ point, listing, facing }];
        });
      }),
    },
  },
  entrances: [{ level: "B1", point: [15,70], outsideNode: "sp_e" }, { level: "1F", point: [49.365,122.5], outsideNode: "depato-seibu-street" }],
});

// 2026-11-25 JST. The official 1F guide shows street access. Fit the door to the
// west PLATEAU wall of the Metropolitan Plaza feature (bldg_fb241b42-14ae-4785-bb97-134d2714d3a3).
// The north, east and south sides of this preview hall are authored partitions.
// https://www.lumine.ne.jp/uploads/pdfs/lumine/000064/000064/261101.pdf
const lumineStore = floorStores.find(s => s.id === "lumine-ikebukuro")!;
const lumineExit = "x15";
const lumineStreet = "depato-lumine-street";
const lumineDoor: PlanPoint = [-215.242, 92];
const lumineInward: PlanPoint = [0.923, 0.385];
const lumineY = 31.85;
const lumineApron: PlanPoint = [lumineDoor[0] - 7 * lumineInward[0], lumineDoor[1] - 7 * lumineInward[1]];
const lumineWaypoints = [
  [-120, 32.98, -131], [-140, 32.92, -121], [-167, 32.82, -121], [-183, 32.75, -118],
  [-185, 32.70, -106], [-185, 32.66, -81], [-183, 32.68, -53], [-184, 32.68, -29],
  [-186, 32.60, -5], [-192, 32.59, 15], [-199, 32.46, 30], [-205, 32.23, 43],
  [-211, 32.02, 55], [-216, 31.74, 69], [-222, 31.61, 82],
] as const;
const lumineApproachIds = lumineWaypoints.map((_, i) => `depato-lumine-approach-${i}`);
const lumineTreatment = {
  palette: { accent: "#285a83", band: "#adcbe4", floor: "taupe" },
  display: "categories", finish: "retail-tile", directory: "framed", replaceStock: true,
} as const;
const luminePlan = () => depatoLayout({
  store: { ...lumineStore, floors: lumineStore.floors.filter(f => f.level === "B1" || f.level === "1F") },
  footprint: [
    [-211.49, 83], [-216.401, 94.78], [-213.309, 96.026], [-214.716, 98.638],
    [-211.754, 99.785], [-213.071, 102.627], [-209.799, 103.983], [-212.71, 111.477],
    [-209.828, 112.754], [-210.35, 114], [-170, 114], [-170, 83],
  ],
  poiId: "shop-ikb-lumine", sourceId: "lumine-ikebukuro-floorguide-2026-10",
  elevations: { "1F": lumineY },
  circulation: { aisleX: -190, from: 96, to: 108 },
  entrances: [{ level: "1F", point: lumineDoor, outsideNode: lumineStreet, inward: lumineInward }],
  floorTreatments: {
    B1: {
      ...lumineTreatment,
      // Facing runs on either side of the public escalator and its bypass.
      features: [
        { point: [-207, 88], listing: 0, facing: 1, goods: ["#abb5c0", "#ead9c4", "#776f90"] },
        { point: [-207, 92.4], listing: 1, facing: 1, goods: ["#bc998d", "#dde2cd", "#585f72"] },
        { point: [-207, 96.8], listing: 2, facing: 1, goods: ["#615c6b", "#ddcfbc", "#a58b71"] },
        { point: [-207, 101.2], listing: 3, facing: 1, goods: ["#c184a0", "#eadae4", "#a996c5"] },
        { point: [-200, 88], listing: 4, facing: -1, goods: ["#9f825b", "#dbd6c0", "#747d5c"] },
        { point: [-200, 92.4], listing: 5, facing: -1, goods: ["#dce7e6", "#e8e4db", "#aaa5ac"] },
        { point: [-200, 96.8], listing: 6, facing: -1, goods: ["#cdbc9e", "#ded6c4", "#71543e"] },
        { point: [-200, 101.2], listing: 7, facing: -1, goods: ["#8fa18c", "#c58970", "#d6b47c"] },
        { point: [-200, 105.6], listing: 8, facing: -1, goods: ["#d8c2a2", "#9c6d48", "#e5ddcb"] },
        { point: [-181, 88], listing: 9, facing: 1 },
        { point: [-181, 92.4], listing: 10, facing: 1, goods: ["#aad1dc", "#e9d0b8", "#e0adbb"] },
        { point: [-181, 96.8], listing: 11, facing: 1, goods: ["#a16b46", "#744933", "#b78543"] },
        { point: [-181, 101.2], listing: 12, facing: 1, goods: ["#bb9b82", "#f0e1ce", "#8b695e"] },
        { point: [-174, 88], listing: 13, facing: -1, goods: ["#c7ac66", "#b8bdc1", "#9c805d"] },
        { point: [-174, 92.4], listing: 14, facing: -1, goods: ["#6f7c60", "#ba8e75", "#c3a6bd"] },
        { point: [-174, 96.8], listing: 15, facing: -1, goods: ["#d49ca9", "#5e5062", "#c7a066"] },
        { point: [-174, 101.2], listing: 16, facing: -1, goods: ["#dab879", "#c8a8c2", "#94b0a2"] },
        { point: [-181, 105.6], listing: 17, facing: -1, goods: ["#d2a36e", "#c48099", "#ddd1a9"] },
      ],
      tables: [[-203.4, 107], [-177.5, 109.5]],
      racks: [[-204.8, 110.3], [-176, 104.8]],
    },
    "1F": {
      ...lumineTreatment,
      // Two facing runs leave the west-door crosswalk and the stair approach open.
      features: [
        { point: [-197.8, 87], listing: 0, facing: -1, goods: ["#c89655", "#ddae68", "#e9c786"] }, // gelato pique cafe creperie
        { point: [-205, 87], listing: 1, facing: 1, goods: ["#f4ece1", "#704735", "#b37b51"] }, // TULLY’S COFFEE
        { point: [-197.8, 96.7], listing: 2, facing: -1, goods: ["#e2b07f", "#ead6b0", "#bd6d76"] }, // HARBS
        { point: [-205, 96.7], listing: 3, facing: 1 }, // IL BISONTE
        { point: [-197.8, 101.1], listing: 4, facing: -1, goods: ["#c8ae97", "#ebe0cf", "#a78475"] }, // Mila Owen
        { point: [-205, 101.1], listing: 5, facing: 1, goods: ["#284054", "#4d6574", "#b0b6bd"] }, // TOMORROWLAND
        { point: [-197.8, 105.5], listing: 6, facing: -1, goods: ["#dde4b4", "#956b3f", "#8b4c49"] }, // BEAMS
        { point: [-205, 105.5], listing: 7, facing: 1, goods: ["#e8c779", "#c1c5ca", "#c99079"] }, // ete
      ],
      seating: [[-203.35, 85.55], [-203.35, 88.15], [-199.45, 85.55], [-199.45, 88.15]],
      tables: [[-199.4, 109.6], [-204, 109.6], [-176, 98.5]],
      racks: [[-197.5, 111.7], [-205.5, 111.7], [-179, 94.5], [-179, 103]],
    },
  },
});

// Store palettes and arrival displays are illustrative.
const pparcoTreatment = {
  palette: { accent: "#513567", band: "#c4afd7", floor: "warm-grey" },
  display: "categories", finish: "retail-tile", directory: "framed", replaceStock: true,
} as const;
const pparcoBasementRacks: PlanPoint[] = [
  [79.5, -205.4], [80.8, -215.2], [82.1, -219.1], [85.9, -217.2], [91.9, -207.6], [92, -217.8],
];

const rolloutPlans = () => rolloutData.stores.map(row => {
  const store = floorStores.find(s => s.id === row.id)!;
  const footprint = row.footprint as PlanPoint[];
  const tobu = row.id === tobuId;
  const parco = row.id === "ikebukuro-parco";
  const layout = depatoLayout({ ...row, footprint,
    entrances: row.entrances.map(e=>({ ...e, point: e.point as PlanPoint, inward: e.inward as PlanPoint })),
    ...(tobu ? { upperBank, tobuLift: lift, floorFootprint: (level: string) => Number.parseInt(level) >= 9 ? towerPlate : footprint } : {}),
    ...(parco ? { palette: { accent: "#34363d", band: "#fcfcfc", floor: "concrete" } satisfies DepatoInput["palette"], floorTreatments: {
      B2: {
        display: "categories", finish: "retail-tile", directory: "framed", replaceStock: true,
        // The two sweets cases share a frontage opposite the escalator landing.
        features: [
          { point: [82.5, -120.2], listing: 0 }, // ちいかわらんど
          { point: [82.5, -116.2], listing: 2, goods: ["#ab2938", "#d84349", "#e86862"] }, // POMME d 'AMOUR TOKYO
          { point: [82.5, -112.2], listing: 6, goods: ["#dd8a9c", "#d9a66e", "#e3bdca"] }, // Sylvanian Morino Kitchen
          { point: [82.5, -108.2], listing: 1 }, // CAPCOM STORE IKEBUKURO
          { point: [96, -118], listing: 3 }, // JUMP SHOP
          { point: [96, -113.8], listing: 4 }, // ULTRAMAN STORE
          { point: [96, -109.6], listing: 5 }, // AINZ＆TULPE
        ],
      },
      B1: {
        display: "categories", finish: "retail-tile", directory: "framed",
        // First sight from the station door. The two wider bays leave the public passage between them.
        features: [
          { point: [77.2, -108.1], listing: 1, facing: -1 }, // SNIDEL
          { point: [83.6, -116.4], listing: 8, facing: -1 }, // Samantha Vega
        ],
      },
      "1F": {
        display: "categories", finish: "retail-tile", directory: "framed", replaceStock: true,
        // Face the street arrival, with the route to the stair clear between the two runs.
        features: [
          { point: [99.3, -116.8], listing: 0, facing: 1 }, // CASETiFY STUDiO
          { point: [98.5, -121.2], listing: 1, facing: 1 }, // POTR
          { point: [94.5, -118.2], listing: 2, facing: 1 }, // Ground Y
          { point: [93.9, -122.6], listing: 3, facing: 1 }, // Aíam
          { point: [96.2, -109.5], listing: 4, facing: 1 }, // JTB
        ],
      },
    } satisfies NonNullable<DepatoInput["floorTreatments"]> } : {}),
    ...(row.id === "ikebukuro-pparco" ? { floorTreatments: {
      B2: {
        ...pparcoTreatment,
        features: [
          { point: [81.4, -210.4], listing: 0, facing: 1, goods: ["#bd6452", "#e6c576", "#668da0"] }, // まんだらけ那由多
        ],
        racks: pparcoBasementRacks,
        tables: [[81.9, -205.9], [83.4, -208], [87, -206], [83, -214.7], [92.9, -220.7]],
      },
      B1: {
        ...pparcoTreatment,
        features: [{ point: [81.4, -210.4], listing: 0, facing: 1 }], // 2nd STREET
        racks: pparcoBasementRacks,
        tables: [[81.9, -205.9], [84, -202.8], [87, -206], [83, -214.7], [92.9, -220.7]],
      },
      "1F": {
        ...pparcoTreatment,
        // Opposing runs frame the cross-aisle while leaving the street-to-stair guide clear.
        features: [
          { point: [81, -200.95], listing: 0, facing: 1, goods: ["#eef0ed", "#8d9eae", "#414953"] }, // New Balance
          { point: [90.6, -204.5], listing: 1, facing: -1, goods: ["#a75830", "#753c29", "#472e27"] }, // RED WING SHOE STORE
          { point: [80.8, -205], listing: 2, facing: 1, goods: ["#bd3d78", "#645aab", "#d9a6cc"] }, // Candy Stripper
          { point: [81.4, -209.6], listing: 3, facing: 1, goods: ["#e3a0c2", "#e9d7a9", "#8655a0"] }, // atmos pink
          { point: [90.4, -209.1], listing: 4, facing: -1, goods: ["#eac369", "#d7d8d2", "#a8853a"] }, // AVALANCHE GOLD&JEWELRY
        ],
        // Keep the first display by the entrance and flank the west bypass and rear aisle.
        tables: [[86.2, -201.2], [81.8, -218.4], [93.7, -219.8], [86.2, -230.8],
          [95, -233.7], [91.1, -240.8], [96.8, -245.7], [96.3, -252.6], [85.7, -220.6], [88.9, -235.7]],
        racks: [[82.1, -215], [82.75, -221.5], [85.85, -217.4], [85.9, -223.6],
          [86.4, -228.5], [87.8, -233.7], [92.9, -233.1], [89.3, -237.7], [94.8, -237.7],
          [91.7, -243.1], [95.8, -242.8], [93.75, -247.4], [97.8, -249.1], [97.5, -255.7]],
        figures: [[82.5, -217], [85.85, -225.55], [88.55, -232], [95.5, -240.3]],
      },
    } satisfies NonNullable<DepatoInput["floorTreatments"]> } : {}),
    store: { ...store, floors: store.floors.filter((f,i,all) =>
      (tobu || ["B2","B1","1F"].includes(f.level)) && all.findIndex(other => other.level === f.level) === i) } });
  // Keep accepted counter positions when a station entrance tie is skipped.
  if (row.skippedEntrances && !tobu) layout.counters = layout.counters.filter(([,z]) =>
    !row.skippedEntrances.some(e => Math.abs(e.point[1]! - z) < 4));
  if (row.skippedEntrances && tobu) for (const {level} of layout.floors) {
    const plate = layout.plate(level);
    plate.counters = plate.counters.filter(([,z]) =>
      !row.skippedEntrances.some(e => Math.abs(e.point[1]! - z) < 4));
  }
  if (tobu) {
    const terrace = layout.plate("8F");
    terrace.counters = terrace.counters.filter(([x,z])=>x>-106 || z<-105 || z>-79);
  }
  // n_h__n_c spans (66,-113)–(71.5,-116.5). Reserve its bounds plus
  // 0.5m walker clearance and the shared counter's 0.55m/2m half extents.
  if (parco) layout.counters = layout.counters.filter(([x,z]) =>
    x < 64.95 || x > 72.55 || z < -119 || z > -110.5);
  return layout;
});

export const ikebukuroDepatoLayouts = () => [plan(), ...rolloutPlans(), luminePlan()];

const pparco = rolloutData.stores.find(row => row.id === "ikebukuro-pparco")!;
const { landing, accessBay, sidewalk, exit: pparcoExit, frontage } = pparco.streetApproach!;

/** Called before the host creates search/router; the flag-off bundle is never modified. */
export function previewBundle(bundle: StationBundle): StationBundle {
  const street = { id: "depato-seibu-street", floorId: "street", position: { x: 56, y: -122.5, z: 32.5 }, kind: "junction" as const, inOut: "outside" as const, sourceRefs: [] };
  const layout = plan();
  const streets = rolloutData.stores.map(row => ({ ...street, id: row.street.id,
    position: { x: row.street.point[0]!, y: -row.street.point[1]!, z: row.elevations["1F"] } }));
  const lumineApproach = lumineWaypoints.map(([x, y, z], i) => ({
    ...street, id: lumineApproachIds[i]!, position: { x, y: -z, z: y },
  }));
  const apron = { ...street, id: lumineStreet, position: { x: lumineApron[0], y: -lumineApron[1], z: lumineY } };
  const route = [bundle.nodes.find(n => n.id === lumineExit)!, ...lumineApproach, apron];
  const evidence = { sourceIds: ["plateau-13116-tran-53394576", "lumine-ikebukuro-access-2026-10"], checkedDate: "2026-11-25",
    method: "Authored preview street approach from modeled Exit 15, fitted to PLATEAU pavement and the Metropolitan Plaza storefront." };
  const tobuNodes = tobuApproach.map(([x,z,y],i) => ({
    ...street, id: `depato-tobu-approach-${i}`, position: {x:x!, y:-z!, z:y!},
  }));
  const tobuRoute = [bundle.nodes.find(n=>n.id==="x18")!, ...tobuNodes, streets.find(n=>n.id==="depato-tobu-street")!];
  const approachEdges: Edge[] = tobuRoute.slice(1).map((b,i) => {
    const a = tobuRoute[i]!;
    return { id: `${a.id}__${b.id}`, from:a.id, to:b.id, direction:"both", mode:"walk",
      lengthM:Math.hypot(b.position.x-a.position.x,b.position.y-a.position.y,b.position.z!-a.position.z!),
      geometry:[a.position,b.position], paid:false, crossesFareBoundary:false, wheelchair:true, steps:false,
      hours:null, closed:false, verification:"geometry_only", accessEvidence:null,
      geometryEvidence:{sourceIds:[],method:"Authored street approach from the modeled Exit 18 landing to the Tobu preview entrance",checkedDate:"2026-11-28"},
    };
  });
  const exit = bundle.nodes.find(n => n.id === esolaApproach.exitNode)!;
  const esolaNodes = esolaApproach.waypoints!.map(([x,y,z], i) => ({
    ...street, id: `depato-esola-approach-${i}`, position: { x: x!, y: -z!, z: y! },
  }));
  const esolaRoute = [exit, ...esolaNodes, streets.find(n => n.id === esola.street.id)!];
  const esolaEvidence = { sourceIds: [esolaApproach.sourceId!], checkedDate: "2026-11-25",
    method: "Preview street walk aligned to PLATEAU roads and the operator's above-ground approach map" };
  const edges: Edge[] = [
    { route, evidence },
    { route: esolaRoute, evidence: esolaEvidence },
  ].flatMap(({ route, evidence }) => route.slice(1).map((to, i) => {
    const from = route[i]!, a = from.position, b = to.position;
    return { id: `${from.id}__${to.id}`, from: from.id, to: to.id, direction: "both", mode: "walk",
      lengthM: Math.hypot(b.x-a.x, b.y-a.y, b.z!-a.z!), geometry: [a, b], paid: false, crossesFareBoundary: false,
      wheelchair: null, steps: false, hours: null, closed: false, verification: "verified",
      geometryEvidence: evidence, accessEvidence: evidence };
  }));
  const lumine = luminePlan();
  const preview = [...rolloutPlans(), lumine].reduce(depatoBundle, depatoBundle({
    ...bundle, nodes: [...bundle.nodes, street, ...streets, ...lumineApproach, apron, ...esolaNodes, ...tobuNodes], edges: [...bundle.edges, ...edges, ...approachEdges],
  }, layout));
  const tobu = floorStores.find(s=>s.id===tobuId)!;
  const tobuFloors: Poi[] = tobu.floors.map(floor=>{
    const goal = preview.nodes.find(n=>n.id===`depato-${tobuId}-${floor.level}-aisle`)!;
    return {
      id:`${tobuId}-${floor.level}`,category:"shop",floorId:goal.floorId,displayPosition:goal.position,connectorNodeIds:[goal.id],
      names:[{lang:"ja",text:`${tobu.name.ja} ${floor.level}`},{lang:"en",text:`${tobu.name.en} ${floor.level}`}],
      aliases:[{lang:"ja",text:floor.label.ja},{lang:"en",text:floor.label.en}],paid:false,
      evidence:{sourceIds:[],method:`Public Tobu floor directory; preview circulation is illustrative. ${floor.source}`,checkedDate:floor.read},
    };
  });
  const pparcoRoute = [...landing!, ...accessBay!, ...sidewalk!].map(([x, y, z]) => ({ x: x!, y: -z!, z: y! }));
  const geometryEvidence = {
    sourceIds: ["plateau-13116-bldg-53394576", "plateau-13116-tran-53394576"],
    method: "Authored surface approach from Exit 22 through the existing 1F opening and along the PLATEAU street context.",
    checkedDate: "2026-11-25",
  };
  const accessEvidence = {
    sourceIds: [pparco.sourceId],
    method: `Storefront location referenced from PARCO's street frontage photos (${frontage}); the preview doorway is approximate.`,
    checkedDate: "2026-11-25",
  };
  preview.edges.push({
    id: `${pparcoExit}__${pparco.street.id}`, from: pparcoExit!, to: pparco.street.id,
    direction: "both", mode: "walk", geometry: pparcoRoute,
    lengthM: pparcoRoute.slice(1).reduce((m, p, i) => {
      const a = pparcoRoute[i]!;
      return m + Math.hypot(p.x - a.x, p.y - a.y, p.z - a.z);
    }, 0),
    paid: false, crossesFareBoundary: false, wheelchair: true, steps: false,
    hours: null, closed: false, verification: "verified", geometryEvidence, accessEvidence,
  });
  const main = preview.pois.find(p => p.id === "shop-ikb-parco")!;
  main.aliases.push({ lang: "ja", text: "池袋パルコ 本館" }, { lang: "ja", text: "PARCO 本館" });
  const luminePoi = bundle.pois.find(p => p.id === lumine.input.poiId)!;
  const original = bundle.pois.find(p => p.id === layout.input.poiId)!;
  return { ...preview, pois: [...preview.pois, ...tobuFloors].map(p => p.id === luminePoi.id ? { ...p, aliases: luminePoi.aliases } : p.id !== layout.input.poiId ? p : {
    ...p, floorId: original.floorId, displayPosition: original.displayPosition, connectorNodeIds: [layout.input.entrances[0]!.outsideNode],
    evidence: {
      sourceIds: [...original.evidence.sourceIds, layout.input.sourceId, "toshima-underground-guide-2022"],
      method: "STATION_TIE: official South Passage and B1 South Entrance names; the connector is the verified public passage junction. The doorway coordinates and interior continuation are illustrative.",
      checkedDate: "2026-11-24",
    },
    notes: [
      { lang: "ja", text: "確認済みの案内は南通路までです。西武B1の入口の位置と店内経路は現地未確認です。" },
      { lang: "en", text: "Verified station directions end in the South Passage. The Seibu B1 entrance position and interior path are unsurveyed." },
    ],
  }) };
}

/** One station hook: wrap context loading, open the station shell and attach the reusable kit. */
export async function buildPilotScene(ctx: SceneContext, base: BuildScene, detailStores: ReturnType<typeof buildDepatoInterior>[]) {
  const THREE = ctx.THREE, layouts = ikebukuroDepatoLayouts();
  const layout = layouts[0]!;
  const resources: PortalCutResources = { geometries: [], materials: [], portalMeshes: new Map(), originals: new Map(), clippedMeshes: [], instances: [] };
  const volume = (left: number, right: number, front: number, back: number, low: number, high: number): CutRegion => ({
    key: {}, bounds: new THREE.Box3(new THREE.Vector3(left, low, front), new THREE.Vector3(right, high, back)), clip: null,
    rejectsMesh: mesh => {
      for (let o: import("three").Object3D | null = mesh; o; o = o.parent)
        if (["sign", "barriers"].includes(o.userData.gteki_role ?? o.name)) return true;
      return false;
    },
    planes: [p => p.x-left, p => right-p.x, p => p.z-front, p => back-p.z, p => p.y-low, p => high-p.y], accepts: () => true,
  });
  const room = volume(0,54,69.9,180,27.6,36.1);
  const entrance = volume(13,17,60,72,27.6,30.8);
  const streetDoors=layout.input.entrances.filter(e=>ctx.bundle.nodes.find(n=>n.id===e.outsideNode)!.inOut==="outside").map(e=>{
    const outside=ctx.bundle.nodes.find(n=>n.id===e.outsideNode)!,p=ctx.enuToRenderer({...outside.position,z:outside.position.z!});
    const front=Math.abs(e.point[1]-layout.bounds.front)<0.1,y=layout.height(e.level);
    return volume(Math.min(e.point[0],p[0])- (front?2.1:0.2),Math.max(e.point[0],p[0])+(front?2.1:3),
      Math.min(e.point[1],p[2])-(front?0.2:2.1),Math.max(e.point[1],p[2])+(front?3:2.1),y+0.01,y+4.1);
  });
  const footprintCuts = (footprint: PlanPoint[], minY: number, maxY: number) => {
    const points=footprint.map(([x,z])=>new THREE.Vector2(x,z));
    return THREE.ShapeUtils.triangulateShape(points,[]).map(indices=>{
      const tri=indices.map(i=>points[i]!);
      const cut=volume(Math.min(...tri.map(v=>v.x))-0.01,Math.max(...tri.map(v=>v.x))+0.01,
        Math.min(...tri.map(v=>v.y))-0.01,Math.max(...tri.map(v=>v.y))+0.01,minY,maxY);
      const cross=(a:import("three").Vector2,b:import("three").Vector2,x:number,z:number)=>(b.x-a.x)*(z-a.y)-(b.y-a.y)*(x-a.x);
      const sign=Math.sign(cross(tri[0]!,tri[1]!,tri[2]!.x,tri[2]!.y));
      cut.planes=[v=>v.y-minY,v=>maxY-v.y,...tri.map((a,i)=>{
        const b=tri[(i+1)%3]!;return (v:import("three").Vector3)=>sign*cross(a,b,v.x,v.z);
      })];
      return cut;
    });
  };
  // Esola and P’PARCO have separate entrance cuts in the context and landmark assets.
  const stationRollout = layouts.slice(1,-1).filter(p => p.input.store.id !== esola.id && p.input.store.id !== pparco.id);
  const rolloutRooms = stationRollout.flatMap(p => {
    // A street-only tie opens the street shell and leaves the station concourses intact.
    const firstCutFloor = p.input.entrances.some(e => e.level !== "1F") ? p.floors[0]!.level : "1F";
    return footprintCuts(p.input.footprint, p.height(firstCutFloor) - 0.1, p.height("1F") + 4.1);
  });
  const rolloutDoors=stationRollout.flatMap(p=>p.input.entrances.map(e=>{
    const outside=ctx.bundle.nodes.find(n=>n.id===e.outsideNode)!,a=ctx.enuToRenderer({...outside.position,z:outside.position.z!}),y=p.height(e.level);
    const cut=volume(Math.min(a[0],e.point[0])-2.1,Math.max(a[0],e.point[0])+2.1,
      Math.min(a[2],e.point[1])-2.1,Math.max(a[2],e.point[1])+2.1,y-0.1,y+4.1);
    if(outside.inOut === "outside") cut.accepts = normal => Math.abs(normal.y) < 0.5;
    return cut;
  }));
  // The separate phase-one landmark replaces the context triangles for P'PARCO.
  // Cut its storefront only, with the same opening width as the kit doorway.
  const [door] = pparco.entrances;
  const [px, pz] = door!.point as PlanPoint, [nx, nz] = door!.inward as PlanPoint;
  const py = pparco.elevations["1F"];
  const pparcoDoor = volume(px - 3, px + 3, pz - 3, pz + 3, py - 0.05, py + 2.8);
  for (const side of [-1, 1]) pparcoDoor.planes.push(
    p => 2 + side * ((p.x - px) * nz - (p.z - pz) * nx),
    p => 0.6 + side * ((p.x - px) * nx + (p.z - pz) * nz),
  );

  const pavement = (points: number[][]) => {
    const vertices = points.map(p => new THREE.Vector3(...p as [number, number, number]));
    const strip = vertices.flatMap((p, i) => {
      const tangent = vertices[Math.min(i + 1, vertices.length - 1)]!.clone().sub(vertices[Math.max(i - 1, 0)]!);
      const side = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize().multiplyScalar(1.7);
      return [p.clone().add(side), p.clone().sub(side)];
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(strip.flatMap(p => p.toArray()), 3));
    geometry.setIndex(vertices.slice(1).flatMap((_, i) => [2*i, 2*i+3, 2*i+1, 2*i, 2*i+2, 2*i+3]));
    geometry.computeVertexNormals();
    return geometry;
  };
  const sidewalkGeometry = pavement([
    [108.17, 32.95, -110.87], ...sidewalk!,
    [px - nx * 6, py, pz - nz * 6],
  ]);
  const approachMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const approach = [pavement(landing!), sidewalkGeometry].map(geometry => {
    const mesh = new THREE.Mesh(geometry, approachMaterial);
    mesh.name = "depato-pparco-approach";
    mesh.visible = false;
    return mesh;
  });
  const tobu = layouts.find(p => p.input.store.id === tobuId)!;
  const { x, to, width } = tobu.stair;
  const b1 = tobu.height("B1");
  // The original station partitions cross the escalator landing and its turn into the west aisle.
  const tobuLanding = volume(x - 4.5, x + width / 2, to - 0.5, to + 2.5, b1 - 0.1, b1 + 3.1);
  tobuLanding.rejectsMesh = mesh => !["wall", "windows", "windows_solid", "doors", "doors_solid"].includes(mesh.userData.gteki_role);
  const [doorX, doorZ] = lumineDoor, [lumineNx, lumineNz] = lumineInward;
  const doorway = volume(doorX - 3, doorX + 3, doorZ - 3, doorZ + 3, lumineY - 0.1, lumineY + 2.8);
  doorway.planes = [...doorway.planes.slice(-2),
    ...[-1, 1].flatMap(side => [
      (p: import("three").Vector3) => 1 + side * ((p.x - doorX) * lumineNx + (p.z - doorZ) * lumineNz),
      (p: import("three").Vector3) => 2.05 + side * ((p.x - doorX) * lumineNz - (p.z - doorZ) * lumineNx),
    ]),
  ];
  const [esolaDoorX, esolaDoorZ] = esola.entrances[0]!.point as PlanPoint;
  const doorY = esola.elevations["1F"];
  const esolaDoor = volume(esolaDoorX - 0.4, esolaDoorX + 0.4, esolaDoorZ - 2, esolaDoorZ + 2, doorY - 0.1, doorY + 2.8);
  // Both tiers retain a context panel about 6.5 m west of the kit door, plus a duplicate face at the door.
  // Open the street panel before the context builds its camera blockers from that same geometry.
  const entryMinZ = -7.55, entryMaxZ = -3.15;
  const esolaVestibule = volume(-180, -178.9, entryMinZ, entryMaxZ, doorY - 0.1, doorY + 3.1);
  esolaVestibule.accepts = normal => Math.abs(normal.y) < 0.5;
  const facadeNorth = { x: -179.74, z: -7.8737 }, facadeSouth = { x: -179.2285, z: -2.7569 };
  const facadePoint = (z: number) => ({
    x: facadeNorth.x + (z - facadeNorth.z) * (facadeSouth.x - facadeNorth.x) / (facadeSouth.z - facadeNorth.z),
    y: -z,
  });
  const esolaJambs = [[facadeNorth.z, entryMinZ], [entryMaxZ, facadeSouth.z]].map(([a, b]) => ({
    source: "esola-street-facade", a: facadePoint(a!), b: facadePoint(b!), zMin: doorY - 0.1, zMax: doorY + 3.1,
  }));
  const scene = await base({ ...ctx, loadGlb: async uri => {
    const loaded = await ctx.loadGlb(uri);
    if (uri.includes("ikebukuro_landmarks_next.glb")) {
      loaded.scene.updateMatrixWorld(true);
      // The landmark base sits 13 mm above the kit floor. Open only its horizontal faces inside 1F.
      const floorY = layout.height("1F");
      const seibuFloorCuts = footprintCuts(layout.input.footprint, floorY + 0.005, floorY + 0.03);
      for (const cut of seibuFloorCuts) cut.accepts = normal => Math.abs(normal.y) > 0.5;
      // The street opening also crosses the landmark facade that replaced the context mesh.
      const seibuFacadeDoors = streetDoors.map(cut => ({ ...cut, accepts: (normal: import("three").Vector3) => Math.abs(normal.y) < 0.5 }));
      cutRegions(loaded.scene.getObjectByName("seibu")!, [...seibuFloorCuts, ...seibuFacadeDoors], resources);
      // The landmark bake partitions this shared wall by triangle, so the opening spans both meshes.
      cutRegions([loaded.scene.getObjectByName("lumine")!, loaded.scene.getObjectByName("tobu")!], [doorway], resources);
      cutRegions(loaded.scene.getObjectByName("esola")!, [esolaDoor], resources);
      cutRegions(loaded.scene.getObjectByName("pparco")!, [pparcoDoor], resources);
    }
    if (uri.includes("ikebukuro_context_")) {
      // The landmark ranges address the untouched GLB triangle order.
      removeLandmarkContext(THREE, loaded.scene, ctx.quality);
      loaded.scene.updateMatrixWorld(true);
      cutRegions(loaded.scene.getObjectByName("ctx_bldg_t00_00")!, [esolaVestibule, esolaDoor], resources);
      cutRegions(loaded.scene, [room, ...streetDoors, ...rolloutRooms, ...rolloutDoors], resources);
      // Fill the missing visual pavement between Tobu's 32.41 m apron and the PLATEAU road.
      const tobuPavement = new THREE.BufferGeometry();
      tobuPavement.setAttribute("position", new THREE.Float32BufferAttribute([
        -118.6, 32.39, -26, -125, 32.78, -26, -125, 32.78, -14,
        -118.6, 32.39, -26, -125, 32.78, -14, -118.6, 32.39, -14,
      ], 3));
      tobuPavement.computeVertexNormals();
      const road = loaded.scene.getObjectByName("ctx_road_t00_01") as import("three").Mesh;
      const forecourt = new THREE.Mesh(tobuPavement, road.material);
      forecourt.name = "ctx_road_tobu_forecourt";
      // Keep the visible strip between the forecourts. The full invisible strip still supports walking.
      const walk = new THREE.Mesh(pavement(sidewalk!.slice(1, -1)), road.material);
      walk.name = "ctx_road_pparco_approach";
      loaded.scene.add(forecourt, walk);
    }
    return loaded;
  } });
  // The background catalog adds merged stair nosings; cut them after attachment too.
  await scene.settled?.();
  scene.root.updateMatrixWorld(true);
  cutRegions([scene.root, ...scene.walkable, ...(scene.colliders ?? [])], [room, entrance, ...rolloutRooms, ...rolloutDoors, tobuLanding], resources);
  // The PLATEAU streets are visual. Give the Lumine and Esola approaches continuous walking support.
  const [esolaInwardX, esolaInwardZ] = esola.entrances[0]!.inward as PlanPoint;
  const pavementMaterial = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const streetSupports = [
    { ids: [lumineExit, ...lumineApproachIds, lumineStreet], inwardX: lumineNx, inwardZ: lumineNz, name: "" },
    { ids: [esolaApproach.exitNode, ...esolaApproach.waypoints!.map((_, i) => `depato-esola-approach-${i}`), esola.street.id],
      inwardX: esolaInwardX, inwardZ: esolaInwardZ, name: "depato-esola-street-support" },
  ].map(({ ids, inwardX, inwardZ, name }) => {
    const route = ids.map(id => {
      const { position } = ctx.bundle.nodes.find(n => n.id === id)!;
      return new THREE.Vector3(...ctx.enuToRenderer({ ...position, z: position.z! }));
    });
    const start = route[0]!;
    start.addScaledVector(start.clone().sub(route[1]!).setY(0).normalize(), 0.35);
    route.at(-1)!.addScaledVector(new THREE.Vector3(inwardX, 0, inwardZ), 0.35);
    const strip = route.map((point, i) => {
      const tangent = route[Math.min(i + 1, route.length - 1)]!.clone().sub(route[Math.max(i - 1, 0)]!).setY(0).normalize();
      const side = new THREE.Vector3(tangent.z, 0, -tangent.x).multiplyScalar(1.8);
      return [point.clone().add(side), point.clone().sub(side)] as const;
    });
    const pavementGeometry = new THREE.BufferGeometry();
    pavementGeometry.setAttribute("position", new THREE.Float32BufferAttribute(strip.slice(1).flatMap(([c,d], i) => {
      const [a,b] = strip[i]!;
      return [a,b,c,b,d,c].flatMap(p => p.toArray());
    }), 3));
    pavementGeometry.computeVertexNormals();
    const support = new THREE.Mesh(pavementGeometry, pavementMaterial);
    support.name = name;
    support.visible = false;
    support.userData.gteki_role = "floor";
    return support;
  });
  await document.fonts.load('600 32px "GTEki Sign JP"', layouts.flatMap(p=>[p.input.store.name.ja,p.input.store.name.en,...p.floors.flatMap(f=>[f.label.ja,f.label.en,...f.tenants.flatMap(t=>[t.ja,t.en])])]).join(""));
  const interiors = layouts.filter(p => p !== tobu).map(p=>buildDepatoInterior(ctx, p, scene.generatedMeshEnvMap));
  const road = new THREE.BufferGeometry();
  const roadNodes = ["x18", ...tobuApproach.map((_,i)=>`depato-tobu-approach-${i}`), "depato-tobu-street"]
    .map(id=>ctx.bundle.nodes.find(n=>n.id===id)!.position)
    .map(p=>new THREE.Vector3(...ctx.enuToRenderer({...p,z:p.z!})));
  const sides = roadNodes.map((p,i)=>{
    const a=roadNodes[Math.max(0,i-1)]!, b=roadNodes[Math.min(roadNodes.length-1,i+1)]!;
    const offset=new THREE.Vector3(b.z-a.z,0,a.x-b.x).normalize().multiplyScalar(1.6);
    return [p.clone().add(offset),p.clone().sub(offset)] as const;
  });
  road.setAttribute("position",new THREE.Float32BufferAttribute(sides.slice(1).flatMap(([c,d],i)=>{
    const [a,b]=sides[i]!;
    return [a,b,d,a,d,c].flatMap(p=>p.toArray());
  }),3));
  road.computeVertexNormals();
  const tobuPavement = new THREE.Mesh(road,new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
  tobuPavement.visible=false;
  tobuPavement.userData.gteki_role="floor";
  const tobuInterior = buildTobuInterior(ctx, tobu, scene.generatedMeshEnvMap);
  detailStores.push(...interiors, tobuInterior);
  scene.root.add(...interiors.flatMap(i=>[i.root,i.connectorRoot]), tobuInterior.root, tobuInterior.connectorRoot);
  return { ...scene, walkable: [...scene.walkable, ...streetSupports, ...approach, tobuPavement, ...tobuInterior.walkable, ...interiors.flatMap(i=>i.walkable)], colliders: [...(scene.colliders ?? []), ...tobuInterior.colliders, ...interiors.flatMap(i=>i.colliders)],
    cameraBlockers: [...(scene.cameraBlockers ?? []), ...tobuInterior.cameraBlockers, ...interiors.flatMap(i=>i.cameraBlockers)],
    interactables: [...(scene.interactables ?? []), ...tobuInterior.interactables],
    walls: [...(scene.walls ?? []), ...esolaJambs],
    dispose() { road.dispose(); tobuPavement.material.dispose(); tobuInterior.dispose(); streetSupports.forEach(support => support.geometry.dispose()); pavementMaterial.dispose(); disposePortalCuts(resources); interiors.forEach(i=>i.dispose()); approach.forEach(mesh => mesh.geometry.dispose()); approachMaterial.dispose(); scene.dispose(); },
  };
}
