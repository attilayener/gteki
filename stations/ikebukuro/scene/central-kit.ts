import type * as Three from "three";
import type { SceneContext } from "@gteki/scene-api";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { cutRegions, disposePortalCuts, type CutRegion, type PortalCutResources } from "../../../apps/web/src/explorer/portalCut.ts";
import { lightboxFaces, pieceUrl, washMaterial } from "../../../apps/web/src/kit-sheet/pieces.ts";
import { mergeByMaterial, visibleParts } from "./kit.ts";
import columnsFile from "./columns.json";
import openingsFile from "./shop_openings.json";
import signage from "./signage.json";
import placements from "./central-kit-placements.json";

const zones = Object.entries(placements.zones);
const columns = new Set(zones.flatMap(([, zone]) => zone.columns));
const signs = new Set(zones.flatMap(([, zone]) => Object.keys(zone.signs)));
const opening = openingsFile.openings.find(o => o.polygon_ids.includes(placements.portal))!;
const sourceColumn = columnsFile.columns.find(c => c.id === "col_035")!;
const names = ["column", "cove", "lightbox", "shopfront", "tactile"] as const;
const deg = Math.PI / 180;

async function install(
  ctx: SceneContext, root: Three.Group, roles: ReadonlyMap<string, Three.Mesh[]>, walkable: Three.Object3D[],
) {
  const { THREE, quality } = ctx;
  const loader = new GLTFLoader();
  const at = (x: number, y: number, z: number) => new THREE.Vector3(...ctx.enuToRenderer({ x, y, z }));
  const up = new THREE.Vector3(0, 1, 0);
  const yaw = (angle: number) => new THREE.Quaternion().setFromAxisAngle(up, angle);
  const pose = (position: Three.Vector3, rotation = yaw(0), sx = 1, sy = 1, sz = 1) =>
    new THREE.Matrix4().compose(position, rotation, new THREE.Vector3(sx, sy, sz));
  const translate = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
  const [assets, faces] = await Promise.all([
    Promise.all(names.map(name => loader.loadAsync(pieceUrl(name === "tactile" ? "low" : quality, name)))),
    lightboxFaces(THREE),
  ]);
  const owned = new Set<{ dispose(): void }>([faces.material, faces.texture]);
  const floorWash = washMaterial(THREE, 0xffb65f, .45);
  const wallWash = washMaterial(THREE, 0xffcf91, .49);
  const ceilingWash = washMaterial(THREE, 0xffeed5, .25);
  for (const m of [floorWash, wallWash, ceilingWash]) {
    owned.add(m);
    owned.add(m.map!);
  }
  const models = new Map(names.map((name, i) => [name, visibleParts(THREE, assets[i]!)]));
  // Station base lighting is baked onto surveyed surfaces. These new opaque parts carry their own diffuse lift.
  for (const parts of models.values()) for (const { material, geometry } of parts) {
    const m = material as Three.MeshStandardMaterial;
    owned.add(geometry);
    owned.add(m);
    for (const map of [m.map, m.aoMap, m.emissiveMap, m.normalMap, m.roughnessMap, m.metalnessMap]) {
      if (map) owned.add(map);
    }
    m.roughness = Math.max(m.roughness, .56);
    m.envMapIntensity = 0;
    if (m.map && m.name.startsWith("gteki_palette")) {
      // Lift the phone palette's non-emissive swatches without losing its baked lightmap swatches.
      m.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>",
          "#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * 0.58;");
      };
    } else if (m.emissive.getHex() === 0) {
      m.emissive.copy(m.color);
      m.emissiveIntensity = m.transparent ? .06 : .69;
    }
  }

  const cuts: CutRegion[] = [];
  const resources: PortalCutResources = { geometries: [], materials: [], portalMeshes: new Map(), originals: new Map(), clippedMeshes: [], instances: [] };
  const cut = (matrix: Three.Matrix4, min: Three.Vector3, max: Three.Vector3, include: string[]) => {
    const bounds = new THREE.Box3(min.clone(), max.clone()).applyMatrix4(matrix);
    const inverse = matrix.clone().invert();
    const local = new THREE.Vector3();
    cuts.push({
      key: bounds, bounds, clip: null, accepts: () => true,
      rejectsMesh: mesh => !include.includes(mesh.name),
      planes: (["x", "y", "z"] as const).flatMap(axis => [
        p => local.copy(p).applyMatrix4(inverse)[axis] - min[axis],
        p => max[axis] - local.copy(p).applyMatrix4(inverse)[axis],
      ]),
    });
  };

  root.updateMatrixWorld(true);
  const groundRay = new THREE.Raycaster();
  const ground = (x: number, y: number, z: number) => {
    groundRay.set(at(x, y, z + .16), new THREE.Vector3(0, -1, 0));
    groundRay.far = .4;
    return groundRay.intersectObjects(walkable, false)[0]?.point.y ?? z;
  };
  const kit = new THREE.Group();
  kit.name = "ikebukuro-central-kit";
  const spineEdges = new Map(zones.flatMap(([, zone]) => zone.edges)
    .map(id => [id, ctx.bundle.edges.find(edge => edge.id === id)!.geometry!]));
  const spine = [...spineEdges.values()].flatMap((line, i) => i ? line.slice(1) : line);
  const across = (i: number) => {
    const a = spine[i - 1]!, b = spine[i]!;
    return new THREE.Vector2(a.y - b.y, b.x - a.x).normalize();
  };
  const offsetSpine = spine.map((point, i) => {
    const incoming = across(Math.max(i, 1));
    const outgoing = across(Math.min(i + 1, spine.length - 1));
    const offset = incoming.clone().add(outgoing).multiplyScalar(.48 / (1 + incoming.dot(outgoing)));
    return { x: point.x + offset.x, y: point.y + offset.y, z: point.z! };
  });
  let segment = 0;
  const groupStats: Record<string, { triangles: number; draws: number }> = {};
  for (const [key, zone] of zones) {
    const parts: ReturnType<typeof visibleParts> = [];
    const place = (name: typeof names[number], matrix: Three.Matrix4) => {
      for (const p of models.get(name)!) parts.push({ ...p, matrix: matrix.clone().multiply(p.matrix) });
    };
    const add = (mesh: Three.Mesh<Three.BufferGeometry, Three.Material>, matrix: Three.Matrix4) => {
      parts.push({ geometry: mesh.geometry, material: mesh.material, matrix });
      owned.add(mesh.geometry);
    };
    for (const id of zone.columns) {
      const c = columnsFile.columns.find(c => c.id === id)!;
      place("column", pose(at(c.centre[0]!, c.centre[1]!, c.base_z), yaw(c.rotation_deg * deg),
        (c.width + .04) / (sourceColumn.width + .04), c.height / sourceColumn.height,
        (c.depth + .04) / (sourceColumn.depth + .04)));
    }
    const beam = -20 * deg;
    for (const [i, j, top, slope = 0] of zone.fixtures as [number, number, number, number?][]) {
      const point = at(i * 2.4 * Math.cos(beam) - j * 3 * Math.sin(beam),
        i * 2.4 * Math.sin(beam) + j * 3 * Math.cos(beam), top);
      const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), slope);
      const mount = pose(point, yaw(beam).multiply(tilt));
      place("cove", mount.clone().multiply(translate(0, -sourceColumn.height, 0)));
      cut(mount, new THREE.Vector3(-.72, -.09, -.273), new THREE.Vector3(.72, .035, .273), ["ceiling", "light_fixtures"]);
      const wash = new THREE.PlaneGeometry(3.25, 1.6).rotateX(Math.PI / 2).translate(0, -.007, 0);
      add(new THREE.Mesh(wash, ceilingWash), mount);
    }
    for (const [id, entry] of Object.entries(zone.signs)) {
      const [front, back, floor, ceiling] = entry as [Parameters<typeof faces.face>[0], Parameters<typeof faces.face>[0], number, number];
      const sign = signage.signs.find(s => s.id === id)!;
      const signHeight = (ceiling - floor - 1.95) / (sourceColumn.height - 1.97);
      const matrix = pose(at(sign.position.x, sign.position.y, floor + 1.95 - 1.97 * signHeight),
        yaw(Math.atan2(sign.facing.x, -sign.facing.y)), 1.25, signHeight);
      place("lightbox", matrix);
      add(faces.face(front), matrix);
      add(faces.face(back, true), matrix);
    }
    for (const id of zone.edges) {
      const line = spineEdges.get(id)!;
      for (let i = 1; i < line.length; i++) {
        const originalA = line[i - 1]!, originalB = line[i]!;
        const count = Math.ceil(Math.hypot(originalB.x - originalA.x, originalB.y - originalA.y) / 1.2);
        const a = offsetSpine[segment]!, b = offsetSpine[++segment]!;
        const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
        const step = len / count;
        const points = Array.from({ length: count + 1 }, (_, k) => {
          const t = k / count;
          const x = a.x + dx * t;
          const y = a.y + dy * t;
          return at(x, y, ground(x, y, a.z + (b.z - a.z) * t) + .002);
        });
        for (let j = 0; j < count; j++) {
          const start = points[j]!, end = points[j + 1]!;
          const slope = Math.atan2(end.y - start.y, step);
          const pitch = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -slope);
          place("tactile", pose(start.clone().lerp(end, .5), yaw(Math.atan2(dx, -dy)).multiply(pitch),
            1, .55, Math.hypot(step, end.y - start.y) / 1.2));
        }
      }
    }
    if (key === "central") {
      const [x, y] = opening.centre as [number, number, number];
      const angle = opening.normal_deg * deg;
      const mount = pose(at(x, y, opening.base_z), yaw(angle + Math.PI / 2));
      place("shopfront", mount.clone().scale(new THREE.Vector3(opening.width / 2.134, .923, 1)));
      cut(mount, new THREE.Vector3(-opening.width / 2 - .012, -.01, -.045),
        new THREE.Vector3(opening.width / 2 + .012, opening.height + .012, .045), ["doors"]);
      const spill = new THREE.PlaneGeometry(3.45, 2.45).rotateX(-Math.PI / 2).translate(0, .009, .85);
      add(new THREE.Mesh(spill, floorWash), mount);
    }
    if (key === "east") {
      const { x, y, z, normalDeg } = placements.eastWall;
      const mount = pose(at(x, y, z), yaw((normalDeg + 90) * deg));
      const wash = new THREE.PlaneGeometry(7.2, 2.45).translate(0, 0, .012);
      add(new THREE.Mesh(wash, wallWash), mount);
    }

    const group = new THREE.Group();
    group.name = `central-kit:${key}`;
    const batches = mergeByMaterial(THREE, parts);
    let triangles = 0;
    for (const { geometry, material } of batches) {
      owned.add(geometry);
      triangles += geometry.index!.count / 3;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = material.name || group.name;
      group.add(mesh);
    }
    groupStats[key] = { triangles, draws: batches.length };
    kit.add(group);
  }

  // Cut render meshes only. The walker and camera keep the original surveyed collision tiles.
  cutRegions(["ceiling", "light_fixtures", "doors"].flatMap(role => roles.get(role) ?? []),
    cuts, resources, new Set(), false);
  kit.userData.zones = groupStats;
  root.add(kit);
  return () => {
    root.remove(kit);
    disposePortalCuts(resources);
    for (const resource of owned) resource.dispose();
  };
}

export default { columns, signs, install };
