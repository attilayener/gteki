import type { Edge, StationBundle } from "@gteki/schema";
import { WALKER_BODY } from "@gteki/scene-api";
import * as THREE from "three";
import { edgePoints } from "./geometry.ts";
import { widthOf } from "./greybox.ts";
import { cutRegions, disposePortalCuts, type CutRegion, type CutResult, type Plane, type PortalCutResources } from "./portalCut.ts";
import { RECIPE_VERSION, StaleRecipe, canonicalJson, sha256Hex, type CutRecipe, type MeshRecord, type RecipeHooks } from "./cutRecipe.ts";
import type { Segment2 } from "./walker.ts";
import { boundaryEdges, unionRings, type PlanPoint } from "./walkableModel.ts";

/** A plan piece flatter than this is a landing. */
const MIN_PIECE_RISE_M = 0.05;
/** Clearance above the walking surface and past the upper landing. */
const WALK_CLEAR_M = 0.3, UPPER_CLEAR_M = 0.05;
/** Vertical connectors whose footprint is cut through horizontal slabs. Elevators come with their own follow-up. */
const VERTICAL_MODES = new Set(["stairs", "escalator"]);
/** A stored mesh larger than this is reported as skipped instead of CPU-cut (load time). */
export const STAIRWELL_VERTEX_LIMIT = 1_000_000;
const BAND_DEPTH_M = 0.3;
const RAIL_HEIGHT_M = 1.1;
const RAIL_RADIUS_M = 0.026;
const POST_RADIUS_M = 0.02;
const POST_SPACING_M = 1.5;
/** Upper-slab faces this far below the upper landing, and up to just above it, are cut where the mesh is a slab. */
const SLAB_BAND_M = 1.2;
/** Mesh roles (`userData.gteki_role`) whose horizontal faces are slabs: always cut in the band. `stairs_ramps` never is. */
const SLAB_ROLES = new Set(["floor", "ceiling"]);
/** Side faces of a slab are near-vertical: |normal.y| below this. */
const VERTICAL_NORMAL_M = 0.1;
/**
 * How far a corner may sit from the walking surface and still count as on it. The surface is a straight line through
 * a flight, but real treads are flat steps that sit up to half a riser off it: 0.2 m maximum riser, half of it plus margin.
 */
const WALKING_SURFACE_TOLERANCE_M = 0.15;
/** Headroom above the walking surface that the primary cut clears: higher faces obstruct nothing and stay. */
const HEADROOM_M = 2.1;
/**
 * Deepest the flight runs under the upper floor and still opens it: below this, a slab up to SLAB_BAND_M thick leaves
 * the headroom over the flight, so the upper floor carries on above it (a long escalator passing under a concourse).
 */
const HOLE_DEPTH_M = HEADROOM_M + SLAB_BAND_M;
/** How far a piece's hole runs past a seam with its neighbour. */
const SEAM_GROW_M = 0.05;
/** Rail pieces shorter than this are dropped. */
const MIN_RAIL_M = 1e-3;
/** Every piece with a direction keeps its rectangle: a dropped one would leave a strip of slab uncut. */
const MIN_PIECE_M = 1e-3;

/**
 * Where along a piece (`along` offsets from its centre) the flight runs `lo` to `hi` metres under the upper floor,
 * clipped to the piece; null when it never does. `highEnd` is the offset where it reaches `lo`, when inside the piece.
 */
function depthInterval(rect: StairwellRect, upperY: number, lo: number, hi: number): { from: number; to: number; highEnd: number | null } | null {
  const slope = rect.rise / (2 * rect.halfLength), depthAt = (along: number) => upperY - (rect.center.y + along * slope);
  if (Math.abs(slope) < 1e-9) {
    const depth = depthAt(0);
    return depth > lo && depth < hi ? { from: -rect.halfLength, to: rect.halfLength, highEnd: null } : null;
  }
  // depth(along) = depthAt(0) - along * slope, so the offset at a given depth is (depthAt(0) - depth) / slope.
  const at = (depth: number) => (depthAt(0) - depth) / slope;
  const from = Math.max(-rect.halfLength, Math.min(at(lo), at(hi))), to = Math.min(rect.halfLength, Math.max(at(lo), at(hi)));
  if (to - from < 1e-6) return null;
  const high = at(lo);
  return { from, to, highEnd: high > -rect.halfLength + 1e-6 && high < rect.halfLength - 1e-6 ? high : null };
}

/** The plan quad of a piece between two `along` offsets. */
function pieceQuad(rect: StairwellRect, from: number, to: number): PlanPoint[] {
  const at = (along: number, across: number) => ({
    x: rect.center.x + rect.along.x * along + rect.across.x * across,
    z: rect.center.z + rect.along.z * along + rect.across.z * across,
  });
  return [at(from, -rect.halfWidth), at(to, -rect.halfWidth), at(to, rect.halfWidth), at(from, rect.halfWidth)];
}

/**
 * The well's hole on the upper floor and its rails, from the model: each opened piece's footprint where the flight runs
 * more than a step and less than HOLE_DEPTH_M under the upper floor, unioned. Rails are the union's boundary, except
 * where the flight meets the floor within a step (the line across the flight the walker steps over).
 */
