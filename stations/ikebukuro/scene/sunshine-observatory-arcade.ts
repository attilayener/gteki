import type { Edge, Node, StationBundle } from "@gteki/schema";
import { markPostFxEmitter, type NavmeshPaths, type SceneContext } from "@gteki/scene-api";
import type * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { PlanPoint } from "./depato/layout.ts";

export const sunshineGrade = 31.6;
// Local plan axes: u along the west frontage, v into the site, in metres.
export const sunshinePoint = (u: number, v: number): readonly [number, number] =>
  [592 - 0.55 * u + 0.835 * v, -19 + 0.835 * u + 0.55 * v];
// Use the hall side of the lift, at the same setback as its return arrival.
export const observatoryLanding = { x: 602, z: 22, walkZ: 19.4 };

const alpaB1 = "depato-sunshine-city-alpa-B1";
const towerB1 = "depato-sunshine-city-60-B1";
const names = [{ lang: "ja", text: "展望台" }, { lang: "en", text: "Observatory Lift" }];

export function observatoryArcadePlan() {
  const point = sunshinePoint;
  // #1613 preview-only seam. The route and both portals are illustrative.
  const alpaOpening: PlanPoint = [...point(14, 88)];
  const towerOpening: PlanPoint = [...point(14, 84)];
  const waypoints: PlanPoint[] = [
    alpaOpening, towerOpening, [...point(14, 76)], [636, 27.5], [626, 22.2],
    [619, 19.5], [612, 18], [606, 17.7], [observatoryLanding.x, 17.7],
  ];
  return { alpaOpening, towerOpening, waypoints, start: point(14, 94), plazaExit: point(14, 104.12) };
}

type ArcadePlan = ReturnType<typeof observatoryArcadePlan>;
const startId = `${alpaB1}-odori-east`, liftId = `${towerB1}-lift-7`;
const waypointId = (index: number) => `${index === 0 ? alpaB1 : towerB1}-observatory-arcade-${index}`;

export function observatoryArcadeGuidePaths(): NavmeshPaths["edges"] {
  // This preview passage sits outside the public navmesh bake. Supply the
  // authored B1 centerline to the guide, which still probes the live floor.
  const plan = observatoryArcadePlan();
  const route = [plan.start, ...plan.waypoints, [observatoryLanding.x, observatoryLanding.walkZ]] as const;
  const ids = [startId, ...plan.waypoints.map((_, i) => waypointId(i)), liftId];
  const height = sunshineGrade - 4.5;
  const points = route.map(([x, z]): [number, number, number] => [x!, -z!, height]);
  return Object.fromEntries(points.slice(1).map((to, i) => {
    const from = points[i]!;
    return [`${ids[i]}__${ids[i + 1]}`, { forward: [from, to], reverse: [to, from] }];
  }));
}

export function observatoryArcadeBundle(bundle: StationBundle, plan: ArcadePlan): StationBundle {
  const start = bundle.nodes.find(node => node.id === startId)!;
  const door = bundle.nodes.find(node => node.id === liftId)!;
  const lift = { ...door, position: { ...door.position, y: -observatoryLanding.walkZ } };
  const liftEdges = bundle.edges.map(edge => {
    if (edge.from !== liftId && edge.to !== liftId) return edge;
    const geometry = edge.geometry!.map((p, i) =>
      (i === 0 ? edge.from : edge.to) === liftId ? lift.position : p);
    const [a, b] = geometry;
    return { ...edge, geometry, lengthM: Math.hypot(b!.x - a!.x, b!.y - a!.y, b!.z! - a!.z!) };
  });
  const evidence = {
    sourceIds: [], checkedDate: "2026-12-04",
    method: "Lead-approved illustrative B1 walk in next preview. Authored from the modeled Sunshine footprints; portal positions and access are not surveyed.",
  };
  const nodes: Node[] = plan.waypoints.map(([x, z], i) => ({
    ...start, id: waypointId(i),
    floorId: i < 1 ? start.floorId : lift.floorId,
    position: { x, y: -z, z: start.position.z },
  }));
  const route = [start, ...nodes, lift];
  const edges: Edge[] = route.slice(1).map((to, i) => {
    const from = route[i]!;
    return {
      id: `${from.id}__${to.id}`, from: from.id, to: to.id, direction: "both", mode: "walk",
      geometry: [from.position, to.position],
      lengthM: Math.hypot(to.position.x - from.position.x, to.position.y - from.position.y),
      paid: false, crossesFareBoundary: false, wheelchair: null, steps: false, closed: false, hours: null,
      verification: "verified", geometryEvidence: evidence, accessEvidence: evidence,
    };
  });
  return {
    ...bundle, nodes: [...bundle.nodes.map(node => node.id === liftId ? lift : node), ...nodes], edges: [...liftEdges, ...edges],
    pois: [...bundle.pois, {
      id: "sunshine-city-observatory-lift", category: "other", names, aliases: [],
      connectorNodeIds: [lift.id], floorId: lift.floorId, displayPosition: lift.position, paid: false, evidence,
      notes: [{ lang: "ja", text: "プレビュー用の通路です。" }, { lang: "en", text: "Illustrative preview passage and lift landing." }],
    }],
  };
}

