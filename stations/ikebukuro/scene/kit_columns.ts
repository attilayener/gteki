// Kit batch 2 (#94): Lane E column pieces placed as sleeves on the PLATEAU column footprints in scene/columns.json
// (extracted once by pipeline/extract_columns.py). Presentation only, same rules as kit.ts: the original PLATEAU
// column stays in the `barriers` mesh and stays the collider, kit meshes never enter `walkable`, `colliders` or the
// walk graph, and a piece that fails to load leaves the flat PLATEAU column.
//
// Scaling. The pieces are 0.61 m wide and 2.8 m tall (bounds in assets/library/manifest.json). A sleeve is scaled in
// plan to the measured footprint plus SLEEVE_MARGIN_M on every side (so its walls stand clear of the PLATEAU faces and
// do not z-fight with them) and is never stretched in height: it is only squashed when the column is lower than the
// piece, and always stops SLEEVE_TOP_GAP_M under the column's top so its top face does not share a plane with the
// PLATEAU cap. A taller column keeps the flat PLATEAU surface above 2.8 m. The finish is the kit's generic tile or
// enamel, not a survey of the Ikebukuro columns.
import type * as THREE_NS from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { SceneContext } from "@gteki/scene-api";
import { KIT_ENV_INTENSITY, type KitManifest, pieceUri, tileGroups, tileSize, visibleParts } from "./kit.ts";
type ThreeNS = typeof THREE_NS;

export const COLUMN_USES = ["column_square", "column_round"] as const;
/** The sleeve stands this far off each PLATEAU face (m). */
export const SLEEVE_MARGIN_M = 0.02;
/** The sleeve's top stops this far under the PLATEAU column's top (m). */
export const SLEEVE_TOP_GAP_M = 0.01;

/** One entry of scene/columns.json `columns[]`. */
export interface Column {
  id: string;
  source: { installations: string[]; polygons: string[] };
  centre: [number, number];
  shape: "square" | "rect" | "round" | "polygon";
  width: number;
  depth: number;
  diameter?: number;
  sides?: number;
  /** Counter-clockwise from +X seen from above (ENU), of the `width` axis. */
  rotation_deg: number;
  base_z: number;
  top_z: number;
  height: number;
  level: string;
  closed: boolean;
  /** Found only by the folded-cap retry: how far the cap vertices spread off their level (mm). */
  cap_fold_mm?: number;
  /** Library piece id, or null with a `reason`. */
  kit: string | null;
  reason?: string;
}

export interface ColumnsFile {
  schema: string;
  counts: Record<string, unknown>;
  columns: Column[];
}

export interface ColumnPlacement {
  /** `Column.id` this sleeve covers. */
  column: string;
  piece: string;
  /** Footprint centre at the column's base, ENU metres. */
  x: number;
  y: number;
  z: number;
  /** Rotation of the piece's +X about up, degrees counter-clockwise seen from above (the same angle in ENU and the renderer). */
  yawDeg: number;
  /** Scale along the piece's X, Y (up) and Z (the renderer axis the footprint's depth maps to). */
  sx: number;
  sy: number;
  sz: number;
}

export interface ColumnPieceSpec {
  /** Plan footprint of the piece (m): `pitch_m` in kit.json (includes the corner guards / trim). */
  footprint_m: number;
  /** Width of the visible body above the trim (m): `body_m` in kit.json; the sleeve is scaled from this. */
  body_m: number;
  /** Corner radius of a square body (m): `corner_radius_m` in kit.json; 0 for a round piece. */
  corner_radius_m: number;
  height_m: number;
}

/** How far a rounded corner of radius r pulls the body's corner in along each axis (m), in the piece's own frame: a
 *  point (a, a) is inside the rounded square of half-width h only while a <= h - r(1 - 1/sqrt 2). */
export const cornerInset = (spec: Pick<ColumnPieceSpec, "corner_radius_m">) => spec.corner_radius_m * (1 - Math.SQRT1_2);

/** Pure: the sleeve per kit-matched column, in file order. A column whose piece is not in `pieces` is left out. */
export function columnPlacements(columns: readonly Column[], pieces: Readonly<Record<string, ColumnPieceSpec>>): ColumnPlacement[] {
  const out: ColumnPlacement[] = [];
  for (const c of columns) {
    if (!c.kit) continue;
    const spec = pieces[c.kit];
    if (!spec) continue;
    const w = c.shape === "round" ? (c.diameter ?? c.width) : c.width;
    const d = c.shape === "round" ? (c.diameter ?? c.depth) : c.depth;
    out.push({
      column: c.id,
      piece: c.kit,
      x: c.centre[0],
      y: c.centre[1],
      z: c.base_z,
      yawDeg: c.rotation_deg,
      // The piece's half-width minus the corner inset maps onto the column's half-width plus the margin, so the corner
      // (the farthest point of a square or rect column) lands inside the rounded body even when sx and sz differ.
      sx: (w / 2 + SLEEVE_MARGIN_M) / (spec.body_m / 2 - cornerInset(spec)),
      sy: Math.min(1, (c.height - SLEEVE_TOP_GAP_M) / spec.height_m),
      sz: (d / 2 + SLEEVE_MARGIN_M) / (spec.body_m / 2 - cornerInset(spec)),
    });
  }
  return out;
}

