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
// ASSUMED (#1): 24 × 30 m clipped well with 3.5 m galleries on 4.5 m Alpa levels.
const left = -15.5, right = 15.5, front = -19.5, back = 17.5;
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
  const stone = mat(0xb8b6b0), wall = mat(0xa6a5a0), trim = mat(0x696c6d);
  const glass = mat(0xabbec2, 0.35);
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

  // ASSUMED (#2–3): a 6.28 m semicircle, low rim and still water 0.08 m below B1.
  const basin: PlanPoint[] = Array.from({ length: 33 }, (_, i) => {
    const angle = Math.PI * i / 32;
    return [6.28 * Math.cos(angle), 11.5 - 6.28 * Math.sin(angle)];
  });
  const floor = plate(footprint, 0, stone, basin);
  floor.name = "fountain-plaza-B1-floor";
  walkable.push(floor);
  plate(basin, -0.08, mat(0x687f86)).name = "fountain-plaza-water";
  basin.forEach((p, i) => colliders.push(bar(p, basin[(i + 1) % basin.length]!, 0.06, 0.28, 0.16, trim)));

  // ASSUMED (#2–3): 14 × 7 m stage, 0.45 m rise and three 0.15 m risers in a 1 m zone.
  // The 13 × 8 m audience rectangle (d=-11…-3) and the side bypasses share the dry B1 plate.
  const curve = (offset: number): PlanPoint[] => Array.from({ length: 17 }, (_, i) => {
    const a = (i - 8) / 8;
    return [7 * a, -2 + 1.5 * a * a - offset];
  });
  const stageTop = mat(0xc6c3b8), stageEdge = mat(0x8b8982);
  const stage = plate([...curve(0), [7, 5], [-7, 5]], 0, [stageTop, stageEdge], undefined, 0.45);
  stage.name = "fountain-plaza-stage";
  walkable.push(stage);
  for (let i = 0; i < 3; i++) {
    const tread = plate([...curve(1 - i / 3), ...curve(1 - (i + 1) / 3).reverse()], 0,
      [stageTop, stageEdge], undefined, 0.15 * (i + 1));
    walkable.push(tread);
  }
  // ASSUMED (#2–3): dark 15.36 × 4.32 m LED panel, bottom 2.60 m above B1.
  box(0, 4.76, 11.62, 15.36, 4.32, 0.15, mat(0x25292c)).name = "fountain-plaza-led";

  // ASSUMED (#4): opaque truss ceiling at renderer Y=44.50 with pale daylight panels.
  const roof = 44.50 - base;
  colliders.push(box(0, roof + 0.1, -1, 31, 0.2, 37, wall));
  const panel = mat(0xe0e1de);
  for (const d of [-12, -5, 2, 9]) {
    box(0, roof - 0.04, d, 21, 0.08, 4.8, panel);
    box(0, roof - 0.78, d - 2.5, 29, 0.12, 0.13, trim);
    box(0, roof - 0.09, d - 2.5, 29, 0.12, 0.13, trim);
    for (let a = -14; a < 14; a += 3.5) {
      const brace = box(a + 1.75, roof - 0.43, d - 2.5, Math.hypot(3.5, 0.69), 0.075, 0.09, trim);
      brace.rotation.z = Math.atan2(a % 7 === 0 ? 0.69 : -0.69, 3.5);
    }
  }

  // ASSUMED (#10, #12): 6 m arcade opening and lintel with the shared landmark sign palette.
  const lintel = -16, openingHeight = 2.42, arcadeHeight = 3.45;
  const arcadeDepth = lintel - front;
  colliders.push(box(0, arcadeHeight + 0.09, (front + lintel) / 2, 31, 0.18, arcadeDepth, wall));
  for (const side of [-1, 1]) {
    colliders.push(box(side * 9.25, arcadeHeight / 2, lintel, 12.5, arcadeHeight, 0.18, wall));
    colliders.push(box(side * 3.09, arcadeHeight / 2, (front + lintel) / 2, 0.18, arcadeHeight, arcadeDepth, wall));
    colliders.push(box(side * 15.5, roof / 2, -1, 0.18, roof, 37, wall));
  }
  colliders.push(box(0, (openingHeight + arcadeHeight) / 2, lintel, 6, arcadeHeight - openingHeight, 0.18, trim));
  colliders.push(box(0, roof / 2, back, 31, roof, 0.18, wall));
  colliders.push(box(0, (roof + arcadeHeight) / 2, front, 31, roof - arcadeHeight, 0.18, wall));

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

  // ASSUMED (#1, #5): the well extends into a 4.2 × 13 m rear-right escalator bay.
  const bayLeft = 7.8, bayRight = 12, bayFront = 4, bayBack = 17;
  const well: PlanPoint[] = [
    [-11, -16], [11, -16], [12, -15], [bayRight, bayBack], [bayLeft, bayBack],
    [bayLeft, 14], [-11, 14], [-12, 13], [-12, -15],
  ];
  const rail = (a: PlanPoint, b: PlanPoint, y: number) => {
    const pane = bar(a, b, y + 0.56, 1.06, 0.035, glass);
    bar(a, b, y + 1.075, 0.05, 0.075, trim);
    return pane;
  };
  colliders.push(rail([bayLeft, bayFront], [bayRight, bayFront], 0));
  colliders.push(rail([bayLeft, bayFront], [bayLeft, bayBack], 0));
  colliders.push(rail([bayRight, bayFront], [bayRight, bayBack], 0));
  colliders.push(rail([bayRight, bayBack], [bayLeft, bayBack], 0));

  const solids: T.BufferGeometry[] = [], glazing: T.BufferGeometry[] = [];
  let lower = 0;
  for (const [i, level] of ["1F", "2F", "3F"].entries()) {
    const y = layout.height(level) - base;
    const gallery = plate(footprint, y - 0.28, [stone, trim], well, 0.28);
    gallery.name = `fountain-plaza-gallery-${level}`;
    cameraBlockers.push(gallery);
    well.forEach((p, j) => cameraBlockers.push(rail(p, well[(j + 1) % well.length]!, y)));
    for (const d of [bayFront + 1, bayBack - 1]) box(9.9, y - 0.12, d, 4.2, 0.24, 2, trim);
    const startD = i % 2 ? bayBack - 2 : bayFront + 2;
    const endD = i % 2 ? bayFront + 2 : bayBack - 2;
    for (const a of [8.95, 10.85]) {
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