export function wellRails(well: StairwellWell, opened: readonly StairwellRect[], union = unionRings, others: readonly StairwellWell[] = []): [THREE.Vector3, THREE.Vector3][] {
  const rings: PlanPoint[][] = [], open: [PlanPoint, PlanPoint][] = [], pieces: { rect: StairwellRect; from: number; to: number }[] = [];
  const holes = new Map(opened.map((rect) => [rect, depthInterval(rect, well.upperY, WALKER_BODY.stepUpM, HOLE_DEPTH_M)] as const));
  for (const rect of opened) {
    const hole = holes.get(rect);
    if (!hole) continue;
    // At a seam with the next or previous piece the hole runs SEAM_GROW_M on, so a slightly tilted joint leaves no
    // notch on the walker's way; the outer corner of a real turn stays outside it, railed.
    const index = well.rects.indexOf(rect);
    const from = hole.from <= -rect.halfLength + 1e-6 && index > 0 ? hole.from - SEAM_GROW_M : hole.from;
    const to = hole.to >= rect.halfLength - 1e-6 && index < well.rects.length - 1 ? hole.to + SEAM_GROW_M : hole.to;
    rings.push(pieceQuad(rect, from, to));
    pieces.push({ rect, from, to });
    // The walker leaves the hole upwards across the line where the flight comes within a step of the floor, or, when
    // no hole piece follows, across the hole's upper end.
    const next = well.rects[index + 1], upper = hole.highEnd ?? (hole.to >= rect.halfLength - 1e-6 && !(next && holes.get(next)) ? to : null);
    // Downwards likewise: a hole starting at a seam with a piece that has none because the floor is not over it (open air,
    // or within a step) leads on down the flight; one that is too deep under intact floor is railed. At the stair mouth
    // (the first piece's foot) the guard stays unless it stands within reach of the head of a walker stepping off the
    // flight there (a body height over the flight a radius up it, plus a tread); higher, it is over their head and
    // guards the drop from the upper floor.
    const previous = well.rects[index - 1];
    const previousOpen = previous
      ? !!holes.get(previous) || well.upperY - (previous.center.y + previous.rise / 2) < HOLE_DEPTH_M - 1e-6
      : well.upperY - (rect.center.y - rect.rise / 2) < WALKER_BODY.bodyTopM + WALKER_BODY.stepUpM
        + WALKER_BODY.radiusM * Math.abs(rect.rise) / (2 * rect.halfLength);
    const lower = previousOpen && !(previous && holes.get(previous)) && hole.from <= -rect.halfLength + 1e-6 ? from : null;
    for (const along of [upper, lower]) {
      if (along === null) continue;
      const [a, , , d] = pieceQuad(rect, along, along);
      open.push([a!, d!]);
    }
  }
  if (!rings.length) return [];
  // polygon-clipping can throw on exactly shared edges ("Unable to complete output ring"); one well's rails then come
  // from its pieces' own outlines, less what lies inside another piece (as the union would), rather than failing the
  // whole station's cut.
  let polygons: ReturnType<typeof unionRings>, inside: typeof pieces = [];
  try { polygons = union(rings); } catch { polygons = rings.map((ring) => [ring]); inside = pieces; }
  // No rail stands where a piece of this stair or another runs within a body height of the rail's floor (a landing or
  // a turn the walker is on, or a flight stacked over this one starting from that floor).
  const walked = [well, ...others.filter((other) => other !== well)].flatMap((stair) => [...stair.rects, ...(stair.landings ?? [])]).flatMap((rect) => {
    const reach = depthInterval(rect, well.upperY, -WALKER_BODY.bodyTopM, WALKER_BODY.bodyTopM);
    return reach ? [{ rect, from: reach.from, to: reach.to }] : [];
  });
  return boundaryEdges(polygons, open).flatMap(([a, b]) => outside(new THREE.Vector3(a.x, 0, a.z), new THREE.Vector3(b.x, 0, b.z), [...walked, ...inside]));
}

/** The parts of a plan segment outside the strict interior of each piece's along-interval [from, to]. */
function outside(from: THREE.Vector3, to: THREE.Vector3, pieces: readonly { rect: StairwellRect; from: number; to: number }[]): [THREE.Vector3, THREE.Vector3][] {
  const delta = to.clone().sub(from), inset = 1e-3;
  let intervals: [number, number][] = [[0, 1]];
  for (const { rect, from: lo0, to: hi0 } of pieces) {
    let lo = 0, hi = 1;
    for (const [axis, min, max] of [[rect.along, lo0 + inset, hi0 - inset], [rect.across, -rect.halfWidth + inset, rect.halfWidth - inset]] as const) {
      const start = from.clone().sub(rect.center).dot(axis), step = delta.dot(axis);
      if (Math.abs(step) < 1e-9) { if (start <= min || start >= max) { lo = 1; hi = 0; break; } }
      else {
        const a = (min - start) / step, b = (max - start) / step;
        lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
      }
    }
    if (hi - lo < 1e-6) continue;
    intervals = intervals.flatMap(([a, b]) => hi <= a || lo >= b ? [[a, b]] : [...(lo > a ? [[a, lo] as [number, number]] : []), ...(hi < b ? [[hi, b] as [number, number]] : [])]);
  }
  return intervals.filter(([a, b]) => (b - a) * delta.length() > MIN_RAIL_M).map(([a, b]) => [from.clone().addScaledVector(delta, a), from.clone().addScaledVector(delta, b)]);
}

/** The plan rectangle of one straight piece of a connector, in renderer coordinates. */
export interface StairwellRect {
  center: THREE.Vector3;
  along: THREE.Vector3;
  across: THREE.Vector3;
  halfLength: number;
  halfWidth: number;
  /** Height change along the piece, from its start to its end. */
  rise: number;
}

export interface StairwellWell {
  edgeId: string;
  mode: Edge["mode"];
  /** Renderer heights of the two landings. */
  lowerY: number;
  upperY: number;
  rects: StairwellRect[];
  /** The level pieces before the first and after the last flight piece: walked, never cut or railed. */
  landings?: StairwellRect[];
  /** Plan point where the top flight piece's centreline ends: its rectangle's end side is the arrival side, never railed. */
  arrival: THREE.Vector3;
  /** Set when the connector cannot be cut cleanly: it has no rects, nothing is cut or railed, and it counts as skipped. */
  skipped?: string;
}