/** The column pieces a kit manifest names, by id, with the footprint and height their sleeve scales from. */
export function columnPieces(kit: Pick<KitManifest, "pieces">): Record<string, ColumnPieceSpec> {
  const out: Record<string, ColumnPieceSpec> = {};
  for (const [id, p] of Object.entries(kit.pieces)) {
    const h = (p as { height_m?: number }).height_m;
    const q = p as { body_m?: number; corner_radius_m?: number };
    if ((COLUMN_USES as readonly string[]).includes(p.use) && typeof h === "number")
      out[id] = { footprint_m: p.pitch_m ?? 0, body_m: q.body_m ?? p.pitch_m ?? 0, corner_radius_m: q.corner_radius_m ?? 0, height_m: h };
  }
  return out;
}

interface PieceAsset {
  gltf: GLTF;
  parts: ReturnType<typeof visibleParts>;
}

export interface ColumnStats {
  modules: number;
  tiles: number;
  /** One draw per part per piece per tile (worst case: every tile in view). */
  drawCallsAllTiles: number;
  trianglesAllTiles: number;
  trianglesWorstTile: number;
}

export interface LoadedColumnKit {
  /** Sleeves that will be drawn (empty when no piece loaded). */
  placements: readonly ColumnPlacement[];
  build(THREE: ThreeNS, env: THREE_NS.Texture, toRenderer: (x: number, y: number, z: number) => THREE_NS.Vector3): { group: THREE_NS.Group; stats: ColumnStats };
  dispose(): void;
}

type Host = Pick<SceneContext, "assetUrl" | "loadGlb">;

function eastColumnFinish(THREE: ThreeNS, env: THREE_NS.Texture, spec: ColumnPieceSpec) {
  const faceWidth = 256, height = 512;
  const canvas = () => {
    const surface = document.createElement("canvas");
    surface.width = faceWidth * 4;
    surface.height = height;
    return surface.getContext("2d")!;
  };
  const colour = canvas(), roughness = canvas();
  colour.fillStyle = "#fff3dd";
  colour.fillRect(0, 0, colour.canvas.width, height);
  roughness.fillStyle = "#909090";
  roughness.fillRect(0, 0, roughness.canvas.width, height);

  // Pale, mipmapped grout keeps the cream field continuous down the approach.
  colour.strokeStyle = "#e5d9c3";
  colour.lineWidth = 2;
  colour.beginPath();
  for (let row = 1; row < 9; row++) {
    const y = Math.round(height * row / 9);
    colour.moveTo(0, y);
    colour.lineTo(colour.canvas.width, y);
  }
  for (let face = 0; face < 4; face++) {
    for (let joint = 1; joint < 3; joint++) {
      const x = face * faceWidth + Math.round(faceWidth * joint / 3);
      colour.moveTo(x, 0);
      colour.lineTo(x, height);
    }
  }
  colour.stroke();

  // x and y are atlas pixels, with y measured up from the floor.
  for (const [x, y, width, rise] of [
    [28, 24, 34, 5], [209, 48, 19, -7], [266, 19, 38, 8], [455, 34, 26, -4],
    [522, 44, 30, -8], [695, 22, 36, 6], [804, 33, 37, 8], [965, 59, 19, -6],
  ] as const) {
    for (const [ctx, fill] of [[colour, "#cbbda5"], [roughness, "#eeeeee"]] as const) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(x, height - y);
      ctx.quadraticCurveTo(x + width / 2, height - y - rise - 4, x + width, height - y - rise);
      ctx.quadraticCurveTo(x + width / 2, height - y - rise + 3, x, height - y);
      ctx.fill();
      ctx.fillRect(x - 4, height - y + 5, 3, 2);
      ctx.fillRect(x + 4, height - y + 11, 2, 3);
    }
  }
  const map = new THREE.CanvasTexture(colour.canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const roughnessMap = new THREE.CanvasTexture(roughness.canvas);
  map.anisotropy = roughnessMap.anisotropy = 4;
  const material = new THREE.MeshStandardMaterial({ map, roughnessMap, roughness: 1, envMap: env, envMapIntensity: KIT_ENV_INTENSITY });
  const geometry = new THREE.BoxGeometry(spec.body_m, spec.height_m, spec.body_m);
  geometry.translate(0, spec.height_m / 2, 0);
  geometry.clearGroups();
  const uv = geometry.getAttribute("uv");
  // BoxGeometry has four vertices per face, ordered +X, -X, +Y, -Y, +Z, -Z.
  for (const [face, strip] of [0, 1, -1, -1, 2, 3].entries()) {
    for (let i = face * 4; i < face * 4 + 4; i++) {
      if (strip === -1) uv.setXY(i, 1 / 24, 0.95);
      else uv.setX(i, (strip + uv.getX(i)) / 4);
    }
  }
  return { part: { geometry, material, matrix: new THREE.Matrix4() }, textures: [map, roughnessMap] };
}