export function buildObservatoryArcade(ctx: SceneContext, plan: ArcadePlan, base: number) {
  const { THREE } = ctx;
  const { x: liftX, z: liftZ } = observatoryLanding;
  const root = new THREE.Group();
  root.name = "sunshine-observatory-arcade";
  const paint: T.BufferGeometry[] = [], emitters: T.BufferGeometry[] = [], glazing: T.BufferGeometry[] = [];
  const walkable: T.Mesh[] = [], colliders: T.Mesh[] = [];
  const opaque = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false, toneMapped: false });
  const light = opaque.clone();
  const glass = new THREE.MeshBasicMaterial({ color: 0xb5dce1, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide, fog: false });
  if (ctx.quality === "high") markPostFxEmitter(light);

  const vec = ([x, z]: readonly [number, number]) => new THREE.Vector2(x, z);
  // Meet the front of the plaza shell at v=96. The route still joins at v=94.
  const path = [sunshinePoint(14, 96), ...plan.waypoints].map(vec);
  const normals = path.slice(1).map((end, i) => {
    const start = path[i]!;
    return new THREE.Vector2(start.y - end.y, end.x - start.x).normalize();
  });
  const sides = [-1, 1].map(side => path.map((p, i) => {
    const a = normals[Math.max(0, i - 1)]!, b = normals[Math.min(i, normals.length - 1)]!;
    const bisector = a.clone().add(b).normalize();
    return p.clone().addScaledVector(bisector, side * (i <= 2 ? 1.88 : 2.6) / bisector.dot(b));
  }));
  const vertex = (p: T.Vector2, y: number) => [p.x, base + y, p.y];
  const colors = (g: T.BufferGeometry, tint: number) => {
    const color = new THREE.Color(tint);
    const position = g.getAttribute("position");
    const out = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) color.toArray(out, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(out, 3));
    g.deleteAttribute("uv");
    return g;
  };
  const quad = (a: number[], b: number[], c: number[], d: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([...a, ...b, ...c, ...a, ...c, ...d], 3));
    g.computeVertexNormals();
    return g;
  };
  const slab = (a: T.Vector2, b: T.Vector2, c: T.Vector2, d: T.Vector2, y: number) =>
    quad(vertex(a, y), vertex(b, y), vertex(c, y), vertex(d, y));
  const bar = (a: T.Vector2, b: T.Vector2, y: number, h: number, depth: number, tint: number, bucket = paint) => {
    const indexed = new THREE.BoxGeometry(a.distanceTo(b), h, depth);
    const g = indexed.toNonIndexed();
    indexed.dispose();
    g.rotateY(-Math.atan2(b.y - a.y, b.x - a.x));
    g.translate((a.x + b.x) / 2, base + y, (a.y + b.y) / 2);
    bucket.push(colors(g, tint));
  };
  const floorParts: T.BufferGeometry[] = [], walls: T.BufferGeometry[] = [], roofs: T.BufferGeometry[] = [];
  const ceiling = 2.78;
  const jambA = sides[0]![0]!, jambB = sides[1]![0]!;
  const outerA = jambA.clone().addScaledVector(normals[0]!, -1.22);
  const outerB = jambB.clone().addScaledVector(normals[0]!, 1.22);
  // Close the gap between the plaza's shopfronts and the narrower arcade.
  for (const [a, b] of [[outerA, jambA], [jambB, outerB]] as const) {
    const wall = quad(vertex(a, 0), vertex(b, 0), vertex(b, ceiling), vertex(a, ceiling));
    walls.push(wall);
    paint.push(colors(wall.clone(), 0xe2d1b8));
  }
  paint.push(colors(quad(vertex(outerA, ceiling), vertex(outerB, ceiling),
    vertex(outerB, 3.5), vertex(outerA, 3.5)), 0xe2d1b8));
  bar(jambA, jambB, ceiling, 0.16, 0.14, 0xad8a67);
  for (const [jamb, outer] of [[jambA, outerA], [jambB, outerB]] as const) {
    bar(jamb, jamb.clone().lerp(outer, 0.10), ceiling / 2, ceiling, 0.14, 0xad8a67);
  }
  for (let i = 0; i < normals.length; i++) {
    const a = sides[0]![i]!, b = sides[1]![i]!, c = sides[1]![i + 1]!, d = sides[0]![i + 1]!;
    floorParts.push(slab(a, b, c, d, 0.018));
    const roof = slab(a, b, c, d, ceiling);
    roofs.push(roof);
    paint.push(colors(roof.clone(), 0xf2e9d6));
    for (const [start, corner] of [[a, d], [b, c]] as const) {
      // Stop the last display at the hall mouth so its back clears both lift leaves.
      const end = i === normals.length - 1 && start === a ? corner.clone().add(new THREE.Vector2(1.55, 0)) : corner;
      const wall = quad(vertex(start, 0), vertex(end, 0), vertex(end, ceiling), vertex(start, ceiling));
      walls.push(wall);
      bar(start, end, 0.10, 0.20, 0.10, 0x766458);
      bar(start, end, ceiling - 0.10, 0.20, 0.36, 0xd1bbaa);
      const sideOffset = path[i]!.clone().sub(start).normalize().multiplyScalar(0.18);
      bar(start.clone().add(sideOffset), end.clone().add(sideOffset), ceiling - 0.125, 0.035, 0.11, 0xffedba, emitters);
      const span = start.distanceTo(end);
      const bayCount = i < 3 ? 0 : Math.ceil(span / 4);
      if (bayCount === 0) paint.push(colors(wall.clone(), 0xe2d1b8));
      for (let bay = 0; bay < bayCount; bay++) {
        const p = start.clone().lerp(end, bay / bayCount), q = start.clone().lerp(end, (bay + 1) / bayCount);
        const toward = path[i]!.clone().lerp(path[i + 1]!, (bay + 0.5) / bayCount).sub(p.clone().lerp(q, 0.5)).normalize();
        const recess = (at: T.Vector2, depth: number) => at.clone().addScaledVector(toward, -depth);
        const color = [0x59453c, 0x465956, 0x77614c, 0x685953][(i + bay + (start === a ? 0 : 2)) % 4]!;
        bar(recess(p, 0.62), recess(q, 0.62), 1.38, 2.76, 0.10, color);
        bar(p, q, 2.39, 0.46, 0.20, color);
        bar(p, q, 0.20, 0.34, 0.20, 0x9e8974);
        bar(p, recess(p, 0.64), 1.35, 2.7, 0.16, 0x856752);
        paint.push(colors(slab(p, q, recess(q, 0.62), recess(p, 0.62), 0.36), 0xc5a789));
        for (const [row, tint] of [[0.78, 0xe4b777], [1.28, 0xf1deb9]]) {
          const left = recess(p.clone().lerp(q, 0.15), 0.43), right = recess(p.clone().lerp(q, 0.85), 0.43);
          bar(left, right, row!, 0.075, 0.32, 0xa57c56);
          for (const at of [0.2, 0.48, 0.76]) {
            const item = left.clone().lerp(right, at);
            bar(item.clone().lerp(left, 0.10), item.clone().lerp(right, 0.10), row! + at * 0.23, at * 0.30, 0.16, tint!);
          }
        }
        glazing.push(quad(vertex(p, 0.38), vertex(q, 0.38), vertex(q, 2.16), vertex(p, 2.16)));
      }
    }
    const ribs = Math.ceil(path[i]!.distanceTo(path[i + 1]!) / 1.8);
    for (let j = 0; j < ribs; j++) {
      const t = (j + 0.5) / ribs;
      bar(a.clone().lerp(d, t), b.clone().lerp(c, t), ceiling - 0.045, 0.085, 0.10, 0xe2cdac);
    }
  }
  const hallA = new THREE.Vector2(liftX - 3.1, liftZ - 4.45), hallB = new THREE.Vector2(liftX + 3.1, liftZ - 4.45);
  const hallC = new THREE.Vector2(liftX + 3.1, liftZ + 0.84), hallD = new THREE.Vector2(liftX - 3.1, liftZ + 0.84);
  floorParts.push(slab(hallA, hallB, hallC, hallD, 0.021));
  // Close the straight-ahead sightline from the arcade. The hall opens to the side of this return.
  const arcadeEndA = sides[0]!.at(-1)!, arcadeEndB = sides[1]!.at(-1)!;
  const returnA = new THREE.Vector2(hallA.x, arcadeEndA.y), returnB = new THREE.Vector2(hallA.x, arcadeEndB.y);
  const returnRoof = slab(arcadeEndA, arcadeEndB, returnB, returnA, ceiling);
  roofs.push(returnRoof);
  paint.push(colors(returnRoof.clone(), 0xf2e9d6));
  floorParts.push(slab(arcadeEndA, arcadeEndB, returnB, returnA, 0.018));
  for (const [a, b] of [[arcadeEndB, returnB], [returnB, hallD]] as const) {
    const wall = quad(vertex(a, 0), vertex(b, 0), vertex(b, ceiling), vertex(a, ceiling));
    walls.push(wall);
    paint.push(colors(wall.clone(), 0xe2d1b8));
    bar(a, b, 0.10, 0.20, 0.10, 0x766458);
  }
  bar(new THREE.Vector2(returnB.x + 0.15, returnB.y), new THREE.Vector2(returnA.x + 0.15, returnA.y),
    ceiling - 0.125, 0.035, 0.11, 0xffedba, emitters);
  bar(hallD, hallC, 2.63, 0.48, 0.8, 0x5a4943);
  const fascia = (x: number, y: number, z: number, w: number, h: number, depth: number, tint: number) =>
    bar(new THREE.Vector2(liftX + x - w / 2, liftZ + z), new THREE.Vector2(liftX + x + w / 2, liftZ + z), y, h, depth, tint);
  for (const side of [-1, 1]) {
    fascia(side * 1.08, 1.17, 0.49, 0.36, 2.30, 0.46, 0xb49979);
    fascia(side * 0.92, 1.10, 0.34, 0.042, 2.16, 0.20, 0x766458);
  }
  fascia(0, 2.27, 0.49, 2.52, 0.16, 0.46, 0xb49979);
  fascia(0, 2.17, 0.34, 1.84, 0.042, 0.20, 0x766458);
  fascia(0, 0.043, 0.42, 1.84, 0.042, 0.32, 0x909491);
  fascia(0, 1.105, 0.39, 1.84, 2.15, 0.10, 0x25292a);
  fascia(0, 2.59, 0.44, 0.58, 0.205, 0.12, 0x282724);
  fascia(-1.09, 1.22, 0.24, 0.14, 0.27, 0.07, 0x5c5650);
  const canopy = [new THREE.Vector2(liftX - 1.2, liftZ + 0.39), new THREE.Vector2(liftX + 1.2, liftZ + 0.39)] as const;
  bar(...canopy, 2.37, 0.055, 0.15, 0xffe8ae, emitters);

  // One texture and one draw for both brushed leaves and the two inset displays.
  const liftAtlas = document.createElement("canvas");
  liftAtlas.width = liftAtlas.height = 256;
  const ink = liftAtlas.getContext("2d")!;
  const steel = ink.createLinearGradient(0, 0, 128, 0);
  steel.addColorStop(0, "#737b7d");
  steel.addColorStop(0.32, "#bfc4c2");
  steel.addColorStop(0.74, "#a0a7a8");
  steel.addColorStop(1, "#808789");
  ink.fillStyle = steel;
  ink.fillRect(0, 0, 128, 256);
  for (let x = 1; x < 128; x += 2) {
    ink.fillStyle = x % 5 < 2 ? "#ffffff18" : "#171c2014";
    ink.fillRect(x, 0, 1, 256);
  }
  ink.fillStyle = "#1d2222";
  ink.fillRect(132, 0, 124, 58);
  ink.fillStyle = "#ffd788";
  ink.font = "bold 40px monospace";
  ink.textBaseline = "middle";
  ink.fillText("60", 146, 30);
  ink.fillText("↑", 211, 30);
  ink.fillStyle = "#5c5650";
  ink.fillRect(132, 66, 72, 128);
  ink.fillStyle = "#d0cdc0";
  ink.beginPath();
  ink.arc(168, 130, 25, 0, 2 * Math.PI);
  ink.fill();
  ink.fillStyle = "#2c3130";
  ink.beginPath();
  ink.arc(168, 130, 20, 0, 2 * Math.PI);
  ink.fill();
  ink.fillStyle = "#ffd788";
  ink.beginPath();
  ink.moveTo(168, 118);
  ink.lineTo(179, 137);
  ink.lineTo(157, 137);
  ink.fill();
  const liftTexture = new THREE.CanvasTexture(liftAtlas);
  liftTexture.colorSpace = THREE.SRGBColorSpace;
  const liftMaterial = new THREE.MeshBasicMaterial({ map: liftTexture, fog: false, toneMapped: false });
  const liftFace = (x: number, y: number, z: number, w: number, h: number, uvRect: readonly [number, number, number, number]) => {
    const plane = new THREE.PlaneGeometry(w, h);
    const g = plane.toNonIndexed();
    plane.dispose();
    const [u, v, tw, th] = uvRect;
    const uv = g.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (u + tw * uv.getX(i)) / 256, 1 - (v + th * (1 - uv.getY(i))) / 256);
    }
    return g.rotateY(Math.PI).translate(liftX + x, base + y, liftZ + z);
  };

  const canvas = document.createElement("canvas");
  canvas.width = 128; canvas.height = 64;
  const tile = canvas.getContext("2d")!;
  tile.fillStyle = "#b9a48e"; tile.fillRect(0, 0, 128, 64);
  for (let i = 0; i < 4; i++) {
    tile.fillStyle = ["#ded0b7", "#eee0c8", "#e5d7be", "#e7d8bf"][i]!;
    tile.fillRect(1 + (i % 2) * 64, 1 + Math.floor(i / 2) * 32, 63, 31);
  }
  const tiles = new THREE.CanvasTexture(canvas);
  tiles.colorSpace = THREE.SRGBColorSpace;
  tiles.wrapS = tiles.wrapT = THREE.RepeatWrapping;
  const floorMaterial = new THREE.MeshBasicMaterial({ map: tiles, side: THREE.DoubleSide, fog: false, toneMapped: false });
  for (const g of floorParts) {
    const pos = g.getAttribute("position");
    g.setAttribute("uv", new THREE.Float32BufferAttribute(Array.from({ length: pos.count }, (_, i) =>
      [pos.getX(i) * 0.33, pos.getZ(i) * 0.33]).flat(), 2));
  }
  const batch = (parts: T.BufferGeometry[], material: T.Material) => {
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, material);
    parts.forEach(g => g.dispose());
    root.add(mesh);
    return mesh;
  };
  const floor = batch(floorParts, floorMaterial);
  floor.name = "sunshine-observatory-arcade-floor";
  walkable.push(floor);
  const collision = batch(walls, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  collision.visible = false;
  colliders.push(collision);
  const roofCollision = batch(roofs, collision.material);
  roofCollision.visible = false;
  batch(paint, opaque);
  batch(emitters, light);
  batch(glazing, glass);
  const lift = batch([
    liftFace(-0.453, 1.113, 0.30, 0.89, 2.10, [2, 2, 124, 252]),
    liftFace(0.453, 1.113, 0.30, 0.89, 2.10, [2, 2, 124, 252]),
    liftFace(0, 2.59, 0.378, 0.50, 0.16, [136, 4, 116, 50]),
    liftFace(-1.09, 1.22, 0.203, 0.12, 0.23, [135, 69, 66, 122]),
  ], liftMaterial);
  lift.name = "sunshine-observatory-lift-faces";

  const board = document.createElement("canvas");
  board.width = 512; board.height = 128;
  const lettering = board.getContext("2d")!;
  lettering.fillStyle = "#3e4541"; lettering.fillRect(0, 0, 512, 128);
  lettering.fillStyle = "#ffefd1"; lettering.textAlign = "center";
  lettering.font = '600 50px "GTEki Sign JP", sans-serif';
  lettering.fillText("展望台", 256, 58);
  lettering.font = "600 29px sans-serif";
  lettering.fillText("Observatory Lift  ·  60F", 256, 100);
  const signTexture = new THREE.CanvasTexture(board);
  signTexture.colorSpace = THREE.SRGBColorSpace;
  const signMaterial = new THREE.MeshBasicMaterial({ map: signTexture, fog: false, toneMapped: false });
  const signs = [
    { at: plan.plazaExit, turn: Math.atan2(0.835, 0.55), width: 2.4, y: 2.82 },
    { at: plan.towerOpening, turn: Math.atan2(0.835, 0.55), width: 2.25, y: 2.43 },
    { at: [liftX - 1.09, liftZ + 0.438], turn: Math.PI, width: 1.15, y: 2.55 },
  ].map(({ at, turn, width, y }) => {
    const plane = new THREE.PlaneGeometry(width, width / 4);
    const g = plane.toNonIndexed();
    plane.dispose();
    g.rotateY(turn);
    g.translate(at[0]!, base + y, at[1]!);
    return g;
  });
  batch(signs, signMaterial);
  return {
    root, walkable, colliders, cameraBlockers: [roofCollision],
    dispose() {
      root.removeFromParent();
      for (const mesh of root.children as T.Mesh[]) mesh.geometry.dispose();
      for (const material of [opaque, light, glass, floorMaterial, collision.material, signMaterial, liftMaterial]) material.dispose();
      tiles.dispose();
      signTexture.dispose();
      liftTexture.dispose();
    },
  };
}