export interface StairwellStats {
  wells: number;
  cutTriangles: number;
  skippedMeshes: number;
  railM: number;
  cutMeshes: number;
  cutMs: number;
  /** Connectors left uncut because their arrival side could not be determined. */
  skippedWells: number;
  /** How the cut was made: replayed from a recipe, cut live, or live after a recipe was refused (stale). */
  recipe: "replayed" | "live" | "stale";
}

export interface StairwellCut {
  stats: StairwellStats;
  /** Rail collision, renderer-frame wall segments. */
  walls: Segment2[];
  /** Rail and glass meshes, to add to the collider and camera targets. */
  colliders: THREE.Object3D[];
  /** Stops the follow camera only: without this it can pass behind a band, which then fills the view. */
  cameraBlockers: THREE.Object3D[];
  /** Rail, glass and (when no greybox shell takes it) the edge band. */
  finish: THREE.Group | null;
  bandTriangles: number;
  /** Triangles added by the band, rail and glass. */
  finishTriangles: number;
  /** Meshes the cut could not process, as `name: reason`. */
  skipped: string[];
  resources: PortalCutResources;
  /** Hash of the cut-stage mesh keys, as a recipe header keeps it. */
  meshKeysHash: number;
  /** Restore the scene geometry the cut replaced. */
  dispose(): void;
}

export interface StairwellOptions {
  walkable?: ReadonlySet<THREE.Object3D>;
  tier: "high" | "low";
  /** The greybox shell that receives the edge band; null puts it in the finish group. */
  greyboxRoot?: THREE.Object3D | null;
  vertexLimit?: number;
  /** Collision meshes that may sit outside `root` (walkable, collider and camera-blocker proxies); cut with the same regions, camera blockers excepted — they are never cut (#1031). */
  collision?: readonly THREE.Object3D[];
  /** A baked recipe for this tier: replayed when it matches the live wells and scene, otherwise the live cut runs. */
  recipe?: CutRecipe | null;
  /** Replay matching base meshes and cut preview changes live. */
  replayCompatibleMeshes?: boolean;
  /** Bake only: the live cut records every mesh it reaches here. */
  record?: MeshRecord[];
  /**
   * The station's env map, at a station lit through baked maps and env maps only: the rail becomes a Standard
   * material that takes it, since Lambert takes no diffuse IBL (#1008). Absent: Lambert as before.
   */
  envMap?: THREE.Texture | null;
}

