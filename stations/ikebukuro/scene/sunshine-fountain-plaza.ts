import type { Edge, Node, Poi, StationBundle } from "@gteki/schema";
import type { SceneContext } from "@gteki/scene-api";
import type * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { buildEscalator } from "../../../apps/web/src/explorer/greyboxConnectors.ts";
import type { DepatoLayout, PlanPoint } from "./depato/layout.ts";
import { LANDMARK_SIGN } from "./landmark-style.ts";

type SunshinePoint = (u: number, v: number) => readonly [number, number];
const names = [{ lang: "ja", text: "噴水広場" }, { lang: "en", text: "Fountain Plaza" }];
const prefix = "depato-sunshine-city-alpa-B1";
// ASSUMED (#1, #10, #12): local origin at Sunshine (14, 120); B1 ties into the authored Alpa arcade.
const originU = 14, originV = 120;
const approach: [string, number, number][] = [
  ["odori-west", -17, 79], ["odori-turn", -17, 94], ["odori-east", 14, 94],
  ["fountain-entry", 14, 104], ["fountain-audience", 14, 113],
];
// ESTIMATED: bound the clear well by the 19.2 × 25.6 m grid in the venue plan.
// https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202505.pdf#page=16
// ASSUMED: 3.5 m deep side galleries, with extensions for Ōdōri and the rear escalator bay.
const wellHalf = 9.6, wellFront = -14, wellBack = 11.6;
const right = wellHalf + 3.5, left = -right, front = -24, back = 26.5;
const footprint: PlanPoint[] = [[left, front], [right, front], [right, back], [left, back]];

export function fountainPlazaShell(point: SunshinePoint, layout: DepatoLayout) {
  const cutout = footprint.map(([a, d]): PlanPoint => [...point(originU + a, originV + d)]);
  const x0 = layout.aisleX - 4, z0 = layout.stair.to + 2;
  const [x1, z1] = point(-17, 79);
  return {
    cutout,
    // The rest of Ōdōri runs beyond the generated counter rows near the original escalator.
    clearsCounter: ([x, z]: PlanPoint) => x >= x0 - 1 && x <= x1 + 1 &&
      Math.abs(z - z0 - (x - x0) * (z1 - z0) / (x1 - x0)) < 3.2,
  };
}

export function fountainPlazaBundle(bundle: StationBundle, point: SunshinePoint): StationBundle {
  const start = bundle.nodes.find(node => node.id === `${prefix}-bypass`)!;
  const evidence = {
    sourceIds: ["sunshine-city-en-access-2026-11"], checkedDate: "2026-12-02",
    method: "Operator places Fountain Plaza on Alpa B1. Authored preview via the Alpa west entrance and B1 escalator.",
  };
  const nodes: Node[] = approach.map(([name, u, v]) => {
    const [x, z] = point(u, v);
    return { ...start, id: `${prefix}-${name}`, position: { x, y: -z, z: start.position.z } };
  });
  const edges: Edge[] = nodes.map((to, i) => {
    const from = i === 0 ? start : nodes[i - 1]!;
    return {
      id: `${from.id}__${to.id}`, from: from.id, to: to.id, direction: "both", mode: "walk",
      geometry: [from.position, to.position],
      lengthM: Math.hypot(to.position.x - from.position.x, to.position.y - from.position.y),
      paid: false, crossesFareBoundary: false, wheelchair: true, steps: false, hours: null, closed: false,
      verification: "verified", geometryEvidence: evidence, accessEvidence: evidence,
    };
  });
  const arrival = nodes.at(-1)!;
  const poi: Poi = {
    id: "sunshine-city-fountain-plaza", category: "other", names, aliases: [],
    floorId: arrival.floorId, displayPosition: arrival.position, connectorNodeIds: [arrival.id], paid: false, evidence,
  };
  return { ...bundle, nodes: [...bundle.nodes, ...nodes], edges: [...bundle.edges, ...edges], pois: [...bundle.pois, poi] };
}

