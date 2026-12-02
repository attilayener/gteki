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

  const materials: T.MeshBasicMaterial[] = [], textures: T.Texture[] = [];
  const mat = (color: number, opacity = 1) => {
    const material = new THREE.MeshBasicMaterial({ color, fog: false, toneMapped: false, side: THREE.DoubleSide, opacity, transparent: opacity < 1, depthWrite: opacity === 1 });
    materials.push(material);
    return material;
  };
  const painted = (width: number, height: number, draw: (paint: CanvasRenderingContext2D) => void, repeat?: PlanPoint) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    draw(canvas.getContext("2d")!);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    if (repeat) {
      texture.wrapS = THREE.RepeatWrapping;
      if (repeat[1] !== 1) texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(...repeat);
      texture.anisotropy = 4;
    }
    textures.push(texture);
    const material = mat(0xffffff);
    material.map = texture;
    return material;
  };
  const stone = mat(0xe4ddcf), wall = mat(0xe8e3d9), trim = mat(0x797e7d);
  const fascia = mat(0xfaf9f3), soffit = mat(0xe9dec9), glass = mat(0xadd1d5, 0.18);
  const cap = mat(0xf6ffff), warmLight = mat(0xfff3d4);
  const downlight = painted(64, 64, paint => {
    // Repeat the depato's 4.4 m baked downlight pools under the gallery slabs.
    const pool = paint.createRadialGradient(32, 32, 0, 32, 32, 31);
    pool.addColorStop(0, "#fff9e9");
    pool.addColorStop(0.45, "#f8ecd8");
    pool.addColorStop(1, "#ddd2bf");
    paint.fillStyle = pool;
    paint.fillRect(0, 0, 64, 64);
  }, [1 / 4.4, 1 / 4.4]);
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
  const rail = (a: PlanPoint, b: PlanPoint, y: number, top = trim) => {
    const pane = bar(a, b, y + 0.56, 1.06, 0.035, glass);
    bar(a, b, y + 1.075, 0.05, 0.075, top);
    bar(a, b, y + 0.07, 0.055, 0.055, trim);
    const panels = Math.ceil(Math.hypot(a[0] - b[0], a[1] - b[1]) / 2.1);
    for (let i = 0; i < panels; i++) {
      const t = i / panels;
      box(a[0] + (b[0] - a[0]) * t, y + 0.56, a[1] + (b[1] - a[1]) * t, 0.049, 1.05, 0.049, trim);
    }
    return pane;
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
  const diamond = (paint: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) => {
    paint.beginPath();
    paint.moveTo(x - w, y);
    paint.lineTo(x, y - h);
    paint.lineTo(x + w, y);
    paint.lineTo(x, y + h);
    paint.closePath();
    paint.fill();
  };
  const stageTop = painted(128, 128, paint => {
    paint.fillStyle = "#fbf8ed";
    paint.fillRect(0, 0, 128, 128);
    paint.fillStyle = "#5dabc8";
    diamond(paint, 64, 64, 63, 63);
    paint.strokeStyle = "#d6d9ce";
    paint.stroke();
  }, [1 / 1.12, 1 / 1.12]);
  const stageEdge = painted(128, 128, paint => {
    paint.fillStyle = "#c8bdac";
    paint.fillRect(0, 0, 128, 128);
    // The tile border turns down the upper riser where the follow camera can see it.
    paint.fillStyle = "#f2ede1";
    paint.fillRect(0, 72, 128, 18);
    paint.fillStyle = "#5dabc8";
    diamond(paint, 64, 81, 62, 8);
  }, [1 / 0.42, 1]);
  const stage = plate([...curve(0), [7, 4.8], [-7, 4.8]], 0, [stageTop, stageEdge], undefined, 0.7);
  stage.name = "fountain-plaza-stage";
  walkable.push(stage);
  const guard = rail([-7, 4.8], [7, 4.8], 0.7, cap);
  guard.name = "fountain-plaza-basin-guard";
  colliders.push(guard);
  const treadDepth = 0.36;
  const riser = mat(0xc8bdac);
  for (let i = 0; i < 4; i++) {
    const tread = plate([...curve((4 - i) * treadDepth), ...curve((3 - i) * treadDepth).reverse()], 0,
      [stone, riser], undefined, 0.14 * (i + 1));
    walkable.push(tread);
  }
  // SOURCED area, ESTIMATED outline: 104 m², meeting the curve and open to Ōdōri.
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202607.pdf#page=16
  const audienceEdge = curve(treadDepth * 4, 6.5);
  const meanFront = audienceEdge.slice(1).reduce((sum, p, i) => sum + (p[1] + audienceEdge[i]![1]) / 2, 0)
    / (audienceEdge.length - 1);
  const audienceBack = meanFront - 8;
  const audienceTile = painted(192, 192, paint => {
    const tiles = ["#d3c4a9", "#eee4d0", "#b7ad9d", "#686d6b"];
    for (let row = 0; row < 6; row++) {
      for (let col = 0; col < 6; col++) {
        const ring = Math.abs(col - 2.5) + Math.abs(row - 2.5);
        paint.fillStyle = tiles[ring === 3 ? 3 : ring === 1 ? 2 : (row + col) % 2]!;
        paint.fillRect(col * 32, row * 32, 32, 32);
        paint.strokeStyle = "#c9bcaa";
        paint.strokeRect(col * 32, row * 32, 32, 32);
      }
    }
  }, [1 / 2.4, 1 / 2.4]);
  plate([...audienceEdge, [6.5, audienceBack], [-6.5, audienceBack]], 0.008, audienceTile);

  const foliage = [0x25472e, 0x396539, 0x60884a];
  const flowers = [0xd94a4c, 0xffc552, 0xffeee5, 0xdf708a, 0xffa84d, 0xf9dfae];
  const leafClusters = 18;
  const planting = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 5), mat(0xffffff), (leafClusters + flowers.length * 6) * 2);
  root.add(planting);
  const plant = new THREE.Object3D();
  let plantIndex = 0;
  const cluster = (x: number, y: number, z: number, w: number, h: number, d: number, color: number) => {
    plant.position.set(x, y, z);
    plant.scale.set(w, h, d);
    plant.rotation.y = plantIndex * 2.4;
    plant.updateMatrix();
    planting.setColorAt(plantIndex, new THREE.Color(color));
    planting.setMatrixAt(plantIndex++, plant.matrix);
  };
  for (const side of [-1, 1]) {
    const bowl = mesh(new THREE.CylinderGeometry(0.85, 0.75, 0.46, 24), fascia);
    bowl.position.set(side * 7.35, 0.23, -1.75);
    bowl.scale.z = 1.65;
    colliders.push(bowl);
    for (let i = 0; i < leafClusters; i++) {
      const r = Math.sqrt(i / leafClusters), angle = i * 2.4;
      cluster(side * 7.35 + r * 0.71 * Math.cos(angle), 0.55 + (1 - r) * 0.2,
        -1.75 + r * 1.24 * Math.sin(angle), 0.31, 0.18, 0.37, foliage[i % foliage.length]!);
    }
    for (const [i, color] of flowers.entries()) {
      const a = side * 7.35 + (i % 2 ? 0.32 : -0.32), d = -2.65 + i * 0.36;
      const y = 0.76 + 0.16 * Math.sin(i * Math.PI / 5);
      for (let petal = 0; petal < 5; petal++) {
        const angle = petal * 2 * Math.PI / 5;
        cluster(a + 0.07 * Math.cos(angle), y, d + 0.07 * Math.sin(angle), 0.067, 0.038, 0.067, color);
      }
      cluster(a, y + 0.035, d, 0.044, 0.03, 0.044, 0xf2bf59);
    }
  }

  // SOURCED: 15.36 × 4.32 m LED in a pale architectural opening with support below.
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202607.pdf#page=17
  // https://prtimes.jp/main/html/rd/p/000001144.000020364.html
  // The 3.67 m opening is a guide, not a B1 datum. Lower the panel to just above the guard.
  const screen = 10.55;
  const screenBottom = 1.98, screenHeight = 4.32, screenWidth = 16.2;
  const screenY = screenBottom + screenHeight / 2;
  box(0, screenY, screen, screenWidth, screenHeight, 0.15, mat(0x202b35)).name = "fountain-plaza-led";
  colliders.push(box(0, screenY, screen + 0.32, 16.4, 4.34, 0.54, trim));
  box(0, screenBottom + screenHeight + 0.22, screen + 0.15, 16.65, 0.44, 0.86, fascia);
  colliders.push(box(0, screenBottom - 0.39, screen + 0.15, 16.5, 0.78, 0.86, mat(0x363f42)));
  for (const side of [-1, 1]) {
    colliders.push(box(side * 8.54, 4.575, screen + 0.17, 0.62, 9.15, 0.88, fascia));
  }

  // SOURCED glazing and trusses, with an ESTIMATED 15 m height above B1.
  // https://www.lfj.jp/lfj_2018/event/article_10_t_03.html
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202505.pdf#page=17
  const roof = 15, shellDepth = back - front, shellWidth = right - left;
  const roofGlass = mat(0xe2f1fb, 0.44);
  const skylight: PlanPoint[] = [[-9.6, -13], [9.6, -13], [9.6, 11], [-9.6, 11]];
  colliders.push(plate(footprint, roof, fascia, skylight, 0.16));
  colliders.push(plate(skylight, roof + 0.15, mat(0xfffefe)));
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
  const shopInterior = painted(64, 64, paint => {
    const wash = paint.createRadialGradient(32, 14, 2, 32, 14, 54);
    wash.addColorStop(0, "#fff8e1");
    wash.addColorStop(0.55, "#e9cda4");
    wash.addColorStop(1, "#b89570");
    paint.fillStyle = wash;
    paint.fillRect(0, 0, 64, 64);
  });
  const shopGlass = mat(0xb6cdd0, 0.14), display = mat(0xb99871);
  const shopSigns = [
    ["KISO PAPER", "#385e59"], ["MELLOW FIG", "#8a574c"],
    ["NAGI LOOM", "#475c76"], ["COPPER SEED", "#78654d"],
  ].map(([name, color]) => painted(256, 48, paint => {
    paint.fillStyle = color!;
    paint.fillRect(0, 0, 256, 48);
    paint.fillStyle = "#fff8eb";
    paint.textAlign = "center";
    paint.textBaseline = "middle";
    paint.font = "600 24px sans-serif";
    paint.fillText(name!, 128, 24);
  }));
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
    bar(at(-width * 0.42, 0.45), at(width * 0.42, 0.45), y + height - 0.50, 0.04, 0.12, warmLight);
    for (const side of [-1, 1]) {
      bar(at(side * width / 2), at(side * width / 2, depth), y + height / 2, height, 0.19, fascia);
    }
    const shopSign = mesh(new THREE.PlaneGeometry(2.1, 0.32), shopSigns[Math.abs(Math.round(a + d + y)) % shopSigns.length]!);
    const [sx, sz] = at(0, -0.122);
    shopSign.position.set(sx, y + height - 0.22, sz);
    shopSign.rotation.y = -Math.atan2(along[1], along[0]);
    if (along[0] * inward[1] - along[1] * inward[0] < 0) shopSign.rotation.y += Math.PI;
    bar(at(-width * 0.34, depth - 0.32), at(width * 0.34, depth - 0.32), y + 0.38, 0.76, 0.50, display);
    bar(at(-width * 0.34, depth - 0.31), at(width * 0.34, depth - 0.31), y + 0.79, 0.06, 0.53, warmLight);
    if (open) return;
    const pane = bar(start, end, y + (height - 0.44) / 2, height - 0.44, 0.035, shopGlass);
    for (const side of [-1, 1]) {
      bar(at(side * width / 6, -0.035), at(side * width / 6, 0.035), y + (height - 0.44) / 2, height - 0.44, 0.055, trim);
    }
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

  const signMaterial = painted(576, 100, paint => {
    paint.fillStyle = LANDMARK_SIGN.band;
    paint.fillRect(0, 0, 576, 100);
    paint.fillStyle = LANDMARK_SIGN.letters;
    paint.textAlign = "center";
    paint.font = '600 49px "GTEki Sign JP", sans-serif';
    paint.fillText(names[0]!.text, 288, 55);
    paint.font = "600 24px sans-serif";
    paint.fillText(names[1]!.text.toUpperCase(), 288, 85);
  });
  const sign = mesh(new THREE.PlaneGeometry(5.7, 0.93), signMaterial);
  sign.name = "fountain-plaza-entry-sign";
  sign.position.set(0, 2.93, lintel - 0.10);

  // SOURCED: the escalators are behind the stage, screen and rear service rooms.
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202607.pdf#page=16
  // ASSUMED: 4.2 × 13 m rear-right bay and a viewing gap beside the screen.
  const bayLeft = 8.2, bayRight = 12.4, bayFront = 13, bayBack = 26;
  const corner = (start: PlanPoint, control1: PlanPoint, control2: PlanPoint, end: PlanPoint): PlanPoint[] =>
    new THREE.CubicBezierCurve(new THREE.Vector2(...start), new THREE.Vector2(...control1),
      new THREE.Vector2(...control2), new THREE.Vector2(...end)).getPoints(6).map(p => [p.x, p.y]);
  const well: PlanPoint[] = [
    ...corner([6.4, wellFront], [7.1, wellFront], [wellHalf, -11.5], [wellHalf, -10.8]),
    [wellHalf, wellBack], [bayRight, wellBack], [bayRight, bayBack],
    [bayLeft, bayBack], [bayLeft, wellBack],
    ...corner([-6.4, wellBack], [-7.1, wellBack], [-wellHalf, 9.1], [-wellHalf, 8.4]),
    ...corner([-wellHalf, -10.8], [-wellHalf, -11.5], [-7.1, wellFront], [-6.4, wellFront]),
  ];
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
    const gallery = plate(footprint, y - 0.52, [downlight, fascia], well, 0.52);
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
      planting.dispose();
      for (const material of materials) material.dispose();
      for (const texture of textures) texture.dispose();
    },
  };
}
