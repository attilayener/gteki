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

  const materials: T.Material[] = [], textures: T.Texture[] = [];
  const mat = (color: number, opacity = 1) => {
    const material = new THREE.MeshBasicMaterial({ color, fog: false, toneMapped: false, side: THREE.DoubleSide, opacity, transparent: opacity < 1, depthWrite: opacity === 1 });
    materials.push(material);
    return material;
  };
  const time = { value: 0 };
  const animated = (fragment: string, transparent = false) => {
    const material = new THREE.ShaderMaterial({
      uniforms: { time },
      vertexShader: /* glsl */ `
        varying vec2 texel;
        varying vec3 viewNormal;
        void main() {
          texel = uv;
          viewNormal = normalMatrix * normal;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float time;
        varying vec2 texel;
        varying vec3 viewNormal;
        void main() {
          ${fragment}
          #include <colorspace_fragment>
        }`,
      toneMapped: false, side: transparent ? THREE.FrontSide : THREE.DoubleSide, transparent, depthWrite: !transparent,
    });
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
  const stone = mat(0xf0e8d8), wall = mat(0xf4ede0), trim = mat(0x797e7d);
  const fascia = mat(0xfaf9f3), glass = mat(0xadd1d5, 0.18);
  const cap = mat(0xf6ffff), warmLight = mat(0xfff3d4);
  const downlight = painted(64, 64, paint => {
    // Repeat the depato's 4.4 m baked downlight pools under the gallery slabs.
    const pool = paint.createRadialGradient(32, 32, 0, 32, 32, 31);
    pool.addColorStop(0, "#fff9e9");
    pool.addColorStop(0.48, "#fcebd0");
    pool.addColorStop(0.75, "#f2ddbf");
    pool.addColorStop(1, "#a28a73");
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
  const paving = painted(256, 256, paint => {
    const stone = ["#eee9e0", "#f2ede5", "#ede9e1", "#f2ece1"];
    paint.fillStyle = "#c3baad";
    paint.fillRect(0, 0, 256, 256);
    for (let row = 0; row < 4; row++) {
      for (let col = -1; col < 4; col++) {
        const x = col * 64 + (row % 2) * 32, y = row * 64;
        paint.fillStyle = stone[(row * 3 + col + 4) % stone.length]!;
        paint.fillRect(x + 2, y + 2, 60, 60);
        // A broad satin highlight and a narrow bevel baked into each stone.
        const satin = paint.createLinearGradient(x, y, x + 64, y + 64);
        satin.addColorStop(0, "rgba(255,252,245,0.44)");
        satin.addColorStop(0.52, "rgba(255,255,255,0)");
        satin.addColorStop(1, "rgba(127,119,108,0.10)");
        paint.fillStyle = satin;
        paint.fillRect(x + 2, y + 2, 60, 60);
        paint.fillStyle = "#f3eee4";
        paint.fillRect(x + 2, y + 2, 60, 1);
      }
    }
  }, [1 / 2.4, 1 / 2.4]);
  // Desktop grades the whole frame, while the low tier displays this unlit material directly.
  paving.color.setHex(ctx.quality === "low" ? 0xeaecef : 0xb5b5b5);
  paving.map!.anisotropy = 16;
  const floor = plate(footprint, 0, paving, rim);
  floor.name = "fountain-plaza-B1-floor";
  walkable.push(floor);
  colliders.push(plate(rim, 0, [fascia, trim], basin(0.18), 0.94));
  const water = animated(/* glsl */ `
    float waves = sin(texel.x * 4.0 + texel.y * 6.0 - time * 1.6);
    waves += 0.7 * sin(texel.y * 13.0 - texel.x * 2.8 + time * 2.0);
    float ripple = smoothstep(0.18, 1.5, waves);
    gl_FragColor = vec4(mix(vec3(0.055, 0.22, 0.25), vec3(0.20, 0.44, 0.47), ripple), 1.0);
  `);
  const waterline = 0.82;
  plate(basin(0.16), waterline, water).name = "fountain-plaza-water";
  const stream = animated(/* glsl */ `
    float angle = texel.x * 6.2831853;
    float rise = texel.y * 23.0 - time * 15.0;
    float strands = sin(angle * 9.0 + 0.38 * sin(rise)) * sin(angle * 5.0 - rise * 0.31);
    float streak = smoothstep(-0.25, 0.78, strands) * (0.65 + 0.35 * sin(rise + angle * 3.0));
    float facing = abs(normalize(viewNormal).z);
    float edge = smoothstep(0.13, 0.89, facing + strands * 0.13);
    float breakup = 1.0 - smoothstep(0.69, 0.87, texel.y + 0.12 * strands);
    float core = smoothstep(0.30, 0.83, facing);
    vec3 water = mix(vec3(0.53, 0.78, 0.83), vec3(2.25, 2.28, 2.30) * (0.88 + 0.12 * streak), core);
    gl_FragColor = vec4(water, breakup * mix(edge * 0.55, 0.98, core));
  `, true);
  const nozzles: [number, number, number, number][] = [
    [-6.05, 7.8, 3.0, 0.17], [-4.55, 7.5, 5.3, 0.20], [-3.05, 7.1, 3.95, 0.17],
    [-1.55, 6.8, 5.65, 0.20], [0, 7.1, 6.5, 0.23], [1.55, 6.8, 5.65, 0.20],
    [3.05, 7.1, 3.95, 0.17], [4.55, 7.5, 5.3, 0.20], [6.05, 7.8, 3.0, 0.17],
  ];
  const jets = nozzles.map(([a, d, height, radius]) => {
    const jet = mesh(new THREE.CylinderGeometry(radius * 0.38, radius * 1.5, 1, 12, 1, true), stream);
    return { jet, a, d, height, radius };
  });

  const dropCanvas = document.createElement("canvas");
  dropCanvas.width = dropCanvas.height = 32;
  const paint = dropCanvas.getContext("2d")!;
  paint.translate(16, 16);
  paint.scale(0.52, 1);
  const drop = paint.createRadialGradient(0, 0, 0, 0, 0, 16);
  drop.addColorStop(0, "rgba(255,255,255,1)");
  drop.addColorStop(0.45, "rgba(255,255,255,0.72)");
  drop.addColorStop(1, "rgba(255,255,255,0)");
  paint.fillStyle = drop;
  paint.fillRect(-16, -16, 32, 32);
  const dropTexture = new THREE.CanvasTexture(dropCanvas);
  textures.push(dropTexture);

  // One point cloud for all the short arcs that peel away from the jet tips.
  const dropsPerJet = 52;
  const drops = Array.from({ length: dropsPerJet }, (_, i) => {
    const angle = i * 2.399963;
    const spread = 1.25 + (i % 7) * 0.62;
    return { x: Math.cos(angle) * spread, z: Math.sin(angle) * spread, lift: 0.85 + (i % 5) * 0.075 };
  });
  const dropGeometry = new THREE.BufferGeometry();
  const dropPositions = new THREE.BufferAttribute(new Float32Array(jets.length * dropsPerJet * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const dropColors = new THREE.BufferAttribute(new Float32Array(jets.length * dropsPerJet * 4).fill(1), 4).setUsage(THREE.DynamicDrawUsage);
  dropGeometry.setAttribute("position", dropPositions);
  dropGeometry.setAttribute("color", dropColors);
  dropGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 5, 7.3), 8);
  const spray = new THREE.PointsMaterial({
    color: 0xf1fcff, map: dropTexture, size: 0.19, vertexColors: true,
    transparent: true, depthWrite: false, toneMapped: false, fog: false,
  });
  materials.push(spray);
  root.add(new THREE.Points(dropGeometry, spray));

  const update = (_dt: number, elapsed: number) => {
    time.value = elapsed;
    jets.forEach(({ jet, a, d, height, radius }, i) => {
      const h = height * (0.87 + 0.13 * Math.sin(elapsed * (2.1 + i % 3 * 0.32) + i * 1.7));
      jet.scale.y = h;
      jet.position.set(a, waterline + h / 2, d);
      drops.forEach(({ x, z, lift }, j) => {
        const cycle = elapsed * 1.48 + j / dropsPerJet + i * 0.37;
        const age = cycle - Math.floor(cycle);
        const index = i * dropsPerJet + j;
        const y = waterline + h * (0.72 + (j % 4) * 0.025 + lift * age * (1.18 - age));
        dropPositions.setXYZ(index, a + x * radius * age, y, d + z * radius * age);
        dropColors.setW(index, 0.72 * Math.sin(Math.PI * age));
      });
    });
    dropPositions.needsUpdate = dropColors.needsUpdate = true;
  };
  update(0, 0);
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
    paint.fillStyle = "#b6c9cb";
    paint.fillRect(0, 82, 128, 8);
  }, [1, 1]);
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
  const audienceTile = paving.clone();
  audienceTile.color.setHex(0xf8f6f1).multiply(paving.color);
  materials.push(audienceTile);
  plate([...audienceEdge, [6.5, audienceBack], [-6.5, audienceBack]], 0.008, audienceTile);

  const foliage = [0x24482f, 0x355c35, 0x4e7541, 0x65874a];
  const flowers = [0xe83724, 0xc82019, 0xf14c2b, 0xffcf29, 0xf4a81e];
  const leafClusters = 36, blooms = 22;
  const planterStone = painted(256, 64, paint => {
    const cladding = ["#a79882", "#bcad96", "#d4c3a9", "#b6a38a"];
    for (let panel = 0; panel < 12; panel++) {
      const x = panel * 256 / 12;
      paint.fillStyle = cladding[(panel * 7 + Math.floor(panel / 3)) % cladding.length]!;
      paint.fillRect(x, 0, 256 / 12, 64);
      paint.fillStyle = "#9a8c78";
      paint.fillRect(x, 0, 1, 64);
    }
    paint.fillStyle = "#dbcbb2";
    paint.fillRect(0, 0, 256, 8);
    paint.fillStyle = "#988a74";
    paint.fillRect(0, 55, 256, 9);
  });
  const tiers = [
    { top: 0.46, height: 0.46, width: 0.85, length: 1.65, d: -1.75 },
    { top: 0.84, height: 0.38, width: 0.62, length: 1.52, d: -1.49 },
    { top: 1.17, height: 0.33, width: 0.44, length: 1.30, d: -1.28 },
  ];
  const planting = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 6, 4), mat(0xffffff), (leafClusters + blooms * 6) * tiers.length * 2);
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
    for (const [tier, { top, height, width, length, d }] of tiers.entries()) {
      const a = side * 7.35;
      const bowl = mesh(new THREE.CylinderGeometry(width, width - 0.10, height, 24), planterStone);
      bowl.position.set(a, top - height / 2, d);
      bowl.scale.z = length;
      if (tier === 0) colliders.push(bowl);
      const foliageStart = tier === 2 ? 0 : Math.PI;
      const foliageArc = tier === 2 ? 2 * Math.PI : Math.PI;
      for (let i = 0; i < leafClusters; i++) {
        const angle = foliageStart + foliageArc * (i + 0.5) / leafClusters;
        const radius = (0.71 + 0.22 * Math.sin(i * 4.1)) * width;
        cluster(a + radius * Math.cos(angle), top + 0.05 + 0.02 * Math.sin(i * 3.1),
          d + radius * length * Math.sin(angle), 0.16, 0.07, 0.12, foliage[(i + tier) % foliage.length]!);
      }
      for (let i = 0; i < blooms; i++) {
        const angle = foliageStart + foliageArc * (i + 0.5) / blooms;
        const radius = width * (tier === 2 ? 0.44 + 0.40 * (i % 2) : 0.72 + 0.19 * (i % 2));
        const bloomX = a + radius * Math.cos(angle), bloomZ = d + radius * length * Math.sin(angle);
        const y = top + 0.13 + 0.02 * Math.sin(i * 3.3);
        const color = flowers[(Math.floor(i / 3) + tier * 2 + (side === 1 ? 1 : 0)) % flowers.length]!;
        for (let petal = 0; petal < 5; petal++) {
          const petalAngle = petal * 2 * Math.PI / 5 + i * 2.4;
          cluster(bloomX + 0.056 * Math.cos(petalAngle), y + 0.039 * Math.sin(petalAngle),
            bloomZ + 0.052 * Math.sin(petalAngle), 0.054, 0.028, 0.051, color);
        }
        cluster(bloomX, y + 0.022, bloomZ, 0.030, 0.022, 0.032, 0xffdf69);
      }
    }
  }

  // SOURCED: 15.36 × 4.32 m LED in a pale architectural opening with support below.
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202607.pdf#page=17
  // https://prtimes.jp/main/html/rd/p/000001144.000020364.html
  // The 3.67 m opening is a guide, not a B1 datum. Lower the panel to just above the guard.
  const screen = 10.55;
  const screenBottom = 1.98, screenHeight = 4.32, screenWidth = 16.2;
  const screenY = screenBottom + screenHeight / 2;
  box(0, screenY, screen, screenWidth, screenHeight, 0.15, mat(0x202b35));
  const led = animated(/* glsl */ `
    vec2 p = texel * vec2(${(screenWidth - 0.11) / (screenHeight - 0.11)}, 1.0);
    float wash = 0.5 + 0.5 * sin(p.x * 1.8 + p.y * 2.4 - time * 0.13);
    float light = 0.78 * smoothstep(0.0, 1.0, p.y) + 0.22 * wash;
    vec3 colour = mix(vec3(0.008, 0.29, 0.57), vec3(0.018, 0.59, 0.74), light);
    float emitter = 0.0;
    for (int layer = 0; layer < 3; layer++) {
      float nearLayer = float(layer);
      float laneWidth = 0.23 + nearLayer * (0.055 + 0.050 * nearLayer);
      float offset = nearLayer * 0.43;
      float lane = floor(p.x / laneWidth + offset);
      float seed = fract(sin(lane * 23.17 + nearLayer * 61.31 + 1.2) * 4871.31);
      float phase = lane * 0.618034 + nearLayer * 0.37;
      float rise = fract(phase + time * (0.09 + 0.02 * seed + nearLayer * 0.023));
      float centreX = (lane + 0.5 - offset) * laneWidth;
      centreX += (0.018 + 0.009 * nearLayer) * sin(time * 0.90 + lane * 1.95);
      vec2 delta = p - vec2(centreX, rise * 1.38 - 0.19);
      float radius = 0.033 + nearLayer * (0.020 + 0.010 * nearLayer) + (0.022 + 0.008 * nearLayer) * seed;
      float fromCentre = length(delta) / radius;
      float disc = 1.0 - smoothstep(0.87, 1.12, fromCentre);
      float rim = smoothstep(0.64, 0.88, fromCentre) * disc;
      vec3 hue = 0.47 + 0.40 * cos(6.2831853 * (seed + vec3(0.0, 0.67, 0.33)));
      colour = mix(colour, mix(hue, vec3(0.47, 0.88, 0.94), 0.30), disc * (0.20 + 0.54 * rim));
      float glint = 1.0 - smoothstep(0.03, 0.37, length(delta / radius - vec2(-0.50, 0.57)));
      colour = mix(colour, vec3(1.25, 1.20, 1.23), glint * 0.92);
      emitter = max(emitter, glint);
    }
    gl_FragColor = vec4(colour, 1.0 + emitter);
  `);
  const picture = mesh(new THREE.PlaneGeometry(screenWidth - 0.11, screenHeight - 0.11), led);
  picture.position.set(0, screenY, screen - 0.077);
  picture.name = "fountain-plaza-led";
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
  const roofGlass = painted(128, 128, paint => {
    const daylight = paint.createLinearGradient(0, 0, 128, 128);
    daylight.addColorStop(0, "#ecf5f8");
    daylight.addColorStop(0.53, "#ffffff");
    daylight.addColorStop(1, "#c9e1ed");
    paint.fillStyle = daylight;
    paint.fillRect(0, 0, 128, 128);
  }, [1 / 1.6, 1 / 2]);
  const mullion = mat(0x7d8b8b), truss = mat(0xc7cecb);
  const skylight: PlanPoint[] = [[-9.6, -13], [9.6, -13], [9.6, 11], [-9.6, 11]];
  colliders.push(plate(footprint, roof, fascia, skylight, 0.16));
  colliders.push(plate(skylight, roof + 0.15, roofGlass));
  for (let i = -6; i <= 6; i++) {
    box(i * 1.6, roof - 0.04, -1, 0.085, 0.12, 24, mullion);
  }
  for (let i = 0; i <= 12; i++) {
    box(0, roof - 0.04, -13 + i * 2, 19.2, 0.12, 0.085, mullion);
  }
  for (const d of [-13, -9, -5, -1, 3, 7, 11]) {
    box(0, roof - 0.72, d, 19.2, 0.14, 0.15, truss);
    for (let i = 0; i < 6; i++) {
      const brace = box(-8 + i * 3.2, roof - 0.38, d, Math.hypot(3.2, 0.68), 0.085, 0.10, truss);
      brace.rotation.z = Math.atan2(i % 2 ? -0.68 : 0.68, 3.2);
    }
  }

  // ESTIMATED: generic shop bays flank Ōdōri, with a dry passage on the stage-facing left.
  // https://co.sunshinecity.co.jp/fountain/
  // https://dareae.info/access-sunshine-city/
  const shopGlass = mat(0xb6cdd0, 0.045), display = mat(0x9a5d3b), shopFrame = mat(0x494039);
  const shopFloor = mat(0xf1cf9c), reveal = mat(0x654d3d);
  const shopCeiling = painted(96, 96, paint => {
    const wash = paint.createRadialGradient(48, 48, 4, 48, 48, 58);
    wash.addColorStop(0, "#fff8e5");
    wash.addColorStop(0.58, "#f6deb9");
    wash.addColorStop(1, "#bb906d");
    paint.fillStyle = wash;
    paint.fillRect(0, 0, 96, 96);
  });
  const shops = [
    { name: "書店", color: "#366a56", goods: ["#eee0b1", "#cc8a4a", "#567b6e"] },
    { name: "カフェ", color: "#9a534d", goods: ["#f8dfb2", "#ab5a4d", "#dcaa64"] },
    { name: "服飾", color: "#405f84", goods: ["#f1d0b7", "#547591", "#a87764"] },
    { name: "雑貨", color: "#866342", goods: ["#e8bea1", "#b5783a", "#697a50"] },
  ].map(({ name, color, goods }) => ({
    goods: goods.map(hex => new THREE.Color(hex)),
    casework: mat(Number.parseInt(color.slice(1), 16)),
    sign: painted(512, 48, paint => {
      paint.fillStyle = color;
      paint.fillRect(0, 0, 512, 48);
      paint.fillStyle = "#fff8eb";
      paint.fillRect(0, 44, 512, 4);
      paint.textAlign = "center";
      paint.textBaseline = "middle";
      paint.font = "600 27px sans-serif";
      paint.fillText(name, 256, 23);
    }),
    back: painted(256, 128, paint => {
      const wash = paint.createRadialGradient(128, 5, 12, 128, 5, 175);
      wash.addColorStop(0, "#fff9e8");
      wash.addColorStop(0.72, "#faddad");
      wash.addColorStop(1, "#c59061");
      paint.fillStyle = wash;
      paint.fillRect(0, 0, 256, 128);
      for (const x of [22, 108, 194]) {
        paint.fillStyle = color;
        paint.fillRect(x, 20, 41, 89);
        for (const y of [39, 63, 87]) {
          paint.fillStyle = "#f9d7a2";
          paint.fillRect(x + 3, y - 14, 35, 17);
          for (let i = 0; i < 3; i++) {
            const h = 5 + (x + y + i * 7) % 9;
            paint.fillStyle = goods[(x + y + i) % goods.length]!;
            paint.fillRect(x + 6 + i * 11, y - h, 7, h);
          }
          paint.fillStyle = "#784e36";
          paint.fillRect(x + 3, y, 35, 3);
        }
      }
    }),
  }));
  const packages: { transform: T.Matrix4; color: T.Color }[] = [];
  const packageBox = new THREE.Object3D(), labelColor = new THREE.Color(0xfff3d4);
  const storefront = (a: number, d: number, y: number, width: number, height: number, depth: number,
    along: PlanPoint, inward: PlanPoint, open = false) => {
    const at = (side: number, setback = 0): PlanPoint => [
      a + along[0] * side + inward[0] * setback,
      d + along[1] * side + inward[1] * setback,
    ];
    const start = at(-width / 2), end = at(width / 2);
    const shop = shops[Math.abs(Math.round(a + d + y)) % shops.length]!;
    bar(start, end, y + height - 0.22, 0.44, 0.24, shopFrame);
    bar(at(-width / 2, 0.19), at(width / 2, 0.19), y + height - 0.52, 0.20, 0.38, reveal);
    plate([start, end, at(width / 2, depth), at(-width / 2, depth)], y + 0.014, shopFloor);
    bar(at(-width / 2, depth / 2), at(width / 2, depth / 2), y + height - 0.46, 0.1, depth, shopCeiling);
    bar(at(-width / 2, depth), at(width / 2, depth), y + height / 2, height, 0.12, shop.back);
    bar(at(-width * 0.42, depth * 0.56), at(width * 0.42, depth * 0.56), y + height - 0.54, 0.04, 0.12, warmLight);
    for (const side of [-1, 1]) {
      bar(at(side * width / 2, 0.34), at(side * width / 2, depth), y + height / 2, height, 0.16, shopCeiling);
      bar(at(side * (width / 2 - 0.11)), at(side * (width / 2 - 0.11), 0.42), y + height / 2, height, 0.16, shopFrame);
    }
    const shopSign = mesh(new THREE.PlaneGeometry(width - 0.34, 0.38), shop.sign);
    const [sx, sz] = at(0, -0.122);
    shopSign.position.set(sx, y + height - 0.22, sz);
    shopSign.rotation.y = -Math.atan2(along[1], along[0]);
    if (along[0] * inward[1] - along[1] * inward[0] < 0) shopSign.rotation.y += Math.PI;
    for (const side of [-1, 1]) {
      const center = side * width * 0.25;
      const counterDepth = depth * (side < 0 ? 0.51 : 0.69);
      const deck = Math.min(0.84, height * 0.45) + side * 0.10;
      bar(at(center - 0.52, counterDepth), at(center + 0.52, counterDepth), y + deck / 2, deck, 0.46, shop.casework);
      bar(at(center - 0.54, counterDepth), at(center + 0.54, counterDepth), y + deck, 0.06, 0.50, display);
      shop.goods.forEach((goods, i) => {
        const slot = center + (i - 1) * 0.30;
        const packageHeight = 0.13 + 0.07 * ((i + (side + 1) / 2) % 3);
        const [x, z] = at(slot, counterDepth);
        packageBox.rotation.y = -Math.atan2(along[1], along[0]);
        packageBox.position.set(x, y + deck + 0.03 + packageHeight / 2, z);
        packageBox.scale.set(0.22, packageHeight, 0.21);
        packageBox.updateMatrix();
        packages.push({ transform: packageBox.matrix.clone(), color: goods });
        packageBox.position.y = y + deck + packageHeight * 0.68;
        packageBox.scale.set(0.16, 0.036, 0.216);
        packageBox.updateMatrix();
        packages.push({ transform: packageBox.matrix.clone(), color: labelColor });
      });
    }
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
  colliders.push(box(0, arcadeHeight + 0.09, (front + lintel) / 2, shellWidth, 0.18, arcadeDepth, fascia));
  const arcadeTrim = mat(0xad8a67);
  for (const side of [-1, 1]) {
    box(side * 2.82, arcadeHeight - 0.09, (front + lintel) / 2, 0.32, 0.18, arcadeDepth, arcadeTrim);
    box(side * 2.82, arcadeHeight - 0.193, (front + lintel) / 2, 0.11, 0.025, arcadeDepth, warmLight);
  }
  const lamps: [number, number, number][] = [];
  for (const d of [-23, -20, -17]) {
    lamps.push([-2, arcadeHeight - 0.018, d], [2, arcadeHeight - 0.018, d]);
  }
  for (const side of [-1, 1]) {
    colliders.push(box(side * (right + 3) / 2, arcadeHeight / 2, lintel, right - 3, arcadeHeight, 0.18, wall));
    // Dress the wall at the far end of each shop where it faces down the passage.
    const shop = shops[side < 0 ? 1 : 3]!;
    const displayStart: PlanPoint = [side * 3.32, lintel - 0.16];
    const displayEnd: PlanPoint = [side * 5.54, lintel - 0.16];
    bar(displayStart, displayEnd, 1.66, 2.63, 0.08, shopFrame);
    bar([side * 3.40, lintel - 0.20], [side * 5.46, lintel - 0.20], 1.66, 2.47, 0.03, shop.back);
    bar(displayStart, displayEnd, 2.94, 0.035, 0.14, warmLight);
    for (const d of [-22, -18]) {
      colliders.push(storefront(side * 3.09, d, 0, 4, arcadeHeight, 2.55, [0, 1], [side, 0])!);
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
  const balcony = (side: number, center: number): PlanPoint[] => Array.from({ length: 9 }, (_, i) => {
    const t = i * Math.PI / 8;
    return [side * (wellHalf - 1.36 * Math.sin(t) ** 2), center - side * 1.88 * Math.cos(t)];
  });
  const well: PlanPoint[] = [
    ...corner([6.4, wellFront], [7.1, wellFront], [wellHalf, -11.5], [wellHalf, -10.8]),
    ...balcony(1, -8.5), ...balcony(1, 7.65),
    [wellHalf, wellBack], [bayRight, wellBack], [bayRight, bayBack],
    [bayLeft, bayBack], [bayLeft, wellBack],
    ...corner([-6.4, wellBack], [-7.1, wellBack], [-wellHalf, 9.1], [-wellHalf, 8.4]),
    ...balcony(-1, 5.7), ...balcony(-1, -8.5),
    ...corner([-wellHalf, -10.8], [-wellHalf, -11.5], [-7.1, wellFront], [-6.4, wellFront]),
  ];
  colliders.push(rail([bayLeft, bayFront], [bayRight, bayFront], 0));
  colliders.push(rail([bayLeft, bayFront], [bayLeft, bayBack], 0));
  colliders.push(rail([bayRight, bayFront], [bayRight, bayBack], 0));
  colliders.push(rail([bayRight, bayBack], [bayLeft, bayBack], 0));

  const solids: T.BufferGeometry[] = [], glazing: T.BufferGeometry[] = [];
  const galleryEdge = painted(8, 128, paint => {
    paint.fillStyle = "#fcf8ee";
    paint.fillRect(0, 0, 8, 128);
    paint.fillStyle = "#d5cbbb";
    paint.fillRect(0, 8, 8, 6);
    paint.fillStyle = "#a8a393";
    paint.fillRect(0, 16, 8, 3);
    paint.fillStyle = "#b1ad9e";
    paint.fillRect(0, 57, 8, 5);
  }, [1, 1]);
  // SOURCED: 5.00, 4.15 and 4.10 m successive rises; glass rails over pale slab fascias.
  // https://co.sunshinecity.co.jp/file/pdf/fountain/fountain_202505.pdf#page=17
  // https://www.lfj.jp/lfj_2018/event/article_10_t_03.html
  let lower = 0;
  for (const [i, y] of [5, 9.15, 13.25].entries()) {
    const level = `${i + 1}F`;
    const gallery = plate(footprint, y - 0.52, [downlight, galleryEdge], well, 0.52);
    gallery.name = `fountain-plaza-gallery-${level}`;
    cameraBlockers.push(gallery);
    well.forEach((p, j) => cameraBlockers.push(rail(p, well[(j + 1) % well.length]!, y)));
    const shopHeight = i === 2 ? 1.62 : 3.2;
    for (const side of [-1, 1]) {
      for (const d of [-11, -6.6, -2.2, 2.2, 6.6, 11]) lamps.push([side * 11, y - 0.537, d]);
      for (const d of [-8.5, 6.85]) lamps.push([side * 8.85, y - 0.537, d]);
      for (const [j, d] of [-11, -6, -1, 4, 9].entries()) {
        storefront(side * (wellHalf + 1.45), d, y, 4.9, shopHeight, 1.96, [0, 1], [side, 0], (i + j) % 3 === 0);
      }
    }
    for (const a of [-6.6, -2.2, 2.2, 6.6]) lamps.push([a, y - 0.537, -15.4]);
    for (const [j, a] of [-7, -2.35, 2.35, 7].entries()) {
      storefront(a, -16.6, y, 4.6, shopHeight, 2.55, [1, 0], [0, -1], (i + j) % 3 === 0);
      if (j < 3) storefront(a, 14.2, y, 4.6, shopHeight, 2.55, [1, 0], [0, 1], (i + j) % 3 === 1);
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
  const downlights = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.095, 0.095, 0.033, 12), warmLight, lamps.length);
  const placement = new THREE.Matrix4();
  lamps.forEach(([a, y, d], i) => downlights.setMatrixAt(i, placement.makeTranslation(a, y, d)));
  root.add(downlights);
  const goods = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat(0xffffff), packages.length);
  packages.forEach(({ transform, color }, i) => {
    goods.setMatrixAt(i, transform);
    goods.setColorAt(i, color);
  });
  root.add(goods);

  return {
    root, walkable, colliders, cameraBlockers, update,
    dispose() {
      root.removeFromParent();
      root.traverse(o => { if ((o as T.Mesh).isMesh) (o as T.Mesh).geometry.dispose(); });
      dropGeometry.dispose();
      planting.dispose();
      downlights.dispose();
      goods.dispose();
      for (const material of materials) material.dispose();
      for (const texture of textures) texture.dispose();
    },
  };
}