/** One well per traversable stairs / escalator edge that has a vertical run worth cutting. */
export function stairwellWells(bundle: StationBundle, traversable: (edge: Edge) => boolean): StairwellWell[] {
  const nodes = new Map(bundle.nodes.map((node) => [node.id, node]));
  const floors = new Map(bundle.floors.map((floor) => [floor.id, floor]));
  const wells: StairwellWell[] = [];
  for (const edge of bundle.edges) {
    // Stacked retail flights already have an open well and their own side rails.
    if (!VERTICAL_MODES.has(edge.mode) || edge.attributes?.authoredStairwell === true || !traversable(edge)) continue;
    const points = edgePoints(bundle, edge, nodes, floors);
    if (points.length < 2) continue;
    const lowerY = Math.min(points[0]!.y, points.at(-1)!.y), upperY = Math.max(points[0]!.y, points.at(-1)!.y);
    // Order bottom to top, so the last rectangle is the arrival piece.
    const ordered = points[0]!.y <= points.at(-1)!.y ? points : [...points].reverse();
    const rects: StairwellRect[] = [], landings: StairwellRect[] = [];
    const rising = ordered.slice(1).map((point, i) => Math.abs(point.y - ordered[i]!.y) >= MIN_PIECE_RISE_M);
    const firstFlight = rising.indexOf(true), lastFlight = rising.lastIndexOf(true);
    if (lastFlight < 0) continue;
    for (let i = 1; i < ordered.length; i++) {
      const a = ordered[i - 1]!, b = ordered[i]!;
      const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
      // Keep short rising end pieces too, or the entrance or exit keeps a strip of intact slab.
      const landing = !rising[i - 1] && (i - 1 < firstFlight || i - 1 > lastFlight);
      if (length < MIN_PIECE_M) continue;
      const along = new THREE.Vector3(dx / length, 0, dz / length);
      const across = new THREE.Vector3(-along.z, 0, along.x);
      (landing ? landings : rects).push({ center: new THREE.Vector3((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), along, across, halfLength: length / 2, halfWidth: (widthOf(edge) + 0.2) / 2, rise: b.y - a.y });
    }
    // The arrival is where the top flight piece's centreline ends (not the end of any landing after it).
    // Its rectangle is cut only when that piece is long enough to have one; otherwise the connector is skipped.
    const exit = ordered[lastFlight]!, end = ordered[lastFlight + 1]!;
    const arrival = new THREE.Vector3(end.x, 0, end.z);
    if (Math.hypot(end.x - exit.x, end.z - exit.z) < MIN_PIECE_M) {
      wells.push({ edgeId: edge.id, mode: edge.mode, lowerY, upperY, rects: [], arrival, skipped: "top flight piece too short for an arrival side" });
      continue;
    }
    wells.push({ edgeId: edge.id, mode: edge.mode, lowerY, upperY, rects, ...(landings.length ? { landings } : {}), arrival });
  }
  return wells;
}

function rectPlanes(rect: StairwellRect, upperY: number): Plane[] {
  const along = rect.along, across = rect.across, c = rect.center;
  const dot = (p: THREE.Vector3, axis: THREE.Vector3) => (p.x - c.x) * axis.x + (p.z - c.z) * axis.z;
  return [
    p => rect.halfLength + dot(p, along),
    p => rect.halfLength - dot(p, along),
    p => rect.halfWidth + dot(p, across),
    p => rect.halfWidth - dot(p, across),
    p => p.y - c.y - dot(p, along) * rect.rise / (2 * rect.halfLength) - WALK_CLEAR_M - 1e-6,
    p => upperY + UPPER_CLEAR_M - p.y,
    // Only faces inside the headroom above the flight are cut.
    p => HEADROOM_M - (p.y - c.y - dot(p, along) * rect.rise / (2 * rect.halfLength)),
  ];
}

const horizontal = (normal: THREE.Vector3): boolean => Math.abs(normal.y) > 0.9;
const stairModel = (mesh: THREE.Object3D): boolean => mesh.userData.gteki_role === "stairs_ramps" || mesh.userData.goldenRole === "stairs_ramps";

function rectCorners(rect: StairwellRect, height: number, from = -rect.halfLength, to = rect.halfLength): THREE.Vector3[] {
  return [[from, -1], [to, -1], [to, 1], [from, 1]].map(([l, w]) => rect.center.clone()
    .addScaledVector(rect.along, l!).addScaledVector(rect.across, w! * rect.halfWidth)
    .setY(height));
}

/**
 * Convex regions for the cut. The first is from above the walking surface to just above the upper landing.
 * The second is the upper slab's band inside the footprint: every horizontal face of a `floor` or `ceiling`
 * mesh is cut there, wherever it lies, so both faces of a slab over the top of the flight go. Any other
 * mesh (stairs, kit, or no role) is left to the first region alone.
 */
export function stairwellRegions(wells: readonly StairwellWell[]): CutRegion[] {
  const regions: CutRegion[] = [];
  // Each mesh's horizontal faces are read once, however many rectangles ask about it.
  const facesCache = new WeakMap<THREE.Object3D, HorizontalFace[]>();
  const horizontalFacesOf = (mesh: THREE.Object3D): HorizontalFace[] => {
    let found = facesCache.get(mesh);
    if (!found) { found = horizontalFaces(mesh); facesCache.set(mesh, found); }
    return found;
  };
  for (const well of wells) {
    for (const rect of well.rects) {
      const corners = [...rectCorners(rect, rect.center.y - Math.abs(rect.rise) / 2 + WALK_CLEAR_M), ...rectCorners(rect, well.upperY + UPPER_CLEAR_M)];
      regions.push({
        key: rect, bounds: new THREE.Box3().setFromPoints(corners), planes: rectPlanes(rect, well.upperY), clip: null, accepts: horizontal,
        finishIncline: true,
        // Stair models tagged by either role field are never cut, even where another flight passes above the footprint.
        rejectsMesh: stairModel,
        admits: (piece, mesh, triangle) => !onWalkingSurface(piece, triangle, well),
      });
      // The upper slab opens only where the flight runs less than HOLE_DEPTH_M under it; deeper, the floor carries on.
      const reach = depthInterval(rect, well.upperY, -Infinity, HOLE_DEPTH_M);
      if (!reach) continue;
      const floorY = well.upperY - SLAB_BAND_M;
      const band = [...rectCorners(rect, floorY), ...rectCorners(rect, well.upperY + UPPER_CLEAR_M)];
      const planes = rectPlanes(rect, well.upperY).slice(0, 4);
      const along = (p: THREE.Vector3) => (p.x - rect.center.x) * rect.along.x + (p.z - rect.center.z) * rect.along.z;
      planes.push(p => along(p) - reach.from, p => reach.to - along(p));
      planes.push(p => p.y - floorY - 1e-6, p => well.upperY + UPPER_CLEAR_M - p.y);
      const levelCache = new WeakMap<THREE.Object3D, BandLevels>();
      const levelsOf = (mesh: THREE.Object3D): BandLevels => {
        let found = levelCache.get(mesh);
        if (!found) { found = bandLevels(horizontalFacesOf(mesh), rect, floorY, well.upperY + UPPER_CLEAR_M); levelCache.set(mesh, found); }
        return found;
      };
      regions.push({
        key: rect, bounds: new THREE.Box3().setFromPoints(band), planes, clip: null,
        finishIncline: true,
        // Horizontal faces, and near-vertical side faces that the slab levels below decide.
        accepts: (normal) => horizontal(normal) || Math.abs(normal.y) < VERTICAL_NORMAL_M,
        // A collision proxy (the merged ceiling caps) is cut by its own slab levels, as an untagged mesh is, so it opens
        // with the visible ceiling it stands in for; other tagged roles are never band slabs.
        rejectsMesh: (mesh) => { if (stairModel(mesh)) return true; const role = mesh.userData.gteki_role; return role !== undefined && role !== "collider" && !SLAB_ROLES.has(role); },
        admits: (piece, mesh, triangle) => {
          const role = mesh.userData.gteki_role;
          if (onWalkingSurface(piece, triangle, well)) return false;
          // The triangle, not its clipped piece, decides the orientation and the height span.
          const [a, b, c] = triangle as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
          const normal = b.clone().sub(a).cross(c.clone().sub(a));
          if (normal.lengthSq() === 0) return false;
          normal.normalize();
          const levels = levelsOf(mesh);
          if (horizontal(normal)) {
            if (SLAB_ROLES.has(role)) return true;
            return levels.outside.has(levelOf((a.y + b.y + c.y) / 3));
          }
          // A side face is cut only when its height span lies within the mesh's admitted slab levels (+/- 5 cm).
          const slab = SLAB_ROLES.has(role) ? levels.all : levels.outside;
          if (!slab.size) return false;
          const lo = Math.min(...slab) - 0.05 - 1e-6, hi = Math.max(...slab) + 0.05 + 1e-6;
          return Math.min(a.y, b.y, c.y) >= lo && Math.max(a.y, b.y, c.y) <= hi;
        },
      });
    }
  }
  return regions;
}

/** Cut the scene's horizontal slabs open along every traversable vertical connector; finish the well edges and rails. */
export function cutStairwells(root: THREE.Object3D, wells: readonly StairwellWell[], options: StairwellOptions): StairwellCut {
  const freshResources = (): PortalCutResources => ({ geometries: [], materials: [], portalMeshes: new Map(), originals: new Map(), clippedMeshes: [], instances: [] });
  let resources = freshResources();
  const live = wells.filter((well) => !well.skipped);
  const regions = stairwellRegions(live);
  // Events name their region by its rectangle's index in this order.
  const keys = live.flatMap((well) => well.rects);
  // A camera blocker is filled in the background, so cutting one made the recipe depend on load order (#1031).
  const collision = (options.collision ?? []).filter((mesh) => mesh.userData.gteki_role !== "camera_blocker");
  const cutLive = (hooks?: RecipeHooks): CutResult => cutRegions([root, ...collision], regions, resources, options.walkable ?? new Set(), false, options.vertexLimit ?? STAIRWELL_VERTEX_LIMIT, hooks);
  let recipe: StairwellStats["recipe"] = "live";
  let cut: CutResult;
  const baked = options.recipe;
  if (options.record) cut = cutLive({ keys, record: options.record });
  else if (baked && recipeMatches(baked, wells, options.tier, keys.length)) {
    try {
      cut = cutLive({ keys, replay: baked.meshes, replayCompatibleMeshes: options.replayCompatibleMeshes });
      if (!options.replayCompatibleMeshes && cut.meshKeysHash !== baked.meshKeysHash) throw new StaleRecipe("the cut meshes differ from the recipe");
      recipe = "replayed";
    } catch (error) {
      if (!(error instanceof StaleRecipe)) throw error;
      // Put back what the replay replaced, then cut live from the untouched scene.
      disposePortalCuts(resources);
      resources = freshResources();
      cut = cutLive(); recipe = "stale";
    }
  } else {
    cut = cutLive();
    if (baked) recipe = "stale";
  }
  const cutWells = live.filter((well) => well.rects.some((rect) => (cut.perRegion.get(rect) ?? 0) > 0));
  const heights = new Map<StairwellRect, number[]>();
  for (const well of live) for (const rect of well.rects) heights.set(rect, cut.heights.get(rect) ?? []);

  const bands: number[] = [];
  const modelledSlabEdges: string[] | undefined = root.userData.modelledStairwellSlabEdges;
  for (const well of cutWells) {
    // The authored slab finishes this well. A generic band can cross its surveyed switchback landing.
    if (modelledSlabEdges?.includes(well.edgeId)) continue;
    for (const [index, rect] of well.rects.entries()) {
      // Only flat removed polygons supply a horizontal slab level.
      const maxima = cut.maxHeights.get(rect) ?? [];
      const levels = new Set((heights.get(rect) ?? []).filter((y, i) => Math.abs(y - maxima[i]!) < 1e-5).map(levelOf));
      // Bands follow the cut's height interval, not the entire footprint: a lower slab only opens
      // within headroom of the flight. Extending its band farther fences off passages below it.
      const reach = depthInterval(rect, well.upperY, -Infinity, HOLE_DEPTH_M);
      for (const level of levels) {
        const inSlab = level >= well.upperY - SLAB_BAND_M - 1e-6;
        const opening = inSlab ? reach : depthInterval(rect, level, WALK_CLEAR_M, HEADROOM_M);
        if (!opening) continue;
        // #1285: rounding the level can move it across the slab cutoff.
        addBand(bands, rect, level, well.rects, index, !inSlab && level < well.upperY - SLAB_BAND_M - 0.025 - 1e-6, opening);
      }
      for (const [from, to] of cut.inclinedEdges.get(rect) ?? []) {
        const along = alongOf(rect, from, to);
        if (isStairMouth(rect, well.rects, index, along)) continue;
        const acrossSpan = (to.x - from.x) * rect.across.x + (to.z - from.z) * rect.across.z;
        const y = (from.y + to.y) / 2;
        const riseY = rect.center.y + along * rect.rise / (2 * rect.halfLength);
        // A band running across the flight under the upper slab must stay beyond its headroom.
        if (y < well.upperY - SLAB_BAND_M && Math.abs(acrossSpan) > 1e-6 && y - riseY < HEADROOM_M - 1e-3) continue;
        for (const [a, b] of sideRemainder(from, to, rect, well.rects)) {
          quad(bands, a, b, b.clone().setY(b.y - BAND_DEPTH_M), a.clone().setY(a.y - BAND_DEPTH_M));
        }
      }
    }
  }

  const railPositions: number[] = [], railColors: number[] = [], glassPositions: number[] = [], walls: Segment2[] = [];
  const steel = new THREE.Color(0xaab2b5).toArray();
  const modelledRailEdges: string[] | undefined = root.userData.modelledStairwellRailEdges;
  for (const well of cutWells) {
    if (modelledRailEdges?.includes(well.edgeId)) continue;
    const opened = well.rects.filter((rect) => (cut.maxHeights.get(rect) ?? []).some((y) => y >= well.upperY - 0.3 - 1e-6));
    for (const [from, to] of wellRails(well, opened, unionRings, live)) {
      addRail(railPositions, railColors, from, to, well.upperY, steel);
      walls.push({ ax: from.x, az: from.z, bx: to.x, bz: to.z, yMin: well.upperY, yMax: well.upperY + RAIL_HEIGHT_M });
      if (options.tier === "high") addGlass(glassPositions, from, to, well.upperY);
    }
  }

  const finish = new THREE.Group();
  finish.name = "greybox-stairwell";
  const colliders: THREE.Object3D[] = [], cameraBlockers: THREE.Object3D[] = [];
  const bandTarget = options.greyboxRoot ? (options.greyboxRoot.getObjectByName("greybox-shell") as THREE.Mesh | undefined) : undefined;
  let bandTriangles = 0;
  if (bands.length) {
    if (bandTarget) bandTriangles = appendShellQuads(bandTarget, bands, shellShade(new THREE.Color(0x8a8c88)));
    else {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(bands, 3));
      geometry.computeVertexNormals();
      // Basic, not Lambert: a station with baked lighting has no lights in the scene, so Lambert renders black.
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0x8a8c88, side: THREE.DoubleSide }));
      mesh.name = "greybox-stairwell-band";
      mesh.userData = { greybox: true, approximate: true, stairwellBandFaceStart: 0 };
      finish.add(mesh); cameraBlockers.push(mesh);
      bandTriangles = bands.length / 9;
    }
  }
  if (railPositions.length) {
    const rail = colorMesh("greybox-stairwell-rail", railPositions, railColors, options.envMap ?? null);
    finish.add(rail); colliders.push(rail);
  }
  if (glassPositions.length) {
    const material = new THREE.MeshBasicMaterial({ color: 0xbfd4d8, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(glassPositions, 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = "greybox-stairwell-glass";
    mesh.userData = { greybox: true, approximate: true };
    finish.add(mesh); colliders.push(mesh);
  }
  const railM = walls.reduce((sum, w) => sum + Math.hypot(w.bx - w.ax, w.bz - w.az), 0);
  let finishTriangles = 0;
  finish.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.isMesh) finishTriangles += mesh.geometry.getAttribute("position").count / 3; });
  finishTriangles = Math.round(finishTriangles);
  return {
    stats: { wells: cutWells.length, cutTriangles: cut.cutTriangles, skippedMeshes: cut.skipped.length, railM, cutMeshes: cut.cutMeshes, cutMs: cut.cutMs, skippedWells: wells.length - live.length, recipe },
    meshKeysHash: cut.meshKeysHash,
    walls, colliders, cameraBlockers, finish: finish.children.length ? finish : null, bandTriangles, finishTriangles, skipped: cut.skipped,
    resources, dispose: () => {
      // The finish meshes are ours; the cut meshes' originals are restored by disposePortalCuts.
      finish.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.dispose();
      });
      disposePortalCuts(resources);
    },
  };
}