export function buildFountainPlaza(ctx: SceneContext, point: SunshinePoint, layout: DepatoLayout) {
  const { THREE } = ctx;
  const root = new THREE.Group();
  root.name = "sunshine-fountain-plaza";
  const base = layout.height("B1");
  const [x, z] = point(originU, originV);
  const [aheadX, aheadZ] = point(originU, originV + 1);
  const scale = Math.hypot(aheadX - x, aheadZ - z);
  root.position.set(x, base, z);
  root.rotation.y = Math.atan2(aheadX - x, aheadZ - z);
  root.scale.set(-scale, 1, scale);

  const materials: T.MeshBasicMaterial[] = [];
  const mat = (color: number, opacity = 1) => {
    const material = new THREE.MeshBasicMaterial({ color, fog: false, side: THREE.DoubleSide, opacity, transparent: opacity < 1, depthWrite: opacity === 1 });
    materials.push(material);
    return material;
  };
  const stone = mat(0xb8b6b0), wall = mat(0xaaa8a2), trim = mat(0x6f7272);
  const fascia = mat(0xd8d6ce), soffit = mat(0xc2c0b7), glass = mat(0xa9bdc2, 0.25);
  const walkable: T.Mesh[] = [], colliders: T.Mesh[] = [], cameraBlockers: T.Mesh[] = [];
  const mesh = (geometry: T.BufferGeometry, material: T.Material | T.Material[]) => {
    const m = new THREE.Mesh(geometry, material);
    root.add(m);
    return m;
  };
  const box = (a: number, y: number, d: number, w: number, h: number, depth: number, material: T.Material) => {
    const m = mesh(new THREE.BoxGeometry(w, h, depth), material);
    m.position.set(a, y, d);
    return m;
  };
  const bar = ([a, d]: PlanPoint, [b, e]: PlanPoint, y: number, height: number, depth: number, material: T.Material) => {
    const m = box((a + b) / 2, y, (d + e) / 2, Math.hypot(b - a, e - d), height, depth, material);
    m.rotation.y = -Math.atan2(e - d, b - a);
    return m;
  };
  const plate = (outline: PlanPoint[], y: number, material: T.Material | T.Material[], hole?: PlanPoint[], thickness = 0) => {
    const vectors = (points: PlanPoint[]) => points.map(([a, d]) => new THREE.Vector2(a, -d));
    const shape = new THREE.Shape(vectors(outline));
    if (hole) shape.holes.push(new THREE.Path(vectors(hole)));
    const g = thickness ? new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false }) : new THREE.ShapeGeometry(shape);
    const m = mesh(g.rotateX(-Math.PI / 2), material);
    m.position.y = y;
    return m;
  };

  // SOURCED envelope: 14.56 × 4.86 m, with a curved front and straight rear.
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202505.pdf#page=16
  // ESTIMATED: the coping sits just above the deck in the operator's fountain photo.
  // https://prtimes.jp/main/html/rd/p/000001144.000020364.html
  const basin = (inset: number): PlanPoint[] => Array.from({ length: 33 }, (_, i) => {
    const a = i / 16 - 1;
    return [a * (7.28 - inset), 9.96 - inset - (4.86 - 2 * inset) * Math.pow(1 - a * a, 0.35)];
  });
  const rim = basin(0);
  const floor = plate(footprint, 0, stone, rim);
  floor.name = "fountain-plaza-B1-floor";
  walkable.push(floor);
  colliders.push(plate(rim, 0, [fascia, trim], basin(0.18), 0.94));
  plate(basin(0.16), 0.82, mat(0x657c82)).name = "fountain-plaza-water";
  rim.forEach((p, i) => {
    const next = rim[(i + 1) % rim.length]!;
    bar(p, next, 1.015, 0.15, 0.035, glass);
    bar(p, next, 1.09, 0.035, 0.055, trim);
  });

  // SOURCED: ~14 × 7 m dry deck and five 0.14 m risers, with a bowed front and flanking planters.
  // https://co.sunshinecity.co.jp/file/pdf/about/ssc_katsuyo_book.pdf#page=15
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202505.pdf#page=16
  // https://prtimes.jp/main/html/rd/p/000001144.000020364.html
  const curve = (offset: number, halfWidth = 7): PlanPoint[] => Array.from({ length: 25 }, (_, i) => {
    const a = halfWidth * (i / 12 - 1);
    return [a, -2.2 + 1.5 * (a / 7) ** 2 - offset];
  });
  const stageTop = mat(0xd2cec1), stageEdge = mat(0x8b8982);
  const stage = plate([...curve(0), [7, 4.8], [-7, 4.8]], 0, [stageTop, stageEdge], undefined, 0.7);
  stage.name = "fountain-plaza-stage";
  walkable.push(stage);
  const treadDepth = 0.36;
  for (let i = 0; i < 4; i++) {
    const tread = plate([...curve((4 - i) * treadDepth), ...curve((3 - i) * treadDepth).reverse()], 0,
      [stageTop, stageEdge], undefined, 0.14 * (i + 1));
    walkable.push(tread);
  }
  // SOURCED area, ESTIMATED outline: 104 m², meeting the curve and open to Ōdōri.
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202607.pdf#page=16
  const audienceEdge = curve(treadDepth * 4, 6.5);
  const meanFront = audienceEdge.slice(1).reduce((sum, p, i) => sum + (p[1] + audienceEdge[i]![1]) / 2, 0)
    / (audienceEdge.length - 1);
  const audienceBack = meanFront - 8;
  plate([...audienceEdge, [6.5, audienceBack], [-6.5, audienceBack]], 0.008, mat(0xc5c2b8));
  const planting = mat(0x737e74);
  for (const side of [-1, 1]) {
    const bowl = mesh(new THREE.CylinderGeometry(0.85, 0.75, 0.46, 24), fascia);
    bowl.position.set(side * 7.35, 0.23, -1.75);
    bowl.scale.z = 1.65;
    colliders.push(bowl);
    const foliage = mesh(new THREE.SphereGeometry(0.76, 16, 8), planting);
    foliage.position.set(side * 7.35, 0.48, -1.75);
    foliage.scale.set(1, 0.45, 1.7);
  }

  // SOURCED: 15.36 × 4.32 m LED in a pale architectural opening with support below.
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202607.pdf#page=17
  // https://prtimes.jp/main/html/rd/p/000001144.000020364.html
  // ASSUMED: screen bottom 2.60 m above B1.
  const screen = 10.55;
  box(0, 4.76, screen, 15.36, 4.32, 0.15, mat(0x25292c)).name = "fountain-plaza-led";
  colliders.push(box(0, 4.76, screen + 0.32, 15.55, 4.34, 0.54, trim));
  box(0, 7.14, screen + 0.15, 16.56, 0.44, 0.86, fascia);
  colliders.push(box(0, 2.4, screen + 0.15, 16.56, 0.4, 0.86, fascia));
  for (const side of [-1, 1]) {
    colliders.push(box(side * 7.98, 4.575, screen + 0.17, 0.60, 9.15, 0.88, fascia));
    colliders.push(box(side * 4.9, 1.1, screen + 0.25, 0.57, 2.2, 0.65, soffit));
  }

  // SOURCED glazing and trusses, with an ESTIMATED 15 m height above B1.
  // https://www.lfj.jp/lfj_2018/event/article_10_t_03.html
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202505.pdf#page=17
  const roof = 15, shellDepth = back - front, shellWidth = right - left;
  const roofGlass = mat(0xc4d0d5, 0.7);
  const skylight: PlanPoint[] = [[-9.6, -13], [9.6, -13], [9.6, 11], [-9.6, 11]];
  colliders.push(plate(footprint, roof, fascia, skylight, 0.16));
  colliders.push(plate(skylight, roof + 0.15, mat(0xe7e7e4)));
  plate(skylight, roof, roofGlass);
  for (const a of [-9.6, -6.4, -3.2, 0, 3.2, 6.4, 9.6]) {
    box(a, roof - 0.04, -1, 0.10, 0.10, 24, fascia);
  }
  for (const d of [-13, -9, -5, -1, 3, 7, 11]) {
    box(0, roof - 0.04, d, 19.2, 0.12, 0.13, fascia);
    box(0, roof - 0.72, d, 19.2, 0.12, 0.13, fascia);
    for (let i = 0; i < 6; i++) {
      const brace = box(-8 + i * 3.2, roof - 0.38, d, Math.hypot(3.2, 0.68), 0.07, 0.09, soffit);
      brace.rotation.z = Math.atan2(i % 2 ? -0.68 : 0.68, 3.2);
    }
  }

  // ESTIMATED: generic shop bays flank Ōdōri, with a dry passage on the stage-facing left.
  // https://co.sunshinecity.co.jp/fountain/
  // https://dareae.info/access-sunshine-city/
  const shopInterior = mat(0x888a84), shopGlass = mat(0x9faeb0, 0.18);
  const storefront = (a: number, d: number, y: number, width: number, height: number, depth: number,
    along: PlanPoint, inward: PlanPoint, open = false) => {
    const at = (side: number, setback = 0): PlanPoint => [
      a + along[0] * side + inward[0] * setback,
      d + along[1] * side + inward[1] * setback,
    ];
    const start = at(-width / 2), end = at(width / 2);
    bar(start, end, y + height - 0.22, 0.44, 0.24, fascia);
    bar(at(-width / 2, depth / 2), at(width / 2, depth / 2), y + height - 0.43, 0.1, depth, soffit);
    bar(at(-width / 2, depth), at(width / 2, depth), y + height / 2, height, 0.12, shopInterior);
    for (const side of [-1, 1]) {
      bar(at(side * width / 2), at(side * width / 2, depth), y + height / 2, height, 0.19, fascia);
    }
    if (open) return;
    const pane = bar(start, end, y + (height - 0.44) / 2, height - 0.44, 0.035, shopGlass);
    bar(at(0, -0.035), at(0, 0.035), y + (height - 0.44) / 2, height - 0.44, 0.055, trim);
    bar(at(-width * 0.32, depth - 0.42), at(width * 0.32, depth - 0.42), y + 0.42, 0.84, 0.6, soffit);
    return pane;
  };
  // ASSUMED: 6 m arcade opening and existing lintel and sign.
  const lintel = -16, openingHeight = 2.42, arcadeHeight = 3.45;
  const arcadeDepth = lintel - front;
  colliders.push(box(0, arcadeHeight + 0.09, (front + lintel) / 2, shellWidth, 0.18, arcadeDepth, wall));
  for (const side of [-1, 1]) {
    colliders.push(box(side * (right + 3) / 2, arcadeHeight / 2, lintel, right - 3, arcadeHeight, 0.18, wall));
    for (const d of [-22, -18]) {
      colliders.push(storefront(side * 3.09, d, 0, 4, arcadeHeight, 1.65, [0, 1], [side, 0])!);
    }
    for (const d of [-11.5, -6.5, -1.5, ...(side > 0 ? [4.5] : [])]) {
      colliders.push(storefront(side * 11.45, d, 0, 4.9, 3.4, 1.5, [0, 1], [side, 0])!);
    }
    colliders.push(box(side * right, roof / 2, (front + back) / 2, 0.18, roof, shellDepth, wall));
  }
  colliders.push(box(0, (openingHeight + arcadeHeight) / 2, lintel, 6, arcadeHeight - openingHeight, 0.18, trim));
  colliders.push(box(0, roof / 2, back, shellWidth, roof, 0.18, wall));
  colliders.push(box(0, (roof + arcadeHeight) / 2, front, shellWidth, roof - arcadeHeight, 0.18, wall));
  colliders.push(box(-2, 1.75, 12.4, 19, 3.5, 0.19, wall));

  const canvas = document.createElement("canvas");
  canvas.width = 576;
  canvas.height = 100;
  const paint = canvas.getContext("2d")!;
  paint.fillStyle = LANDMARK_SIGN.band;
  paint.fillRect(0, 0, canvas.width, canvas.height);
  paint.fillStyle = LANDMARK_SIGN.letters;
  paint.textAlign = "center";
  paint.font = '600 49px "GTEki Sign JP", sans-serif';
  paint.fillText(names[0]!.text, 288, 55);
  paint.font = "600 24px sans-serif";
  paint.fillText(names[1]!.text.toUpperCase(), 288, 85);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const signMaterial = mat(0xffffff);
  signMaterial.map = texture;
  const sign = mesh(new THREE.PlaneGeometry(5.7, 0.93), signMaterial);
  sign.name = "fountain-plaza-entry-sign";
  sign.position.set(0, 2.93, lintel - 0.10);

  // SOURCED: the escalators are behind the stage, screen and rear service rooms.
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202607.pdf#page=16
  // ASSUMED: 4.2 × 13 m rear-right bay and a viewing gap beside the screen.
  const bayLeft = 8.2, bayRight = 12.4, bayFront = 13, bayBack = 26;
  const well: PlanPoint[] = [
    [-8.8, wellFront], [8.8, wellFront], [wellHalf, wellFront + 0.8],
    [wellHalf, wellBack], [bayRight, wellBack], [bayRight, bayBack],
    [bayLeft, bayBack], [bayLeft, wellBack], [-8.8, wellBack],
    [-wellHalf, wellBack - 0.8], [-wellHalf, wellFront + 0.8],
  ];
  const rail = (a: PlanPoint, b: PlanPoint, y: number) => {
    const pane = bar(a, b, y + 0.56, 1.06, 0.035, glass);
    bar(a, b, y + 1.075, 0.05, 0.075, trim);
    bar(a, b, y + 0.07, 0.055, 0.055, trim);
    const panels = Math.ceil(Math.hypot(a[0] - b[0], a[1] - b[1]) / 2.1);
    for (let i = 0; i < panels; i++) {
      const t = i / panels;
      box(a[0] + (b[0] - a[0]) * t, y + 0.56, a[1] + (b[1] - a[1]) * t, 0.049, 1.05, 0.049, trim);
    }
    return pane;
  };
  colliders.push(rail([bayLeft, bayFront], [bayRight, bayFront], 0));
  colliders.push(rail([bayLeft, bayFront], [bayLeft, bayBack], 0));
  colliders.push(rail([bayRight, bayFront], [bayRight, bayBack], 0));
  colliders.push(rail([bayRight, bayBack], [bayLeft, bayBack], 0));

  const solids: T.BufferGeometry[] = [], glazing: T.BufferGeometry[] = [];
  // SOURCED: 5.00, 4.15 and 4.10 m successive rises; glass rails over pale slab fascias.
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202505.pdf#page=17
  // https://www.lfj.jp/lfj_2018/event/article_10_t_03.html
  let lower = 0;
  for (const [i, y] of [5, 9.15, 13.25].entries()) {
    const level = `${i + 1}F`;
    const gallery = plate(footprint, y - 0.52, [stone, fascia], well, 0.52);
    gallery.name = `fountain-plaza-gallery-${level}`;
    cameraBlockers.push(gallery);
    well.forEach((p, j) => cameraBlockers.push(rail(p, well[(j + 1) % well.length]!, y)));
    const shopHeight = i === 2 ? 1.62 : 3.2;
    for (const side of [-1, 1]) {
      for (const [j, d] of [-11, -6, -1, 4, 9].entries()) {
        storefront(side * (wellHalf + 2.15), d, y, 4.9, shopHeight, 1.2, [0, 1], [side, 0], (i + j) % 3 === 0);
      }
    }
    for (const [j, a] of [-7, -2.35, 2.35, 7].entries()) {
      storefront(a, -16.6, y, 4.6, shopHeight, 1.4, [1, 0], [0, -1], (i + j) % 3 === 0);
      if (j < 3) storefront(a, 14.2, y, 4.6, shopHeight, 1.4, [1, 0], [0, 1], (i + j) % 3 === 1);
    }
    for (const d of [bayFront + 1, bayBack - 1]) box((bayLeft + bayRight) / 2, y - 0.12, d, 4.2, 0.24, 2, trim);
    const startD = i % 2 ? bayBack - 2 : bayFront + 2;
    const endD = i % 2 ? bayFront + 2 : bayBack - 2;
    for (const a of [9.35, 11.25]) {
      const from = new THREE.Vector3(a, lower, startD), to = new THREE.Vector3(a, y, endD);
      for (const part of buildEscalator(from, to, ctx.quality)) {
        if (part.walkableOnly || part.soffit || part.material === "lampOk" || part.material === "lampNo") continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(part.position, 3));
        g.setAttribute("normal", new THREE.Float32BufferAttribute(part.normal, 3));
        const color = new THREE.Color(part.material === "escStep" || part.material === "rubber" ? 0x414344 : 0x8e9394);
        g.setAttribute("color", new THREE.Float32BufferAttribute(Array.from({ length: part.position.length / 3 }, () => color.toArray()).flat(), 3));
        (part.material === "glass" ? glazing : solids).push(g);
      }
    }
    lower = y;
  }
  const escalator = mat(0xffffff);
  escalator.vertexColors = true;
  mesh(mergeGeometries(solids), escalator).name = "fountain-plaza-rear-escalators";
  mesh(mergeGeometries(glazing), glass);
  for (const g of [...solids, ...glazing]) g.dispose();

  return {
    root, walkable, colliders, cameraBlockers,
    dispose() {
      root.removeFromParent();
      root.traverse(o => { if ((o as T.Mesh).isMesh) (o as T.Mesh).geometry.dispose(); });
      for (const material of materials) material.dispose();
      texture.dispose();
    },
  };
}