/** Loads the column pieces for this tier. Never throws: a piece that cannot be used drops its own columns only. */
export async function loadColumnKit(THREE: ThreeNS, host: Host & Pick<SceneContext, "previewNext">, kit: KitManifest, columns: readonly Column[], low: boolean): Promise<LoadedColumnKit> {
  const specs = columnPieces(kit);
  const needed = new Set(columns.filter((c) => c.kit && specs[c.kit]).map((c) => c.kit!));
  const assets = new Map<string, PieceAsset>();
  for (const id of [...needed].sort()) {
    const uri = pieceUri(kit, id, low);
    try {
      if (host.assetUrl(uri) === null) throw new Error(`${uri} is not in the station folder`);
      const gltf = await host.loadGlb(uri);
      const parts = visibleParts(THREE, gltf);
      if (!parts.length) throw new Error(`${uri} has no visible mesh`);
      assets.set(id, { gltf, parts });
    } catch (err) {
      console.warn(`[ikebukuro] kit: ${id}: ${err instanceof Error ? err.message : String(err)}; keeping the flat PLATEAU columns`);
    }
  }
  const placements = columnPlacements(columns, specs).filter((p) => assets.has(p.piece));
  const owned: { dispose(): void }[] = [];
  return {
    placements,
    build(THREE, env, toRenderer) {
      const group = new THREE.Group();
      group.name = "ikebukuro_kit_columns";
      group.userData = { gteki_role: "kit_column" };
      const stats: ColumnStats = { modules: placements.length, tiles: 0, drawCallsAllTiles: 0, trianglesAllTiles: 0, trianglesWorstTile: 0 };
      if (!placements.length) return { group, stats };
      const world = placements.map((p) => ({ centre: toRenderer(p.x, p.y, p.z), yaw: (p.yawDeg * Math.PI) / 180, p }));
      const worn = (p: ColumnPlacement) => host.previewNext && (p.column === "col_272" || p.column === "col_275");
      const east = placements.find(worn);
      const batches = [...assets.keys()].sort().map((id) => ({
        id, parts: assets.get(id)!.parts, includes: (p: ColumnPlacement) => p.piece === id && !worn(p),
      }));
      if (east) {
        const { part, textures } = eastColumnFinish(THREE, env, specs[east.piece]!);
        owned.push(part.geometry, part.material, ...textures);
        batches.push({ id: "east_wear", parts: [part], includes: (p) => !!worn(p) });
      }
      const lit = new Map<THREE_NS.Material, THREE_NS.Material>();
      const litOf = (src: THREE_NS.Material) => {
        let m = lit.get(src);
        if (!m) {
          m = src.clone();
          const std = m as THREE_NS.MeshStandardMaterial;
          if (std.isMeshStandardMaterial) {
            std.envMap = env;
            std.envMapIntensity = KIT_ENV_INTENSITY;
          }
          lit.set(src, m);
          owned.push(m);
        }
        return m;
      };
      const base = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
      const triOf = (g: THREE_NS.BufferGeometry) => (g.index ? g.index.count : g.getAttribute("position").count) / 3;
      const tiles = tileGroups(world.map((w) => ({ x: w.centre.x, z: w.centre.z })), tileSize(low));
      let worst = 0;
      for (const [key, idx] of [...tiles].sort(([a], [b]) => (a < b ? -1 : 1))) {
        stats.tiles++;
        let tileTris = 0;
        for (const { id, parts, includes } of batches) {
          const mine = idx.filter((wi) => includes(world[wi]!.p));
          if (!mine.length) continue;
          for (const part of parts) {
            const im = new THREE.InstancedMesh(part.geometry, id === "east_wear" ? part.material : litOf(part.material), mine.length);
            owned.push(im); // its instance-matrix buffer is freed only by its own dispose()
            im.name = `kit_column:${id}:${key}`;
            im.userData = { gteki_role: "kit_column" };
            mine.forEach((wi, i) => {
              const w = world[wi]!;
              q.setFromAxisAngle(up, w.yaw);
              s.set(w.p.sx, w.p.sy, w.p.sz);
              base.compose(w.centre, q, s).multiply(part.matrix);
              im.setMatrixAt(i, base);
            });
            im.instanceMatrix.needsUpdate = true;
            im.computeBoundingSphere();
            group.add(im);
            stats.drawCallsAllTiles++;
            tileTris += triOf(part.geometry) * mine.length;
          }
        }
        stats.trianglesAllTiles += tileTris;
        worst = Math.max(worst, tileTris);
      }
      stats.trianglesWorstTile = worst;
      return { group, stats };
    },
    dispose() {
      for (const o of owned) o.dispose();
      for (const { gltf } of assets.values()) {
        gltf.scene.traverse((o) => {
          const m = o as THREE_NS.Mesh;
          if (!m.isMesh) return;
          m.geometry.dispose();
          const mat = m.material as THREE_NS.MeshStandardMaterial;
          for (const t of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap, mat.emissiveMap, mat.aoMap]) t?.dispose();
          mat.dispose();
        });
      }
    },
  };
}