/**
 * Wells coordinates are hashed at 1e-6 m: far below every cut tolerance, and coarse enough that a last-bit
 * difference between engines cannot change the hash (Math.hypot is implementation-approximated, #1012).
 */
const WELLS_HASH_PRECISION_M = 1e-6;

/** A copy of `value` with every number rounded to WELLS_HASH_PRECISION_M and -0 made +0, so the hash is canonical. */
function roundedForHash(value: unknown): unknown {
  if (typeof value === "number") {
    const rounded = Math.round(value / WELLS_HASH_PRECISION_M) * WELLS_HASH_PRECISION_M;
    return Object.is(rounded, -0) ? 0 : rounded;
  }
  if (Array.isArray(value)) return value.map(roundedForHash);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, roundedForHash(inner)]));
  return value;
}

/**
 * Hash of a well set for a recipe: the one way it is made, shared by the bake and the replay check (#650).
 * Rounded first (#1012): stairwellWells derives lengths with Math.hypot, whose last bits engines may differ on,
 * so hashing raw doubles staled every baked recipe on WebKit.
 */
export function wellsSha256(wells: readonly StairwellWell[]): string {
  return sha256Hex(canonicalJson(roundedForHash(wells)));
}

/** A baked recipe applies to these wells only when its version, tier, region count and wells hash all match. */
function recipeMatches(recipe: CutRecipe, wells: readonly StairwellWell[], tier: "high" | "low", keyCount: number): boolean {
  return recipe.version === RECIPE_VERSION && recipe.tier === tier && recipe.keyCount === keyCount && recipe.wellsSha256 === wellsSha256(wells);
}

/** The plan offset of the midpoint of the side `from`→`to` along the rectangle's own axis. */
function alongOf(rect: StairwellRect, from: THREE.Vector3, to: THREE.Vector3): number {
  const mid = from.clone().add(to).multiplyScalar(0.5);
  return (mid.x - rect.center.x) * rect.along.x + (mid.z - rect.center.z) * rect.along.z;
}

/**
 * The parts of the plan side `from`→`to` of `self` that are neither inside nor on another rectangle of
 * `others`: a 1-D interval subtraction along the side, so an L-shaped opening keeps only its outer parts.
 */
function sideRemainder(from: THREE.Vector3, to: THREE.Vector3, self: StairwellRect, others: readonly StairwellRect[]): [THREE.Vector3, THREE.Vector3][] {
  const delta = to.clone().sub(from);
  let intervals: [number, number][] = [[0, 1]];
  for (const other of others) {
    if (other === self) continue;
    let lo = 0, hi = 1;
    for (const [axis, half] of [[other.along, other.halfLength], [other.across, other.halfWidth]] as const) {
      const start = from.clone().sub(other.center).dot(axis), step = delta.dot(axis);
      if (Math.abs(step) < 1e-9) { if (Math.abs(start) > half + 1e-6) { lo = 1; hi = 0; break; } }
      else {
        const a = (-half - start) / step, b = (half - start) / step;
        lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
      }
    }
    if (hi - lo < 1e-6) continue;
    intervals = intervals.flatMap(([a, b]) => hi <= a || lo >= b ? [[a, b]] : [ ...(lo > a ? [[a, lo] as [number, number]] : []), ...(hi < b ? [[hi, b] as [number, number]] : []) ]);
  }
  return intervals.filter(([a, b]) => b - a > 1e-6).map(([a, b]) => [from.clone().addScaledVector(delta, a), from.clone().addScaledVector(delta, b)]);
}

const levelOf = (y: number): number => Math.round(y * 20) / 20;

/**
 * True for a piece of an upward-facing triangle (orientation from the whole triangle, as its winding stores it)
 * whose every corner lies within WALKING_SURFACE_TOLERANCE_M of a walking surface of the well (a flight or an intermediate landing) at
 * that corner's plan point. Faces at the upper floor's own level are not walking surfaces, so the upper slab is
 * still cut. No region cuts these.
 */
function onWalkingSurface(piece: readonly THREE.Vector3[], triangle: readonly THREE.Vector3[], well: StairwellWell): boolean {
  const [a, b, c] = triangle as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  // Only an upward-facing face (as its winding stores it) can be a walking surface; an underside never is.
  const normal = b.clone().sub(a).cross(c.clone().sub(a));
  if (normal.lengthSq() === 0 || normal.normalize().y <= 0.7) return false;
  // Every corner must sit on a walking surface at its own plan point: a large triangle that crosses the headroom is cut.
  return piece.every((v) => {
    if (v.y >= well.upperY - 0.1) return false;
    return well.rects.some((rect) => {
      const dx = v.x - rect.center.x, dz = v.z - rect.center.z;
      const along = dx * rect.along.x + dz * rect.along.z, across = dx * rect.across.x + dz * rect.across.z;
      if (Math.abs(along) > rect.halfLength + 1e-3 || Math.abs(across) > rect.halfWidth + 1e-3) return false;
      const surface = rect.center.y + along * rect.rise / (2 * rect.halfLength);
      return Math.abs(v.y - surface) <= WALKING_SURFACE_TOLERANCE_M + 1e-6;
    });
  });
}

/** A horizontal triangle of a mesh, in world space: its mean height and its corners as x, y, z triples. */
interface HorizontalFace { y: number; corners: number[] }

/**
 * For an unroled mesh: the height levels (5 cm) of its horizontal triangles inside the band that have a vertex
 * outside the rectangle in plan. A slab's faces run past the footprint, so their levels are admitted; a tread
 * level whose triangles all lie inside the footprint is not.
 */
interface BandLevels {
  /** Levels of every horizontal triangle inside the band. */
  all: Set<number>;
  /** The levels that have a horizontal triangle with a vertex outside the rectangle in plan. */
  outside: Set<number>;
}

/** The horizontal triangles of a mesh, in world space. One pass over the mesh, shared by every rectangle. */
function horizontalFaces(mesh: THREE.Object3D): HorizontalFace[] {
  const faces: HorizontalFace[] = [];
  const geometry = (mesh as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
  const position = geometry?.getAttribute("position");
  if (!geometry || !position) return faces;
  mesh.updateWorldMatrix(true, false);
  const index = geometry.index, count = index ? index.count : position.count;
  const vs = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i + 2 < count; i += 3) {
    for (let j = 0; j < 3; j++) vs[j]!.fromBufferAttribute(position, index ? index.getX(i + j) : i + j).applyMatrix4(mesh.matrixWorld);
    // Same arithmetic as normal.normalize() in `horizontal`, without the temporaries.
    n.crossVectors(e1.copy(vs[1]!).sub(vs[0]!), e2.copy(vs[2]!).sub(vs[0]!));
    if (n.lengthSq() === 0 || !horizontal(n.normalize())) continue;
    faces.push({ y: (vs[0]!.y + vs[1]!.y + vs[2]!.y) / 3, corners: [vs[0]!.x, vs[0]!.y, vs[0]!.z, vs[1]!.x, vs[1]!.y, vs[1]!.z, vs[2]!.x, vs[2]!.y, vs[2]!.z] });
  }
  return faces;
}

function bandLevels(faces: readonly HorizontalFace[], rect: StairwellRect, floorY: number, topY: number): BandLevels {
  const all = new Set<number>(), outside = new Set<number>();
  const outsidePlan = (x: number, z: number) => {
    const d = (x - rect.center.x) * rect.along.x + (z - rect.center.z) * rect.along.z;
    const a = (x - rect.center.x) * rect.across.x + (z - rect.center.z) * rect.across.z;
    return Math.abs(d) > rect.halfLength + 1e-3 || Math.abs(a) > rect.halfWidth + 1e-3;
  };
  for (const face of faces) {
    const y = face.y;
    if (y < floorY - 1e-6 || y > topY + 1e-6) continue;
    all.add(levelOf(y));
    const c = face.corners;
    if (outsidePlan(c[0]!, c[2]!) || outsidePlan(c[3]!, c[5]!) || outsidePlan(c[6]!, c[8]!)) outside.add(levelOf(y));
  }
  return { all, outside };
}

/** The first piece's start and last piece's end meet floors, rather than a slab edge. */
const isStairMouth = (rect: StairwellRect, pieces: readonly StairwellRect[], index: number, along: number): boolean =>
  (index === 0 && along < -rect.halfLength + 1e-3) || (index === pieces.length - 1 && along > rect.halfLength - 1e-3);

/** Band around one rectangle's cut boundary, on the sides no other piece of the same well covers. */
function addBand(out: number[], rect: StairwellRect, level: number, pieces: readonly StairwellRect[], index: number, lowerLevel: boolean, reach?: { from: number; to: number }): void {
  const corners = rectCorners(rect, 0, reach?.from, reach?.to);
  for (let i = 0; i < 4; i++) {
    const from = corners[i]!, to = corners[(i + 1) % 4]!;
    const along = alongOf(rect, from, to);
    if (isStairMouth(rect, pieces, index, along)) continue;
    const alongSpan = (to.x - from.x) * rect.along.x + (to.z - from.z) * rect.along.z;
    // #1285: suppress spurious lower-level bands in headroom; slab edges stay because the slab fixes the overhang.
    if (lowerLevel && Math.abs(alongSpan) < 1e-6 && level - (rect.center.y + along * rect.rise / (2 * rect.halfLength)) < HEADROOM_M - 1e-3) continue;
    for (const [a, b] of sideRemainder(from, to, rect, pieces)) {
      quad(out, a.clone().setY(level), b.clone().setY(level), b.clone().setY(level - BAND_DEPTH_M), a.clone().setY(level - BAND_DEPTH_M));
    }
  }
}

function addRail(out: number[], colors: number[], from: THREE.Vector3, to: THREE.Vector3, baseY: number, color: number[]): void {
  const a = from.clone().setY(baseY + RAIL_HEIGHT_M), b = to.clone().setY(baseY + RAIL_HEIGHT_M);
  tube(out, colors, a, b, RAIL_RADIUS_M, color);
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  const posts = Math.max(1, Math.round(length / POST_SPACING_M));
  for (let i = 0; i <= posts; i++) {
    const t = i / posts, p = from.clone().lerp(to, t).setY(baseY);
    tube(out, colors, p, p.clone().setY(baseY + RAIL_HEIGHT_M), POST_RADIUS_M, color);
  }
}

function addGlass(out: number[], from: THREE.Vector3, to: THREE.Vector3, baseY: number): void {
  const a = from.clone().setY(baseY + 0.1), b = to.clone().setY(baseY + 0.1);
  const c = to.clone().setY(baseY + RAIL_HEIGHT_M - 0.1), d = from.clone().setY(baseY + RAIL_HEIGHT_M - 0.1);
  quad(out, a, b, c, d);
}

function quad(out: number[], a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3): void {
  for (const p of [a, b, c, a, c, d]) out.push(p.x, p.y, p.z);
}

/** A capped tube with `segments` sides, from `a` to `b`; open ends sit under a post or inside the floor. */
function tube(out: number[], colors: number[], a: THREE.Vector3, b: THREE.Vector3, radius: number, color: number[], segments = 6): void {
  const axis = b.clone().sub(a), length = axis.length();
  if (length < 1e-6) return;
  axis.divideScalar(length);
  const helper = Math.abs(axis.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(axis, helper).normalize();
  const v = new THREE.Vector3().crossVectors(axis, u).normalize();
  const ring = (center: THREE.Vector3, angle: number) => center.clone().addScaledVector(u, Math.cos(angle) * radius).addScaledVector(v, Math.sin(angle) * radius);
  for (let i = 0; i < segments; i++) {
    const a0 = i * Math.PI * 2 / segments, a1 = (i + 1) * Math.PI * 2 / segments;
    const tri = [ring(a, a0), ring(b, a0), ring(b, a1), ring(a, a0), ring(b, a1), ring(a, a1)];
    for (const p of tri) { out.push(p.x, p.y, p.z); colors.push(color[0]!, color[1]!, color[2]!); }
  }
}

function colorMesh(name: string, positions: number[], colors: number[], envMap: THREE.Texture | null): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  // Lambert ignores an env map's diffuse light, so an env-lit station needs Standard; elsewhere Lambert as before (#1008).
  const material = envMap
    ? new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, side: THREE.DoubleSide, envMap })
    : new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.userData = { greybox: true, approximate: true };
  return mesh;
}

/** Per-channel factor that turns the greybox shell material's tone into `target`. */
function shellShade(target: THREE.Color): [number, number, number] {
  const shell = new THREE.Color(0x9a9690);
  return [target.r / shell.r, target.g / shell.g, target.b / shell.b];
}

/** Append quads to the greybox shell mesh (position, packed colour and packed normal), so the band adds no draw. */
function appendShellQuads(mesh: THREE.Mesh, positions: number[], shade: [number, number, number]): number {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute("position"), color = geometry.getAttribute("color"), normal = geometry.getAttribute("normal");
  if (!position || !color || !normal) return 0;
  const oldPositions = position.array as Float32Array, oldColors = color.array as Uint8Array, oldNormals = normal.array as Int8Array;
  const nextPositions = new Float32Array(oldPositions.length + positions.length);
  nextPositions.set(oldPositions); nextPositions.set(positions, oldPositions.length);
  const nextColors = new Uint8Array(oldColors.length + positions.length);
  nextColors.set(oldColors);
  const packed = shade.map((value) => Math.round(Math.min(1, Math.max(0, value)) * 255));
  for (let i = oldColors.length, vertex = 0; i < nextColors.length; i += 3, vertex++) for (let c = 0; c < 3; c++) nextColors[i + c] = packed[c]!;
  const nextNormals = new Int8Array(oldNormals.length + positions.length);
  nextNormals.set(oldNormals);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = oldNormals.length, source = 0; i < nextNormals.length; i += 9, source += 9) {
    a.fromArray(positions, source); b.fromArray(positions, source + 3); c.fromArray(positions, source + 6);
    const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    for (let k = 0; k < 9; k += 3) {
      nextNormals[i + k] = Math.round(n.x * 127); nextNormals[i + k + 1] = Math.round(n.y * 127); nextNormals[i + k + 2] = Math.round(n.z * 127);
    }
  }
  // The shell is non-indexed; appended band faces stop the boom without asking it to rise.
  mesh.userData.stairwellBandFaceStart = position.count / 3;
  geometry.setAttribute("position", new THREE.BufferAttribute(nextPositions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(nextColors, 3, true));
  geometry.setAttribute("normal", new THREE.Int8BufferAttribute(nextNormals, 3, true));
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  return positions.length / 9;
}
