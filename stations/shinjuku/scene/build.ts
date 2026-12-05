/**
 * Three.js scene for Toei Oedo Shinjuku (E27), built from the renderer-neutral layout.
 * Frame: ENU (x east, y north, z up) → Three (X = x, Y = z, Z = -y).
 */
import * as THREE from "three";
import polygonClipping from "polygon-clipping";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { StationBundle } from "@gteki/schema";
import { ESCALATOR_MPS, markPostFxEmitter } from "@gteki/scene-api";
import { createRouter } from "@gteki/navigation";
import { centroid, cutWallsByVoids, pointInRings, soffitHeight, stairShaftGroups, STREET_PAD, RUN_WALL_OFFSET, WalkWorld, type Layout, type Plan, type Run, type Soffit, type WallSeg, type XY, type XYZ } from "./layout.ts";
import { ceilingTexture, escalatorStepTexture, signTexture, tactileTexture, tileTextures, wallTexture, SIGN_ROW_HEIGHT, type SignIcon } from "./textures.ts";
import { prepareLayout } from "./build-cache.ts";
import { gateMachines, accessSigns, ACCESS_WORDING } from "./fare-fence.ts";
import surfaceJson from "../data/surface.json";
import bakedSurface from "../data/surface-baked.json" with { type: "json" };
import { buildSurface, surfaceWalls, trimSurfaceCeilingFixtures, type SurfaceData } from "./surface.ts";
import { PlaceholderLedger } from "./kit/ledger.ts";
import type { KitSwap, KitSwapReport, LiftAnchor } from "./kit/types.ts";
import { withSurfaceMemo } from "./surface-layout.ts";
import { surfaceSeed } from "./surface-bake.ts";

import { OEDO_MAGENTA } from "./palette.ts";
import { buildIdentityBoards } from "./identity.ts";
import type { TimeBand } from "../../ikebukuro/scene/time-band.ts";
import { stableHypot } from "./stable-hypot.ts";
import { stairProfile } from "./stairProfile.ts";
import { undergroundLook, type UndergroundEmitter } from "./underground-look.ts";
import type { loadArrivalDoors, loadExitLook, loadShaftLook } from "./exit-look.ts";
export { OEDO_MAGENTA };

const v3 = (p: XYZ) => new THREE.Vector3(p.x, p.z, -p.y);
const markScene = (name: string) => { if (typeof performance !== "undefined") performance.mark(`gteki:scene:${name}`); };

export interface BuiltStation {
  root: THREE.Group;
  layout: Layout;
  world: WalkWorld;
  /** Extra collision walls created by props (gate machines, platform doors). */
  propWalls: WallSeg[];
  escalators: { run: Run; steps: THREE.InstancedMesh; speed: number }[];
  /** Wayfinding metadata groups, one per graph node. */
  signs: THREE.Object3D[];
  /** Original station identity metadata groups, separate from graph wayfinding. */
  identityBoards: THREE.Object3D[];
  levelGroups: Map<string, THREE.Group>;
  update(dt: number, t: number): void;
  /**
   * Low tier only: pack the shared `escalator-steps:all` batch for `camera`, at most once per renderer
   * frame. Renderers install it through `installLowTierSteps`, from their scene's onBeforeRender: Three.js
   * uploads instance matrices before a mesh's own callback runs, so packing there is a frame late.
   */
  beforeRender?(renderer: THREE.WebGLRenderer | null, camera: THREE.Camera): void;
  /**
   * Companion to `beforeRender`: the host calls it from its scene's onAfterRender, which Three.js runs at
   * the end of a render, to put back the level groups that frame hid. Low tier only; safe to call twice or
   * without a `beforeRender` before it.
   */
  afterRender?(): void;
  /** W2: ENU camera position controls render-only street visibility. */
  setViewer?(pos: XYZ): void;
  /** QA readout of the decorative train cycle per platform track. */
  trainStatus(): { tt: number; present: boolean; doorsOpen: boolean }[];
  /** Train cycle and world positions for the sound layer (#870); see stations/shinjuku/gteki/train-sound.ts. */
  trainAudio(): { tt: number; headway: number; stop: { x: number; y: number; z: number }; stopEnds: [{ x: number; y: number; z: number }, { x: number; y: number; z: number }]; pos: { x: number; y: number; z: number } | null }[];
  /** Present only when the optional Lane E kit swap ran (Issue #94). */
  kitSwap?: KitSwapReport;
  interior?: ReturnType<NonNullable<BuildOptions["exitLook"]>["underground"]>;
  approach?(position: THREE.Vector3): void;
  mountWayfindingSigns(): void;
  dispose(): void;
}

export interface BuildOptions {
  exitLook?: Awaited<ReturnType<typeof loadExitLook>>;
  previewLook?: {
    opening: NonNullable<Parameters<typeof buildSurface>[2]["exitLook"]>;
    doors: Awaited<ReturnType<typeof loadArrivalDoors>>;
    shaft: () => ReturnType<typeof loadShaftLook>;
  };
  quality: "low" | "high";
  previewNext?: boolean;
  pitchedCeilings?: boolean;
  /**
   * Optional Lane E kit swap (Issue #94). Absent = the station is built exactly as before. Present, it is
   * applied once after every placeholder exists and before the static finishes merge; it adds visual
   * meshes and hides the placeholder triangles it replaces, and changes no collider, wall, floor,
   * camera blocker or fence.
   */
  kit?: KitSwap;
  /** Reuse the built layout and fences across builds of equal bundle and plan (the shared explorer's
   * reopen). Output is byte-identical; see build-cache.ts. */
  reuseLayout?: boolean;
  layoutBakeText?: string | null;
  /** Default true, and buildScene keeps it true: the restricted-area input fingerprint (~90 ms cold) is the only
   * load-time guard against a stale generated fence table; root CI (`root-test`, #148) also fails on one.
   * false is for tests that exercise the unchecked path. */
  verifyRestrictedInput?: boolean;
  /** false derives the street layer's polygons instead of reading data/surface-baked.json. Default true; the
   * baked table is used only if it was made from exactly this surface, bundle and plan (surface-bake.ts). */
  useBakedSurface?: boolean;
  /** Decorative train rhythm (#870). Read once at build time; absent = "midday", so tests stay deterministic. */
  timeBand?: TimeBand;
  sceneQuery?: boolean;
}

/** Car pitch along the platform (m). */
export const CAR_PITCH = 16.6;
/** Car door pitch (m): three door pairs per car. */
export const DOOR_PITCH = CAR_PITCH / 3;
/** Clear width of one platform door opening (m). */
export const PLATFORM_DOOR_WIDTH = 2.4;
/** Cars per decorative train. */
export const TRAIN_CARS = 8;

function makeTrainAudio(tracks: { at: (s: number, off: number) => { x: number; y: number }; trackOff: number; stopS: number; z: number; phase: number; cars: THREE.Group[] }[], headway: number, clock: { value: number }): BuiltStation["trainAudio"] {
  return () => tracks.map((tr) => {
    const tt = (clock.value + tr.phase) % headway;
    const car = tr.cars[Math.floor(tr.cars.length / 2)]!;
    const p = tr.at(tr.stopS, tr.trackOff);
    const stop = new THREE.Vector3(p.x, tr.z - 0.255, -p.y);
    car.parent?.localToWorld(stop);
    const stopEnds = [-1, 1].map((direction) => {
      const end = tr.at(tr.stopS + direction * (tr.cars.length - 1) * CAR_PITCH / 2, tr.trackOff);
      const point = new THREE.Vector3(end.x, tr.z - 0.255, -end.y);
      return car.parent ? car.parent.localToWorld(point) : point;
    }) as [THREE.Vector3, THREE.Vector3];
    const pos = tt >= 14 && tt < 40 ? stop.clone() : tt < 54 ? car.getWorldPosition(new THREE.Vector3()).add(tr.cars[tr.cars.length / 2 - 1]!.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5) : null;
    return { tt, headway, stop, stopEnds, pos };
  });
}

/** Door centre positions (platform arc length) of a stationary train. */
export function carDoorCenters(stopS: number, cars: number): number[] {
  const centers: number[] = [];
  for (let i = 0; i < cars; i++) {
    const car = stopS + (i - (cars - 1) / 2) * CAR_PITCH;
    for (const k of [-1, 0, 1]) centers.push(car + k * DOOR_PITCH);
  }
  return centers;
}

/** Platform door opening centres for that train, keeping only openings wholly on the platform. */
export function psdOpeningCenters(stopS: number, platA: number, platB: number): number[] {
  const half = PLATFORM_DOOR_WIDTH / 2;
  return carDoorCenters(stopS, TRAIN_CARS).filter((c) => c - half >= platA && c + half <= platB);
}

/** Decorative train headway per time band (s). Historical reference from the 2025-03-17 weekday
 * timetable; decorative only, never shown to the player. */
const HEADWAY: Record<TimeBand, number> = { morning: 210, midday: 360, evening: 390 };

// ---------------------------------------------------------------- helpers
function shapeFromRings(rings: XY[][]): THREE.Shape {
  const shape = new THREE.Shape(rings[0]!.map((p) => new THREE.Vector2(p.x, p.y)));
  for (let i = 1; i < rings.length; i++) shape.holes.push(new THREE.Path(rings[i]!.map((p) => new THREE.Vector2(p.x, p.y))));
  return shape;
}

/** Horizontal polygon at height z, world-planar UVs scaled by `uvScale` metres per texture repeat. */
export function slabGeometry(rings: XY[][], z: number, uvScale: number, facingDown = false): THREE.BufferGeometry {
  const g = new THREE.ShapeGeometry(shapeFromRings(rings));
  const pos = g.attributes.position!;
  const uv = g.attributes.uv!;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    uv.setXY(i, x / uvScale, y / uvScale);
    pos.setXYZ(i, x, z, -y);
  }
  if (facingDown) {
    const idx = g.index!;
    for (let i = 0; i < idx.count; i += 3) {
      const a = idx.getX(i + 1);
      idx.setX(i + 1, idx.getX(i + 2));
      idx.setX(i + 2, a);
    }
  }
  g.computeVertexNormals();
  return g;
}

/** The renderer uses the same affine roof that the head-clearance checks inspect. */
export function soffitGeometry(s: Soffit): THREE.BufferGeometry {
  const g = slabGeometry(s.rings, s.z, 2.4, true);
  const pos = g.attributes.position!;
  for (let i = 0; i < pos.count; i++) pos.setY(i, soffitHeight(s, { x: pos.getX(i), y: -pos.getZ(i) }));
  g.computeVertexNormals();
  return g;
}

/** Vertical quad strip for a wall segment, UV u = metres/2.4, v = height/3.2. */
function wallQuad(a: XY, b: XY, z0: number, z1: number, uOff = 0): THREE.BufferGeometry {
  const L = stableHypot(b.x - a.x, b.y - a.y);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([a.x, z0, -a.y, b.x, z0, -b.y, b.x, z1, -b.y, a.x, z1, -a.y], 3));
  const vTop = (z1 - z0) / 3.2;
  g.setAttribute("uv", new THREE.Float32BufferAttribute([uOff / 2.4, 0, (uOff + L) / 2.4, 0, (uOff + L) / 2.4, vTop, uOff / 2.4, vTop], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.computeVertexNormals();
  return g;
}

function enclosureWallGeometry(w: WallSeg): THREE.BufferGeometry {
  const g = wallQuad(w.a, w.b, w.zMin, w.zMax, w.a.x + w.a.y);
  if (!w.profile) return g;
  const p = g.attributes.position!, uv = g.attributes.uv!;
  const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, length = stableHypot(dx, dy);
  const sign = (Math.abs(dx) > Math.abs(dy) ? dx : dy) >= 0 ? 1 : -1;
  const along = (q: XY) => (q.x * dx + q.y * dy) / length * sign / 2.4;
  const heights = [w.profile.bottomA, w.profile.bottomB, w.profile.topB, w.profile.topA];
  for (let i = 0; i < 4; i++) {
    p.setY(i, heights[i]!);
    uv.setX(i, along(i === 0 || i === 3 ? w.a : w.b));
    uv.setY(i, (heights[i]! - (w.surfaceBase ? i === 0 || i === 3 ? w.surfaceBase.a : w.surfaceBase.b : 0)) / 3.2);
  }
  g.computeVertexNormals();
  return g;
}

/** Draw one connected coplanar finish, including its passage holes. */
function shaftFasciaGeometry(fascia: Layout["shaftFascias"][number]): THREE.BufferGeometry {
  if (!fascia.polygon) return enclosureWallGeometry(fascia.wall);
  const { rings, axis, offset } = fascia.polygon;
  const g = new THREE.ShapeGeometry(shapeFromRings(rings)), position = g.attributes.position!, uv = g.attributes.uv!;
  for (let i = 0; i < position.count; i++) {
    const s = position.getX(i), z = position.getY(i);
    position.setXYZ(i, axis.x * s - axis.y * offset, z, -(axis.y * s + axis.x * offset));
    uv.setXY(i, s / 2.4, z / 3.2);
  }
  g.computeVertexNormals();
  return g;
}

function runPanel(w: WallSeg, r: Run): WallSeg {
  const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, l2 = dx * dx + dy * dy;
  const zAt = (p: XY) => r.a.z + (r.b.z - r.a.z) * ((p.x - r.a.x) * dx + (p.y - r.a.y) * dy) / l2;
  const a = zAt(w.a), b = zAt(w.b);
  return { ...w, surfaceBase: { a, b }, profile: { bottomA: a - 0.12, bottomB: b - 0.12, topA: a + 0.9, topB: b + 0.9 } };
}

/** #316: headroom over the steps; only surfaces above this band can close the void above a walker. */
export const HEAD_BAND = 2.4;
/** #49: the shell roof sits this far above the run's steps. */
export const SHELL_RISE = 3.4;
/** The street slab underside; the shell stays strictly below it (see streetLimit). */
export const STREET_UNDERSIDE = -0.18;

/** A level ceiling or a pitched soffit, as `soffitHeight` reads both. */
type Finish = Parameters<typeof soffitHeight>[0];

/** #49: generic finish for an unmodelled void, not a surveyed station reproduction.
 * These panels belong only to the visible root; never append them to the layout/wall lists.
 */
export function deriveEscalatorShell(layout: Layout, bundle: StationBundle) {
  const polygon = (rings: XY[][]): polygonClipping.Polygon => rings.map((ring) => ring.map((p) => [p.x, p.y]));
  const ringsOf = (poly: polygonClipping.Polygon): XY[][] => poly.map((ring) => ring.map(([x, y]) => ({ x: x!, y: y! })));
  const strip = (r: Run, margin: number, extend: number): XY[][] => {
    const length = stableHypot(r.b.x - r.a.x, r.b.y - r.a.y);
    const u = { x: (r.b.x - r.a.x) / length, y: (r.b.y - r.a.y) / length };
    const at = (p: XY, along: number, side: number) => ({ x: p.x + u.x * along - u.y * side, y: p.y + u.y * along + u.x * side });
    const half = r.width / 2 + margin;
    return [[at(r.a, -extend, -half), at(r.b, extend, -half), at(r.b, extend, half), at(r.a, -extend, half)]];
  };
  const pitched = (r: Run, margin: number, extend: number): Soffit => {
    const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, l2 = dx * dx + dy * dy;
    return { spaceId: `visual-escalator-shell:${r.edgeId}`, floorId: "", kind: "shaft", fare: null, category: "ceiling",
      rings: strip(r, margin, extend), z: r.a.z, origin: r.a,
      slope: { x: dx * (r.b.z - r.a.z) / l2, y: dy * (r.b.z - r.a.z) / l2 } };
  };
  // Reserve the complete existing walking footprints, including holes and sloping runs.
  // The head band leaves headroom for people and fixtures; the sides also clear the floor thickness.
  const surfaces = [...layout.levels.flatMap((lv) => lv.slabs), ...layout.pads, ...layout.linkStrips, ...layout.streetPads,
    ...layout.runs.map((r) => pitched(r, 0.04, 0.08))];
  const voids = surfaces.map((s) => {
    const points = s.rings.flat();
    return { rings: s.rings, bottom: (p: XY) => soffitHeight(s, p) - 0.008, top: (p: XY) => soffitHeight(s, p) + HEAD_BAND,
      minX: Math.min(...points.map((p) => p.x)), maxX: Math.max(...points.map((p) => p.x)),
      minY: Math.min(...points.map((p) => p.y)), maxY: Math.max(...points.map((p) => p.y)) };
  });
  // Lift shafts have no walking slab across the opening. Preserve their vertical passages too.
  const nodes = new Map(bundle.nodes.map((n) => [n.id, n]));
  for (const e of bundle.edges.filter((e) => e.mode === "elevator")) {
    const a = nodes.get(e.from)!.position, b = nodes.get(e.to)!.position;
    const minX = Math.min(a.x, b.x) - 0.9, maxX = Math.max(a.x, b.x) + 0.9;
    const minY = Math.min(a.y, b.y) - 0.9, maxY = Math.max(a.y, b.y) + 0.9;
    const za = layout.nodeZ.get(e.from)!, zb = layout.nodeZ.get(e.to)!;
    voids.push({ rings: [[{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }]],
      bottom: () => Math.min(za, zb) - 0.2, top: () => Math.max(za, zb) + HEAD_BAND, minX, maxX, minY, maxY });
  }
  // Preview roofs replace old soffits without removing the enclosure sides.
  const sideVoids = [...voids];
  for (const roof of layout.shaftCeilingPreview?.roofs ?? []) {
    const points = roof.rings.flat();
    voids.push({ rings: roof.rings,
      bottom: (p: XY) => soffitHeight(roof, p) - 3.3, top: (p: XY) => soffitHeight(roof, p) + 0.01,
      minX: Math.min(...points.map((p) => p.x)), maxX: Math.max(...points.map((p) => p.x)),
      minY: Math.min(...points.map((p) => p.y)), maxY: Math.max(...points.map((p) => p.y)) });
  }
  // Clip arbitrary (possibly holed) roof polygons to an affine height half-plane.
  const heightMask = (polys: polygonClipping.MultiPolygon, value: (p: XY) => number): polygonClipping.MultiPolygon => {
    if (!polys.length) return [];
    const points = polys.flat(2);
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const x0 = Math.min(...xs) - 1, x1 = Math.max(...xs) + 1, y0 = Math.min(...ys) - 1, y1 = Math.max(...ys) + 1;
    const rect = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    const mask: XY[] = [];
    for (let i = 0; i < rect.length; i++) {
      const a = rect[i]!, b = rect[(i + 1) % rect.length]!, va = value(a), vb = value(b);
      if (va >= 0) mask.push(a);
      if (va < 0 && vb > 0 || va > 0 && vb < 0) {
        const t = va / (va - vb);
        mask.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    return mask.length < 3 ? [] : polygonClipping.intersection(polys, polygon([mask]));
  };
  // Mirror finishUnderground's streetUnderside without changing its bake fingerprint.
  // Leave 1 mm below it so Float32 vertices remain strictly underground.
  const streetLimit = STREET_UNDERSIDE - 0.001;
  // Only drawn finishes can replace a shell panel. Legacy shaft caps remain
  // in the physical layout, but their footprints no longer close visible voids.
  const existingRoofs = [...layout.levels.flatMap((lv) => lv.ceilings),
    ...layout.soffits.filter((s) => !/^shaft-(roof|invert|collar):/.test(s.spaceId)), ...layout.shaftFinishes];
  const snap = (polys: polygonClipping.MultiPolygon): polygonClipping.MultiPolygon => polys.map((poly) => poly.map((ring) =>
    ring.map(([x, y]) => [Math.round(x! * 1e4) / 1e4, Math.round(y! * 1e4) / 1e4])));
  const walls: { wall: WallSeg; covered: { rings: XY[][]; roof: Finish }[] }[] = [], finishes: Soffit[] = [];
  const runs = layout.runs.filter((r) => r.mode === "escalator");
  const neighbours = runs.map(() => new Set<number>());
  for (let i = 0; i < runs.length; i++) for (let j = 0; j < i; j++) {
    const a = runs[i]!, b = runs[j]!, dx = a.b.x - a.a.x, dy = a.b.y - a.a.y, length = stableHypot(dx, dy);
    const ux = dx / length, uy = dy / length, ex = b.b.x - b.a.x, ey = b.b.y - b.a.y, otherLength = stableHypot(ex, ey);
    if (Math.abs((dx * ex + dy * ey) / (length * otherLength)) <= 0.98) continue;
    const along = (p: XY) => (p.x - a.a.x) * ux + (p.y - a.a.y) * uy;
    const lateral = (p: XY) => -(p.x - a.a.x) * uy + (p.y - a.a.y) * ux;
    const t0 = along(b.a), t1 = along(b.b), lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(length, Math.max(t0, t1));
    if (hi <= lo) continue;
    const sideAt = (t: number) => lateral(b.a) + (lateral(b.b) - lateral(b.a)) * (t - t0) / (t1 - t0);
    const s0 = sideAt(lo), s1 = sideAt(hi), separation = s0 * s1 <= 0 ? 0 : Math.min(Math.abs(s0), Math.abs(s1));
    if (separation >= (a.width + b.width) / 2 + 0.9) continue;
    const heightDiff = (t: number) => a.a.z + (a.b.z - a.a.z) * t / length - (b.a.z + (b.b.z - b.a.z) * (t - t0) / (t1 - t0));
    if ([lo, (lo + hi) / 2, hi].some((t) => Math.abs(heightDiff(t)) >= 0.5)) continue;
    neighbours[i]!.add(j); neighbours[j]!.add(i);
  }
  const groups = runs.map((_, i) => {
    const members = new Set([i]), queue = [i];
    for (const n of queue) for (const other of neighbours[n]!) if (!members.has(other)) { members.add(other); queue.push(other); }
    return members;
  });
  const drawn = runs.map((): Soffit[] => []);
  for (const [runIndex, r] of runs.entries()) {
    // Outside the truss (+0.15 m) and balustrade (+0.08 m). The 0.6 m end overlap
    // joins the inclined finish to landing ceilings without closing either run mouth.
    const roof = pitched(r, 0.45, 0.6);
    // A shared enclosure uses one plane throughout, so adjacent roof panels
    // meet even when the source flights have slightly different gradients.
    const anchor = pitched(runs[Math.min(...groups[runIndex]!)]!, 0.45, 0.6);
    roof.z = anchor.z + SHELL_RISE;
    roof.origin = anchor.origin;
    roof.slope = anchor.slope;
    // A lower finish trims the side above its underside. Keep the backing
    // shell roof when the planes differ: cutting it by footprint alone leaves
    // an open step between the two heights.
    // #316: only a surface above the walker's head band can close that void, so
    // undersides (run-underside:*, shaft-invert:*) and lower ceilings never count.
    const headTop = (p: XY) => soffitHeight(roof, p) - SHELL_RISE + HEAD_BAND;
    // A finish levelling off at the street slab underside already caps the exit,
    // so it wins even where it sits just above the shell top (the street clip
    // keeps the shell below it); otherwise its lower shell roof is the first
    // drawn roof and the exit camera meets it before the cap.
    const atStreetFinish = (s: Finish) => !s.slope && Math.abs(s.z - STREET_UNDERSIDE) < 1e-6;
    const covers = (existing: Finish): polygonClipping.MultiPolygon => {
      let footprint: polygonClipping.MultiPolygon = [polygon(existing.rings)];
      if (!atStreetFinish(existing)) footprint = heightMask(footprint, (p) => soffitHeight(roof, p) - soffitHeight(existing, p));
      footprint = heightMask(footprint, (p) => soffitHeight(existing, p) - headTop(p));
      return footprint;
    };
    let panels: polygonClipping.MultiPolygon = [polygon(roof.rings)];
    const covered: { rings: XY[][]; roof: Finish }[] = [];
    for (const existing of existingRoofs) {
      let cut = polygonClipping.intersection([polygon(roof.rings)], polygon(existing.rings));
      if (!atStreetFinish(existing)) cut = heightMask(cut, (p) => soffitHeight(roof, p) - soffitHeight(existing, p));
      cut = heightMask(cut, (p) => soffitHeight(existing, p) - headTop(p));
      if (!cut.length) continue;
      // Keep the existing footprint for side cutting: intersecting it with the
      // shell strip would put both side walls exactly on the cutter boundary.
      covered.push(...covers(existing).map((poly) => ({ rings: ringsOf(poly), roof: existing })));
      // A lower finish does not meet this pitched roof along the cut edge.
      // Keep the backing roof there; only a coincident plane replaces it safely.
      if (roof.rings.flat().every((p) => Math.abs(soffitHeight(roof, p) - soffitHeight(existing, p)) < 1e-4)) {
        panels = polygonClipping.difference(snap(panels), snap(cut));
      }
    }
    panels = heightMask(panels, (p) => streetLimit - soffitHeight(roof, p));
    const ring = roof.rings[0]!;
    for (const [side, [a, b]] of [[ring[0]!, ring[1]!], [ring[3]!, ring[2]!]].entries()) {
      const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y;
      const facing = [...neighbours[runIndex]!].some((i) => {
        const other = runs[i]!, offset = -dy * (other.a.x + other.b.x - r.a.x - r.b.x) + dx * (other.a.y + other.b.y - r.a.y - r.b.y);
        return side === 0 ? offset < 0 : offset > 0;
      });
      if (facing) continue;
      const topA = soffitHeight(roof, a!), topB = soffitHeight(roof, b!);
      walls.push({ wall: { a: a!, b: b!, side: 1, kind: "wall", zMin: Math.min(topA, topB) - 4.5, zMax: Math.max(topA, topB),
        profile: { bottomA: topA - 4.5, bottomB: topB - 4.5, topA, topB } }, covered });
    }
    const points = roof.rings.flat();
    const minX = Math.min(...points.map((p) => p.x)), maxX = Math.max(...points.map((p) => p.x));
    const minY = Math.min(...points.map((p) => p.y)), maxY = Math.max(...points.map((p) => p.y));
    // As with the side panels below, dissolve near-coincident cut edges at
    // 0.1 mm precision before combining the new finish masks with walking voids.
    panels = snap(panels);
    for (const v of voids) {
      if (v.maxX < minX || v.minX > maxX || v.maxY < minY || v.minY > maxY) continue;
      let cut = polygonClipping.intersection(panels, ...snap([polygon(v.rings)]));
      cut = heightMask(cut, (p) => soffitHeight(roof, p) - v.bottom(p));
      cut = heightMask(cut, (p) => v.top(p) - soffitHeight(roof, p));
      if (cut.length) panels = polygonClipping.difference(panels, snap(cut));
    }
    for (let i = 0; i < runIndex; i++) if (groups[runIndex]!.has(i)) {
      for (const prior of drawn[i]!) {
        if (panels.length) panels = polygonClipping.difference(snap(panels), snap([polygon(prior.rings)]));
      }
    }
    const lowZ = Math.min(r.a.z, r.b.z);
    const floorId = layout.levels.reduce<Layout["levels"][number] | undefined>((best, lv) => !best || Math.abs(lv.z - lowZ) < Math.abs(best.z - lowZ) ? lv : best, undefined)?.floorId ?? "";
    for (const panel of panels) {
      const finish = { ...roof, floorId, rings: ringsOf(panel) };
      finishes.push(finish);
      drawn[runIndex]!.push(finish);
    }
  }
  const sides: { origin: XY; direction: XY; rings: XY[][] }[] = [];
  for (const { wall, covered } of walls) {
    const dx = wall.b.x - wall.a.x, dy = wall.b.y - wall.a.y, length = stableHypot(dx, dy);
    const u = { x: dx / length, y: dy / length };
    const along = (p: XY) => (p.x - wall.a.x) * u.x + (p.y - wall.a.y) * u.y;
    const roofVoids = covered.map(({ rings, roof }) => ({ rings,
      bottom: (p: XY) => soffitHeight(roof, p), top: () => wall.zMax + 1 }));
    const pieces = cutWallsByVoids([wall], [...sideVoids, ...roofVoids]).map((w): polygonClipping.Polygon => {
      const p = w.profile!;
      return [[[along(w.a), p.bottomA], [along(w.b), p.bottomB], [along(w.b), p.topB], [along(w.a), p.topA]]];
    });
    if (!pieces.length) continue;
    // The cutter leaves ~1e-5 m numeric noise on these near-coincident edges, which makes
    // polygon-clipping emit self-overlapping rings that earcut later drops whole panels
    // from (#316). Snapping to 0.1 mm first is what repairs the fill; heightMask's
    // intersection already dissolves overlapping and edge-adjacent bands, so the extra
    // render-time union (#298) is redundant and must not be reintroduced as a fix.
    const panels = heightMask(pieces.map((poly) => poly.map((ring) =>
      ring.map(([x, y]) => [Math.round(x! * 1e4) / 1e4, Math.round(y! * 1e4) / 1e4]) as polygonClipping.Ring)), (p) => streetLimit - p.y);
    for (const poly of panels) {
      const rings = ringsOf(poly).map((closed) => {
        const ring = closed.slice(0, -1); // polygon-clipping repeats the first vertex
        return ring.filter((p, i) => {
          const a = ring[(i + ring.length - 1) % ring.length]!, b = ring[(i + 1) % ring.length]!;
          return Math.abs((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) > 1e-7;
        });
      });
      sides.push({ origin: wall.a, direction: u, rings });
    }
  }
  return { sides, finishes };
}

/** The drawn soffit panels also locate the fixtures. */
export function escalatorShellGeometry(layout: Layout, bundle: StationBundle, shell = deriveEscalatorShell(layout, bundle)): { sides: THREE.BufferGeometry | null; soffits: THREE.BufferGeometry | null; finishes: Soffit[] } {
  const sides = shell.sides.map(({ origin, direction, rings }) => {
    const geo = new THREE.ShapeGeometry(shapeFromRings(rings));
    const pos = geo.attributes.position!, uv = geo.attributes.uv!;
    for (let i = 0; i < pos.count; i++) {
      const s = pos.getX(i), z = pos.getY(i);
      pos.setXYZ(i, origin.x + direction.x * s, z, -(origin.y + direction.y * s));
      uv.setXY(i, s / 2.4, z / 3.2);
    }
    geo.computeVertexNormals();
    return geo;
  });
  return { sides: merged(sides), soffits: merged(shell.finishes.map(soffitGeometry)), finishes: shell.finishes };
}

/** Collision keeps short conservative height bands; rendering can join collinear panels. */
export function coalesceWallPanels(walls: WallSeg[]): WallSeg[] {
  const out: WallSeg[] = [];
  for (const w of walls) {
    const p = out.at(-1), a = p?.profile, b = w.profile;
    if (p && a && b && p.finish === w.finish && p.kind === w.kind && p.surfaceBase && w.surfaceBase &&
      stableHypot(p.b.x - w.a.x, p.b.y - w.a.y) < 1e-6) {
      const dx = p.b.x - p.a.x, dy = p.b.y - p.a.y, ex = w.b.x - w.a.x, ey = w.b.y - w.a.y;
      const l = stableHypot(dx, dy), m = stableHypot(ex, ey);
      const joins = (a0: number, a1: number, b0: number, b1: number) =>
        Math.abs(a1 - b0) < 1e-6 && Math.abs((a1 - a0) * m - (b1 - b0) * l) < 1e-5;
      if (l > 1e-6 && m > 1e-6 && dx * ex + dy * ey > 0 && Math.abs(dx * ey - dy * ex) < 1e-6 * l * m &&
        joins(a.bottomA, a.bottomB, b.bottomA, b.bottomB) && joins(a.topA, a.topB, b.topA, b.topB) &&
        joins(p.surfaceBase.a, p.surfaceBase.b, w.surfaceBase.a, w.surfaceBase.b)) {
        out[out.length - 1] = { ...p, b: w.b, zMin: Math.min(p.zMin, w.zMin), zMax: Math.max(p.zMax, w.zMax),
          profile: { ...a, bottomB: b.bottomB, topB: b.topB }, surfaceBase: { a: p.surfaceBase.a, b: w.surfaceBase.b } };
        continue;
      }
    }
    out.push(w);
  }
  return out;
}

/** Union coplanar cladding in render space; the same conservative collision bands remain.
 * Prefer source partitions, then pitched shaft finishes, then flat landing sleeves.
 */
export function cladWallGeometry(walls: WallSeg[]): THREE.BufferGeometry | null {
  type Plane = { u: XY; offset: number; polygons: polygonClipping.Polygon[] };
  const planes = new Map<string, Plane>(), geometries: THREE.BufferGeometry[] = [];
  const priority = (w: WallSeg) => !w.finish ? 0 : w.surfaceBase && Math.abs(w.surfaceBase.a - w.surfaceBase.b) > 1e-5 ? 1 : 2;
  for (const w of coalesceWallPanels(walls).sort((a, b) => priority(a) - priority(b))) {
    const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, length = stableHypot(dx, dy);
    if (length < 1e-6) continue;
    const sign = (Math.abs(dx) > Math.abs(dy) ? dx : dy) >= 0 ? 1 : -1;
    const u = { x: dx / length * sign, y: dy / length * sign };
    const offset = -w.a.x * u.y + w.a.y * u.x;
    const key = `${u.x.toFixed(5)},${u.y.toFixed(5)},${offset.toFixed(4)}`;
    const plane = planes.get(key) ?? { u, offset, polygons: [] };
    planes.set(key, plane);
    const s0 = w.a.x * plane.u.x + w.a.y * plane.u.y, s1 = w.b.x * plane.u.x + w.b.y * plane.u.y;
    const p = w.profile ?? { bottomA: w.zMin, bottomB: w.zMin, topA: w.zMax, topB: w.zMax };
    const polygon: polygonClipping.Polygon = [[[s0, p.bottomA], [s1, p.bottomB], [s1, p.topB], [s0, p.topA], [s0, p.bottomA]]];
    const visible = plane.polygons.length ? polygonClipping.difference(polygon, ...plane.polygons) : [polygon];
    plane.polygons.push(polygon);
    for (const rings of visible) {
      const geo = new THREE.ShapeGeometry(shapeFromRings(rings.map((r) => r.map(([x, y]) => ({ x: x!, y: y! })))));
      const position = geo.attributes.position!, uv = geo.attributes.uv!;
      for (let i = 0; i < position.count; i++) {
        const s = position.getX(i), z = position.getY(i), t = (s - s0) / (s1 - s0);
        // Finish datums follow the walking surface, independently of structural bottoms and cuts.
        const datum = w.surfaceBase ? w.surfaceBase.a + (w.surfaceBase.b - w.surfaceBase.a) * t : w.zMin;
        position.setXYZ(i, plane.u.x * s - plane.u.y * plane.offset, z, -(plane.u.y * s + plane.u.x * plane.offset));
        uv.setXY(i, s / 2.4, (z - datum) / 3.2);
      }
      geo.computeVertexNormals();
      geometries.push(geo);
    }
  }
  return merged(geometries);
}

function merged(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (!geos.length) return null;
  // Vertex colours (contactShade) survive only when every part has them; mergeGeometries needs one attribute set.
  const keep = geos.every((g) => g.attributes.color) ? ["position", "normal", "uv", "color"] : ["position", "normal", "uv"];
  for (const g of geos) {
    if (!g.index) g.setIndex([...Array(g.attributes.position!.count).keys()]);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position!.count * 2), 2));
    for (const name of Object.keys(g.attributes)) if (!keep.includes(name)) g.deleteAttribute(name);
  }
  const m = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  return m;
}

/** Replaced/merged meshes no longer own GPU resources, but a disposal registry
 * would still keep their CPU arrays alive. Retain only geometries in the final
 * tree; their arrays remain available for rendering, raycasts and context restore.
 */
export function disposeRetiredGeometries(root: THREE.Object3D, resources: { dispose(): void }[]) {
  const live = new Set<THREE.BufferGeometry>();
  root.traverse((o) => { if (o instanceof THREE.Mesh) live.add(o.geometry); });
  for (let i = resources.length - 1; i >= 0; i--) {
    const resource = resources[i]!;
    if (resource instanceof THREE.BufferGeometry && !live.has(resource)) {
      resource.dispose();
      resources.splice(i, 1);
    }
  }
}

/** Explicit back faces keep the colour and GTAO normal/depth passes in agreement.
 * GTAO overrides materials with a front-sided normal material, so material-only
 * DoubleSide walls leave the inside of a shaft absent from its depth buffer.
 */
function addWallBackFaces(root: THREE.Group, material: THREE.Material, track: <T extends { dispose(): void }>(x: T) => T) {
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o.material !== material) return;
    const front = o.geometry;
    const back = front.clone();
    const index = back.index!, normal = back.attributes.normal!;
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i);
      index.setX(i, index.getX(i + 2));
      index.setX(i + 2, a);
    }
    for (let i = 0; i < normal.count; i++) normal.setXYZ(i, -normal.getX(i), -normal.getY(i), -normal.getZ(i));
    o.geometry = track(merged([front, back])!);
    o.userData.twoSidedWall = true;
  });
}

/** Thin, long level meshes have very loose default bounding spheres. A second box
 * check avoids submitting whole underground levels when the camera faces away from them.
 */
function installTightCulling(root: THREE.Group, quality: BuildOptions["quality"]) {
  const frustum = new THREE.Frustum(), projection = new THREE.Matrix4(), worldBox = new THREE.Box3();
  const uses = new Map<THREE.BufferGeometry, number>();
  root.traverse((o) => { if (o instanceof THREE.Mesh) uses.set(o.geometry, (uses.get(o.geometry) ?? 0) + 1); });
  const candidates: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh) && !o.userData.kitLod && uses.get(o.geometry) === 1 && !o.children.length) candidates.push(o);
  });
  for (const o of candidates) {
    const geometry = o.geometry;
    geometry.computeBoundingBox();
    const bounds = geometry.boundingBox!.clone().expandByScalar(0.02);
    // A zero instance count skips the draw entirely; a zero geometry draw range still
    // submits an empty WebGL draw in Three.js. One identity instance preserves the mesh.
    const batch = new THREE.InstancedMesh(geometry, o.material, 1);
    batch.setMatrixAt(0, new THREE.Matrix4());
    batch.name = o.name;
    batch.userData = { ...o.userData, tightCulling: true };
    batch.position.copy(o.position);
    batch.quaternion.copy(o.quaternion);
    batch.scale.copy(o.scale);
    batch.visible = o.visible;
    batch.castShadow = o.castShadow;
    batch.receiveShadow = o.receiveShadow;
    batch.renderOrder = o.renderOrder;
    batch.computeBoundingSphere();
    batch.onBeforeRender = (_renderer, _scene, camera) => {
      // The cutter replaces this sole instance with a child mesh and zeros its matrix.
      // A zero-scale instance still submits a draw; keep the empty phone batch at zero.
      if (quality === "low" && batch.children.some(child => child.userData.portalInstanceCopy)) {
        batch.count = 0;
        return;
      }
      frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      worldBox.copy(bounds).applyMatrix4(batch.matrixWorld);
      batch.count = frustum.intersectsBox(worldBox) ? 1 : 0;
    };
    o.parent!.add(batch);
    o.removeFromParent();
  }
}

/** Preserve bump detail, but avoid normalizing a zero derivative/perturbed normal.
 * Edge-on MSAA fragments can have a collapsed derivative frame. A NaN there
 * contaminates the bloom pyramid and turns the complete high-quality frame black.
 */
export function guardBumpNormals(material: THREE.MeshStandardMaterial) {
  const chunk = THREE.ShaderChunk.bumpmap_pars_fragment
    .replace("vec3 vSigmaX = normalize( dFdx( surf_pos.xyz ) );", `vec3 sigmaX = dFdx( surf_pos.xyz );
      vec3 sigmaY = dFdy( surf_pos.xyz );
      if ( !( dot( sigmaX, sigmaX ) > 1e-20 ) || !( dot( sigmaY, sigmaY ) > 1e-20 ) ) return surf_norm;
      vec3 vSigmaX = normalize( sigmaX );`)
    .replace("vec3 vSigmaY = normalize( dFdy( surf_pos.xyz ) );", "vec3 vSigmaY = normalize( sigmaY );")
    .replace("return normalize( abs( fDet ) * surf_norm - vGrad );", `vec3 perturbed = abs( fDet ) * surf_norm - vGrad;
      return dot( perturbed, perturbed ) > 1e-20 ? normalize( perturbed ) : surf_norm;`);
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <bumpmap_pars_fragment>", chunk);
  };
  material.customProgramCacheKey = () => "shinjuku-finite-bump-v1";
}

function boxAlong(a: THREE.Vector3, b: THREE.Vector3, w: number, h: number): THREE.BufferGeometry {
  const d = new THREE.Vector3().subVectors(b, a);
  const L = d.length();
  const g = new THREE.BoxGeometry(w, h, L);
  const m = new THREE.Matrix4().lookAt(a, b, new THREE.Vector3(0, 1, 0));
  if (Math.abs(d.clone().normalize().y) > 0.999) m.lookAt(a, b, new THREE.Vector3(1, 0, 0));
  g.applyMatrix4(m);
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return g;
}

/**
 * Contact darkening baked as vertex colour (vertical gap #3), so phones get it without an AO pass or extra draw.
 * `open` maps a vertex to 0 where the surface meets another and 1 in the open; colour runs from `dark` to 1.
 */
function contactShade(geo: THREE.BufferGeometry, open: (p: THREE.Vector3) => number, dark: number): THREE.BufferGeometry {
  const pos = geo.attributes.position!, colors = new Float32Array(pos.count * 3), p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) colors.fill(dark + (1 - dark) * THREE.MathUtils.clamp(open(p.fromBufferAttribute(pos, i)), 0, 1), i * 3, i * 3 + 3);
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geo;
}

/**
 * One escalator step in its instance frame (+X uphill, tread top at y = 0): a level tread `depth` deep and the riser
 * under its downhill edge, `rise` tall. UVs map the tread into the top half of `escalatorStepTexture` and the riser into
 * the bottom half, so treads and risers share one geometry and material.
 */
function escalatorStepGeometry(depth: number, rise: number, width: number): THREE.BufferGeometry {
  const half = (g: THREE.BufferGeometry, v0: number) => {
    const uv = g.getAttribute("uv") as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setY(i, v0 + uv.getY(i) * 0.5);
    return g;
  };
  const tread = contactShade(half(new THREE.BoxGeometry(depth * 0.97, 0.04, width).translate(0, -0.02, 0), 0.5), () => 1, 1);
  // The riser darkens towards the tread below it.
  const riser = contactShade(half(new THREE.BoxGeometry(0.015, rise, width).translate(-depth * 0.485 + 0.0075, -rise / 2, 0), 0), (p) => 1 + p.y / rise, 0.45);
  const geo = mergeGeometries([tread, riser])!;
  tread.dispose();
  riser.dispose();
  return geo;
}

function cylAlong(a: THREE.Vector3, b: THREE.Vector3, r: number, seg = 8): THREE.BufferGeometry {
  const d = new THREE.Vector3().subVectors(b, a);
  const g = new THREE.CylinderGeometry(r, r, d.length(), seg, 1);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()));
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return g;
}

// ---------------------------------------------------------------- main
export function buildStation(bundle: StationBundle, plan: Plan, opts: BuildOptions): BuiltStation {
  // `let`, not `const`: both are cleared before returning (see the end of this function).
  let { layout, protection, roomFill, cached, escalatorShell } = prepareLayout(bundle, plan, { reuse: opts.reuseLayout, layoutBakeText: opts.layoutBakeText, verifyGeneratedInput: opts.verifyRestrictedInput, pitchedCeilings: opts.pitchedCeilings });
  // Build callbacks share this scope; release the large fetch text before retaining any of them.
  opts = { ...opts, layoutBakeText: undefined };
  markScene("build-layout");
  markScene(cached ? "layout-reused" : "layout-rebuilt");
  const preview = layout.shaftCeilingPreview;
  const visibleSoffits = [...layout.soffits.filter((s) => !/^shaft-(roof|invert|collar):/.test(s.spaceId)), ...layout.shaftFinishes];
  const root = new THREE.Group();
  root.name = "shinjuku-e27";
  root.userData.modelledStairEdges = layout.runs.filter((r) => r.mode === "stairs").map((r) => r.edgeId);
  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(x: T) => (disposables.push(x), x);
  const platformDoors = opts.exitLook?.platform ?? (opts.previewLook && track(opts.previewLook.doors));
  // Bookkeeping for the optional kit swap: records which placeholder triangles belong to which anchor.
  // Recording only reads geometry, so a build without a kit swap is byte-identical.
  const ledger = opts.kit ? new PlaceholderLedger(track) : null;
  const aniso = opts.quality === "high" ? 8 : 4;
  /** Decorative train headway for this build's band (#870); see HEADWAY. */
  const headway = HEADWAY[opts.timeBand ?? "midday"];
  const postFxPreview = Boolean(opts.previewNext && opts.quality === "high");

  // ---- materials
  const concourseTiles = tileTextures({ base: "#817c71", grout: "#56534d", n: 4, seed: 11, speckle: 0.13, polished: postFxPreview });
  const paidTiles = tileTextures({ base: "#76776f", grout: "#4c4f49", n: 4, seed: 23, speckle: 0.12, polished: postFxPreview });
  const platformTiles = tileTextures({ base: "#777b7a", grout: "#484d4c", n: 4, seed: 37, speckle: 0.13, polished: postFxPreview });
  const v2 = Boolean(opts.exitLook);
  const wallMaps = wallTexture(OEDO_MAGENTA, v2), ceilingMaps = ceilingTexture();
  markScene("build-textures-generated");
  if (opts.quality === "low") {
    for (const maps of [concourseTiles, paidTiles, platformTiles, wallMaps, ceilingMaps]) for (const texture of Object.values(maps)) {
      const source = texture.image as HTMLCanvasElement;
      const canvas = document.createElement("canvas");
      canvas.width = source.width / 2;
      canvas.height = source.height / 2;
      canvas.getContext("2d", { willReadFrequently: true })!.drawImage(source, 0, 0, canvas.width, canvas.height);
      texture.image = canvas;
    }
  }
  markScene("build-textures");
  for (const texture of Object.values(wallMaps)) texture.wrapT = THREE.ClampToEdgeWrapping;
  for (const t of [concourseTiles, paidTiles, platformTiles, wallMaps, ceilingMaps]) for (const tex of Object.values(t)) (tex.anisotropy = aniso), track(tex);
  const mat = {
    floor: track(new THREE.MeshStandardMaterial({ ...concourseTiles, bumpScale: 0.012, roughness: postFxPreview ? 1 : 0.72, metalness: 0.0, envMapIntensity: 0.9 })),
    floorPaid: track(new THREE.MeshStandardMaterial({ ...paidTiles, bumpScale: 0.012, roughness: postFxPreview ? 1 : 0.68, metalness: 0.0, envMapIntensity: 0.9 })),
    floorPlatform: track(new THREE.MeshStandardMaterial({ ...platformTiles, bumpScale: 0.016, roughness: postFxPreview ? 1 : 0.82, metalness: 0.0 })),
    wall: track(new THREE.MeshStandardMaterial({ ...wallMaps, color: v2 ? "#fffdfb" : "#d3cec4", bumpScale: 0.003, roughness: 0.76, metalness: 0.03 })),
    wallRoom: track(new THREE.MeshStandardMaterial({ color: "#d8d5ce", roughness: 0.7, side: THREE.DoubleSide })),
    ceiling: track(new THREE.MeshStandardMaterial({ ...ceilingMaps, color: v2 ? "#eeefec" : "#c0c2bd", bumpScale: 0.008, roughness: 0.96, side: THREE.DoubleSide })),
    light: track(new THREE.MeshStandardMaterial({ color: v2 ? "#a99e8d" : "#ffffff", emissive: "#fff6e8", emissiveIntensity: v2 ? .45 : 3.2, roughness: v2 ? .85 : .4 })),
    lightHousing: track(new THREE.MeshStandardMaterial({ color: "#9a9ea2", roughness: 0.35, metalness: 0.6 })),
    tactile: track(new THREE.MeshStandardMaterial({ map: track(tactileTexture()), roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 })),
    steel: track(new THREE.MeshStandardMaterial({ color: "#aab2b5", roughness: 0.58, metalness: 0.6, envMapIntensity: 0.22, side: THREE.DoubleSide })),
    darkSteel: track(new THREE.MeshStandardMaterial({ color: "#3b3f44", roughness: 0.45, metalness: 0.6 })),
    rubber: track(new THREE.MeshStandardMaterial({ color: "#121314", roughness: 0.55 })),
    // Tinted reflective glass without a transmission scene pass (also coherent on low quality).
    glass: track(new THREE.MeshStandardMaterial({ color: "#b4ccd1", roughness: 0.32, metalness: 0.08, envMapIntensity: 0.18, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true })),
    // Vertical transport follows style.md §2: terrazzo treads, enamel risers, rubber nosing, cleated escalator
    // treads with yellow demarcation, light painted truss.
    stair: track(new THREE.MeshStandardMaterial({ color: "#c7c2b8", roughness: 0.42 })),
    riser: track(new THREE.MeshStandardMaterial({ color: "#dbdbd6", roughness: 0.3, vertexColors: true })),
    nosing: track(new THREE.MeshStandardMaterial({ color: "#2a2b2c", roughness: 0.6 })),
    escStep: track(new THREE.MeshStandardMaterial({ map: track(escalatorStepTexture()), roughness: 0.51, metalness: 0.3, vertexColors: true })),
    escTruss: track(new THREE.MeshStandardMaterial({ color: "#ccccc7", roughness: 0.34, vertexColors: true })),
    gateBody: track(new THREE.MeshStandardMaterial({ color: "#e9ebec", roughness: 0.35, metalness: 0.15 })),
    gateTop: track(new THREE.MeshStandardMaterial({ color: "#303634", roughness: 0.58, metalness: 0.15, envMapIntensity: 0.3 })),
    gateIc: track(new THREE.MeshStandardMaterial({ color: "#1a507e", emissive: "#3983b0", emissiveIntensity: 0.18, roughness: 0.45 })),
    gateOk: track(new THREE.MeshStandardMaterial({ color: "#247c53", emissive: "#4bcb86", emissiveIntensity: 0.16, roughness: 0.45 })),
    flap: track(new THREE.MeshStandardMaterial({ color: "#e64060", roughness: 0.4, transparent: true, opacity: 0.85 })),
    psd: track(new THREE.MeshStandardMaterial({ color: "#d4d8dc", roughness: 0.3, metalness: 0.5 })),
    trackBed: track(new THREE.MeshStandardMaterial({ color: "#2a2826", roughness: 0.95 })),
    rail: track(new THREE.MeshStandardMaterial({ color: "#8d8f92", roughness: 0.3, metalness: 0.9 })),
    accent: track(new THREE.MeshStandardMaterial({ color: OEDO_MAGENTA, roughness: 0.4, emissive: OEDO_MAGENTA, emissiveIntensity: 0.15 })),
    portal: track(new THREE.MeshBasicMaterial({ color: "#7fd3ff", transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, forceSinglePass: opts.quality === "low" })),
    sidewalk: track(new THREE.MeshStandardMaterial({ color: "#a39e96", roughness: 0.9 })),
    tunnel: track(new THREE.MeshStandardMaterial({ color: "#3a3b3d", roughness: 0.95, side: THREE.DoubleSide })),
    psdLeaf: track(new THREE.MeshStandardMaterial({ color: "#c9d6dd", roughness: 0.15, metalness: 0.4, transparent: true, opacity: 0.85 })),
    trainBody: track(new THREE.MeshStandardMaterial({ color: "#d9dcde", roughness: 0.3, metalness: 0.75 })),
    trainWindow: track(new THREE.MeshStandardMaterial({ color: "#1c232a", roughness: 0.08, metalness: 0.2, emissive: "#fff2d6", emissiveIntensity: 0.35 })),
    trainLitWindow: track(new THREE.MeshBasicMaterial({ vertexColors: true })),
    trainDoor: track(new THREE.MeshStandardMaterial({ color: "#b8bdc1", roughness: 0.25, metalness: 0.8 })),
  };
  for (const [key, m] of Object.entries(mat)) m.name = `mat.${key}`;
  for (const m of [mat.floor, mat.floorPaid, mat.floorPlatform, mat.wall, mat.ceiling]) guardBumpNormals(m);
  for (const m of [mat.floor, mat.floorPaid, mat.floorPlatform]) {
    m.map!.repeat.set(1, 1);
  }

  const levelGroups = new Map<string, THREE.Group>();
  const propWalls: WallSeg[] = [];
  const trainBatches: { cars: THREE.Group[]; meshes: THREE.InstancedMesh[] }[] = [];
  const platformTracks: {
    at: (s: number, off: number) => XY;
    tangentAt: (s: number) => XY;
    z: number;
    trackOff: number;
    stopS: number;
    dirSign: number;
    cars: THREE.Group[];
    leafMeshes: THREE.InstancedMesh[];
    leaves: { s: number; dir: number }[];
    phase: number;
    far: number;
  }[] = [];

  if (opts.previewNext) root.userData.platformEdges = layout.levels.flatMap((lv) => lv.walls.filter((w) => w.kind === "trackside").map((w) => ({ a: [w.a.x, lv.z, -w.a.y], b: [w.b.x, lv.z, -w.b.y] })));
  const platformTactile: { geometry: THREE.BufferGeometry; source?: { dataId: string; floorId: string } }[] = [];
  const fasciaGeos: THREE.BufferGeometry[] = [];
  // ---- per level: slabs, ceilings, walls, railings, lights
  for (const lv of layout.levels) {
    const g = new THREE.Group();
    g.name = `level-${lv.label}`;
    levelGroups.set(lv.floorId, g);
    root.add(g);
    const isPlatform = lv.label === "B6";

    const floorFree: THREE.BufferGeometry[] = [];
    const floorPaid: THREE.BufferGeometry[] = [];
    for (const s of lv.slabs) (s.fare === "paid" ? floorPaid : floorFree).push(slabGeometry(s.rings, s.z, 2.4));
    for (const [geos, m] of [
      [floorFree, isPlatform ? mat.floorPlatform : mat.floor],
      [floorPaid, isPlatform ? mat.floorPlatform : mat.floorPaid],
    ] as const) {
      const geo = merged(geos);
      if (!geo) continue;
      const mesh = new THREE.Mesh(track(geo), m);
      mesh.receiveShadow = true;
      mesh.name = "walkable";
      g.add(mesh);
    }
    // Rooms cut out of the floor outline (#221): render-only floor, not walkable (no walk proxy).
    const roomFloor = merged(roomFill.filter((s) => Math.abs(s.z - lv.z) < 0.01).map((s) => slabGeometry(s.rings, s.z, 2.4)));
    if (roomFloor) {
      const mesh = new THREE.Mesh(track(roomFloor), isPlatform ? mat.floorPlatform : mat.floor);
      mesh.name = "room floor (render only)";
      g.add(mesh);
    }
    const ceil = merged([...lv.ceilings.map((s) => slabGeometry(s.rings, s.z, 2.4, true)), ...visibleSoffits.filter((s) => s.floorId === lv.floorId && !(s.spaceId.startsWith("elevator-cap:") && s.z > -0.5)).map(soffitGeometry), ...layout.shaftFascias.filter((f) => f.floorId === lv.floorId).map(shaftFasciaGeometry)]);
    if (ceil) {
      if (!preview) g.add(new THREE.Mesh(track(ceil), mat.ceiling));
      else {
        ceil.dispose();
        const rendered = merged([
          ...preview.ceilings[layout.levels.indexOf(lv)]!.map((s) => slabGeometry(s.rings, s.z, 2.4, true)),
          ...preview.soffits.filter((s) => s.floorId === lv.floorId && !(s.spaceId.startsWith("elevator-cap:") && s.z > -0.5)).map(soffitGeometry),
          ...preview.fascias.filter((f) => f.floorId === lv.floorId).map(shaftFasciaGeometry),
        ]);
        if (rendered) { const m = new THREE.Mesh(track(rendered), mat.ceiling); m.name = "preview-shaft-finishes"; g.add(m); }
      }
    }
    const hood = merged(layout.soffits.filter((s) => s.floorId === lv.floorId && s.spaceId.startsWith("elevator-cap:") && s.z > -0.5).map(soffitGeometry));
    if (hood) {
      const mesh = new THREE.InstancedMesh(track(hood), mat.ceiling, 1);
      mesh.name = "elevator-interior-hood";
      mesh.setMatrixAt(0, new THREE.Matrix4());
      mesh.computeBoundingSphere();
      const cameraPosition = new THREE.Vector3();
      mesh.onBeforeRender = (_renderer, _scene, camera) => {
        root.worldToLocal(camera.getWorldPosition(cameraPosition));
        mesh.count = cameraPosition.y < -0.5 ? 1 : 0;
      };
      g.add(mesh);
    }

    // walls (u continuous along each segment)
    for (const w of lv.walls.filter((w) => w.finish === "fascia")) fasciaGeos.push(enclosureWallGeometry(w));
    // public-facing "room" walls use the station cladding as well; plain material only for very short jogs
    const wg = cladWallGeometry([...lv.walls.filter((w) => w.kind !== "trackside" && w.finish !== "fascia"), ...layout.cornerFills.filter((w) => w.level === lv.label)]);
    if (wg) {
      const m = new THREE.Mesh(track(wg), mat.wall);
      m.receiveShadow = true;
      g.add(m);
    }

    // railings (glass + steel top rail)
    const glassGeos: THREE.BufferGeometry[] = [];
    const railGeos: THREE.BufferGeometry[] = [];
    for (const r of lv.railings) {
      glassGeos.push(wallQuad(r.a, r.b, r.z + 0.08, r.z + 1.05));
      railGeos.push(boxAlong(v3({ ...r.a, z: r.z + 1.08 }), v3({ ...r.b, z: r.z + 1.08 }), 0.06, 0.05));
    }
    const gg = merged(glassGeos);
    if (gg) g.add(new THREE.Mesh(track(gg), mat.glass));
    const rg = merged(railGeos);
    if (rg) g.add(new THREE.Mesh(track(rg), mat.steel));

    // platform: platform doors along trackside walls + track bed beyond
    if (isPlatform) {
      if (platformDoors && platformDoors.departures) g.add(platformDoors.departures);
      const plinth = platformDoors && platformDoors.plinth;
      if (plinth) {
        const bases = coalesceWallPanels(lv.walls).filter((w) => {
          const { x, y } = w.a;
          // The B7 shaft-side column uses the continuous enamel base at deck height.
          const column = x > -24.2 && x < -22.35 && y > 115.45 && y < 118.1;
          return !column && (w.kind === "room" || (w.kind === "wall" && !w.finish)) &&
            Math.abs(w.zMin - lv.z) < .17 && w.zMax >= lv.z + .2;
        });
        placePlatformPanels(plinth, bases.map(({ a, b }) => [a, b]), lv.z, g);
      }
      buildPlatformEdge(lv.walls.filter((w) => w.kind === "trackside"), lv.z, g, lv.floorId);
    }
  }
  // Fascia joins the existing stair-concrete batch below; shaft cladding is merged with the
  // source walls per level. No extra wall material draw is needed for the new enclosure.

  // ---- underground fixtures, kept in a separate helper for the surface lane's hook
  // The escalator shell soffits are roofs too: without them the inclines get no fixtures (vertical gap #5).
  const shell = escalatorShellGeometry(layout, bundle, escalatorShell);
  const emitters = opts.exitLook || opts.previewNext ? [] as UndergroundEmitter[] : undefined;
  const fixtures = buildUndergroundLighting(bundle, layout, levelGroups, root, track, shell.finishes, emitters, postFxPreview);
  if (preview) for (const roof of preview.roofs) {
    const m = new THREE.Mesh(track(soffitGeometry(roof)), mat.ceiling);
    m.name = roof.spaceId;
    (levelGroups.get(roof.floorId) ?? root).add(m);
  }
  const liftAnchors = buildElevatorPortals(bundle, layout, root, mat, track, ledger);

  // ---- existing surface ceiling lights (street scene is owned by W2)
  {
    const lightGeos: THREE.BufferGeometry[] = [];
    const housingGeos: THREE.BufferGeometry[] = [];
    const nodeById = new Map(bundle.nodes.map((n) => [n.id, n]));
    for (const e of bundle.edges) {
      if (e.mode !== "walk" && e.mode !== "gate" && e.mode !== "ramp") continue;
      const A = nodeById.get(e.from)!;
      const B = nodeById.get(e.to)!;
      if ((layout.nodeZ.get(A.id) ?? 0) < -0.5) continue;
      if (A.floorId !== B.floorId || A.inOut === "outside") continue;
      const lv = layout.levels.find((l) => l.floorId === A.floorId) ?? layout.levels.find((l) => Math.abs(l.z - (layout.nodeZ.get(A.id) ?? 0)) < 0.5);
      if (!lv) continue;
      const L = stableHypot(B.position.x - A.position.x, B.position.y - A.position.y);
      if (L < 2.5) continue;
      const z = lv.ceilingZ - 0.03;
      const shrink = 0.6 / L;
      const a = { x: A.position.x + (B.position.x - A.position.x) * shrink, y: A.position.y + (B.position.y - A.position.y) * shrink, z };
      const b = { x: B.position.x - (B.position.x - A.position.x) * shrink, y: B.position.y - (B.position.y - A.position.y) * shrink, z };
      lightGeos.push(boxAlong(v3(a), v3(b), 0.14, 0.03));
      housingGeos.push(boxAlong(v3({ ...a, z: z + 0.015 }), v3({ ...b, z: z + 0.015 }), 0.22, 0.03));
    }
    const lg = merged(lightGeos);
    if (lg) root.add(new THREE.Mesh(track(lg), mat.light));
    const hg = merged(housingGeos);
    if (hg) root.add(new THREE.Mesh(track(hg), mat.lightHousing));
  }

  // ---- landing pads
  {
    const platform = v2 ? layout.levels.find(({ label }) => label === "B6") : undefined;
    const other: THREE.BufferGeometry[] = [], deck: THREE.BufferGeometry[] = [];
    // The pads sit just above the slab. Match its tile finish as well as its world-planar UVs.
    for (const [pieces, offset] of [[layout.pads, .002], [layout.linkStrips.filter((s) => s.z < -.5), -.006]] as const) {
      for (const { rings, z } of pieces) {
        (platform && Math.abs(z - platform.z) < .01 ? deck : other).push(slabGeometry(rings, z + offset, 2.4));
      }
    }
    for (const [pieces, material] of [[other, mat.floor], [deck, mat.floorPlatform]] as const) {
      const geo = merged(pieces);
      if (!geo) continue;
      const m = new THREE.Mesh(track(geo), material);
      m.name = "walkable";
      root.add(m);
    }
  }

  // ---- tactile paving
  {
    const strips = platformTactile.splice(0);
    // Match layout.tactile's edge order without adding query metadata to the baked layout.
    const edges = opts.sceneQuery ? bundle.edges.filter(e => e.attributes?.brail_tile === 2 && (e.geometry?.length ?? 0) >= 2
      && e.mode !== "stairs" && e.mode !== "escalator" && e.mode !== "elevator") : undefined;
    const floors = new Map(opts.sceneQuery ? bundle.nodes.map(n => [n.id, n.floorId]) : []);
    for (const [lineIndex, t] of layout.tactile.entries()) {
      const source = edges && { dataId: edges[lineIndex]!.id, floorId: floors.get(edges[lineIndex]!.from)! };
      for (let i = 1; i < t.pts.length; i++) {
        const a = t.pts[i - 1]!;
        const b = t.pts[i]!;
        const L = stableHypot(b.x - a.x, b.y - a.y);
        if (L < 0.05) continue;
        const dx = (b.x - a.x) / L;
        const dy = (b.y - a.y) / L;
        const nx = -dy * 0.15;
        const ny = dx * 0.15;
        const z = a.z + 0.006;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute([a.x + nx, z, -(a.y + ny), b.x + nx, z, -(b.y + ny), b.x - nx, z, -(b.y - ny), a.x - nx, z, -(a.y - ny)], 3));
        geo.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, L / 0.3, 0, L / 0.3, 1, 0, 1], 2));
        geo.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
        geo.setIndex([0, 2, 1, 0, 3, 2]);
        strips.push({ geometry: geo, source });
      }
    }
    const geo = merged(strips.map(strip => strip.geometry));
    if (geo) {
      (mat.tactile.map as THREE.Texture).rotation = Math.PI / 2;
      const mesh = new THREE.Mesh(track(geo), mat.tactile);
      if (opts.sceneQuery) {
        const owners = strips.map(strip => strip.source);
        const position = geo.attributes.position!, index = geo.index!;
        // Portal and stairwell cuts can renumber triangles. Look up the contact
        // point against the original quads to keep the source tied to the hit.
        mesh.userData.sourceAt = (point: THREE.Vector3) => {
          const triangle = new THREE.Triangle(), closest = new THREE.Vector3();
          for (let i = 0; i < index.count; i += 3) {
            triangle.a.fromBufferAttribute(position, index.getX(i));
            triangle.b.fromBufferAttribute(position, index.getX(i + 1));
            triangle.c.fromBufferAttribute(position, index.getX(i + 2));
            if (triangle.closestPointToPoint(point, closest).distanceToSquared(point) <= 1e-8) return owners[Math.floor(i / 6)];
          }
        };
      }
      root.add(mesh);
    }
  }

  // ---- stairs & escalators
  for (const [geo, material, name] of [[shell.sides, mat.wall, "escalator-shell-sides"], [shell.soffits, mat.ceiling, "escalator-shell-soffits"]] as const) {
    if (!geo) continue;
    const mesh = new THREE.Mesh(track(geo), material);
    mesh.name = name;
    mesh.receiveShadow = true;
    root.add(mesh);
  }
  const escalators: BuiltStation["escalators"] = [];
  const shaftLook = opts.exitLook?.escalator;
  const loadShaft = opts.previewLook?.shaft;
  const dressedEscalators = shaftLook || loadShaft ? new Set([
    "e:ac906cd95e89401b9b11858e02f20895",
    "e:2768d162a2d648cf9df2fc76ca89257f",
    "e:fc787100b15241da8b07d38622acbfd7",
  ]) : null;
  const escalatorLooks: { model: THREE.Object3D; bounds: THREE.Box3 }[] = [];
  const viewerPoint = new THREE.Vector3();
  const stepCount = (r: Run) => Math.ceil(stableHypot(stableHypot(r.b.x - r.a.x, r.b.y - r.a.y) || 1, r.b.z - r.a.z) / 0.4);
  const lowStepSizes = opts.quality === "low" ? layout.runs.filter(r => r.mode === "escalator").map(r => {
    const L = stableHypot(r.b.x - r.a.x, r.b.y - r.a.y) || 1;
    const rise = Math.abs(r.b.z - r.a.z);
    const L3 = stableHypot(L, rise);
    return { depth: 0.4 * L / L3, rise: 0.4 * rise / L3 };
  }) : [];
  const median = (values: number[]) => {
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid]! : (values[mid - 1]! + values[mid]!) / 2;
  };
  const refDepth = median(lowStepSizes.map(s => s.depth));
  const refRise = median(lowStepSizes.map(s => s.rise));
  const sharedSteps = opts.quality === "low"
    ? new THREE.InstancedMesh(track(escalatorStepGeometry(refDepth, refRise, 1)), mat.escStep,
      layout.runs.filter(r => r.mode === "escalator").reduce((sum, r) => sum + stepCount(r), 0))
    : undefined;
  if (sharedSteps) {
    sharedSteps.name = "escalator-steps:all";
    sharedSteps.frustumCulled = false;
    sharedSteps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    sharedSteps.userData.ranges = {};
    root.add(sharedSteps);
  }
  let stepOffset = 0;
  {
    const stairGeos: THREE.BufferGeometry[] = [...fasciaGeos];
    const nosingGeos: THREE.BufferGeometry[] = [];
    const riserGeos: THREE.BufferGeometry[] = [];
    const trussGeos: THREE.BufferGeometry[] = [];
    const sideGeos: THREE.BufferGeometry[] = [];
    const balustradeGeos: THREE.BufferGeometry[] = [];
    const handGeos: THREE.BufferGeometry[] = [];
    const rubberGeos: THREE.BufferGeometry[] = [];
    const steelGeos: THREE.BufferGeometry[] = [];
    const greenGeos: THREE.BufferGeometry[] = [];
    const redGeos: THREE.BufferGeometry[] = [];
    // Exit 1's Blender flight shares the original stair profile and collision.
    const dressedFlight = opts.exitLook ? "e:b503c7d9461a4f239a60bbd4011022e9" : undefined;
    for (const r of layout.runs) {
      if (r.edgeId === dressedFlight) continue;
      const lo = r.a.z <= r.b.z ? r.a : r.b;
      const hi = r.a.z <= r.b.z ? r.b : r.a;
      const dz = hi.z - lo.z;
      const dx = hi.x - lo.x;
      const dy = hi.y - lo.y;
      const L = stableHypot(dx, dy) || 1;
      const u = { x: dx / L, y: dy / L };
      const n = { x: -u.y, y: u.x };
      const hw = r.width / 2;
      // rotation about Three Y so local +X maps to the run direction: (x, z, -y) ⇒ θ = atan2(u.y, u.x)
      const yaw = Math.atan2(u.y, u.x);
      if (r.mode === "stairs") {
        if (dz < 0.05) {
          // flat stair link (landing) — draw as floor strip
          stairGeos.push(boxAlong(v3({ ...lo, z: lo.z - 0.05 }), v3({ ...hi, z: hi.z - 0.05 }), r.width, 0.1));
        } else {
          const { steps, rise, tread: run, treadTop } = stairProfile(lo, hi);
          for (let i = 0; i < steps; i++) {
            const cx = lo.x + u.x * run * (i + 0.5);
            const cy = lo.y + u.y * run * (i + 0.5);
            const top = treadTop(i);
            const box = new THREE.BoxGeometry(run + 0.02, rise + 0.18, r.width + 2 * RUN_WALL_OFFSET - 0.01);
            box.rotateY(yaw);
            box.translate(cx, top - (rise + 0.18) / 2, -cy);
            stairGeos.push(box);
            const ex = lo.x + u.x * run * i;
            const ey = lo.y + u.y * run * i;
            // Enamel riser face 3 mm proud of the block, then a 55 mm rubber nosing strip and a steel lip.
            const riser = contactShade(new THREE.PlaneGeometry(r.width - 0.02, rise - 0.02), (p) => 0.5 + p.y / (rise - 0.02), 0.55);
            riser.rotateY(-Math.PI / 2 + yaw);
            riser.translate(ex - u.x * 0.013, top - rise / 2 - 0.012, -(ey - u.y * 0.013));
            riserGeos.push(riser);
            const nose = new THREE.BoxGeometry(0.055, 0.008, r.width - 0.06);
            nose.rotateY(yaw);
            nose.translate(ex + u.x * 0.035, top + 0.004, -(ey + u.y * 0.035));
            nosingGeos.push(ledger ? ledger.tag("stair-nosing", r.edgeId, nose) : nose);
            const lip = new THREE.BoxGeometry(0.012, 0.02, r.width - 0.02);
            lip.rotateY(yaw);
            lip.translate(ex - u.x * 0.012, top - 0.01, -(ey - u.y * 0.012));
            handGeos.push(lip);
          }
        }
      } else {
        if (dressedEscalators?.has(r.edgeId)) {
          const model = shaftLook ? shaftLook.clone() : new THREE.Group();
          model.position.copy(v3(lo));
          model.rotation.y = Math.atan2(-dx, dy);
          model.scale.set(1, dz / 19.13, L / 35.55);
          model.visible = false;
          root.add(model);
          escalatorLooks.push({ model, bounds: new THREE.Box3().setFromPoints([v3(lo), v3(hi)]) });
        }
        // escalator truss + balustrades
        // Truss top sits 0.25 m under the incline, below the step profile's lowest point (about 0.17 m).
        // Darker under the skirt and steps, open towards the bottom.
        const inclineAt = (p: THREE.Vector3) => lo.z + dz * THREE.MathUtils.clamp(((p.x - lo.x) * dx + (-p.z - lo.y) * dy) / (L * L), 0, 1);
        trussGeos.push(contactShade(boxAlong(v3({ ...lo, z: lo.z - 0.7 }), v3({ ...hi, z: hi.z - 0.7 }), r.width + 0.3, 0.9), (p) => (inclineAt(p) - 0.25 - p.y) / 0.9, 0.6));
        // animated steps: a level tread and the riser under its downhill edge, so the run reads as steps, not a ramp
        const L3 = stableHypot(L, dz);
        const stepLen = 0.4;
        const count = Math.ceil(L3 / stepLen);
        const scale = new THREE.Vector3(stepLen * (L / L3), stepLen * (dz / L3), r.width - 0.1);
        const steps = sharedSteps ?? new THREE.InstancedMesh(track(escalatorStepGeometry(scale.x, scale.y, scale.z)), mat.escStep, count);
        // Animated every frame: dynamic usage also tells the explorer's cuts to leave these instances alone.
        steps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        if (sharedSteps) {
          scale.set(scale.x / refDepth, scale.y / refRise, scale.z);
          const bounds = new THREE.Box3().setFromPoints([v3(lo), v3(hi)]).expandByScalar(hw + stepLen);
          steps.userData.ranges[r.edgeId] = { lo, hi, yaw, count, L3, stepLen, offset: stepOffset, scale, bounds };
          stepOffset += count;
        } else {
          steps.name = `escalator-steps:${r.edgeId}`;
          steps.userData = { lo, hi, yaw, count, L3, stepLen };
          root.add(steps);
        }
        escalators.push({ run: r, steps, speed: ESCALATOR_MPS * (r.travel === 0 ? 0 : (r.a.z <= r.b.z ? 1 : -1) * r.travel) });
        if (dressedEscalators?.has(r.edgeId)) continue;
        // entry/exit indicators: green arrow where you board, red bar where you must not.
        // Low on the skirt end at the comb, facing the approach (not floating out over the landing).
        const board = r.travel >= 0 ? r.a : r.b;
        const alight = r.travel >= 0 ? r.b : r.a;
        for (const [p, ok] of [
          [board, true],
          [alight, false],
        ] as const) {
          const lamp = new THREE.BoxGeometry(0.16, 0.1, 0.02);
          const out = p === lo ? -1 : 1;
          const at = v3({ x: p.x + u.x * 0.03 * out + n.x * (hw + 0.08), y: p.y + u.y * 0.03 * out + n.y * (hw + 0.08), z: p.z + 0.12 });
          lamp.rotateY(yaw + Math.PI / 2).translate(at.x, at.y, at.z);
          (ok ? greenGeos : redGeos).push(lamp);
        }
      }
    }
    // Draw exactly the retained collision pieces: a cross-link opens both the visible
    // balustrade and its collider, including the handrail and escalator skirt.
    const runsById = new Map(layout.runs.map((r) => [r.edgeId, r]));
    for (const w of layout.runWalls) {
      if (w.runEdgeId && (w.runEdgeId === dressedFlight || dressedEscalators?.has(w.runEdgeId))) continue;
      const r = runsById.get(w.runEdgeId!)!;
      const d = { x: r.b.x - r.a.x, y: r.b.y - r.a.y };
      const l2 = d.x * d.x + d.y * d.y;
      const zAt = (p: XY) => r.a.z + (r.b.z - r.a.z) * ((p.x - r.a.x) * d.x + (p.y - r.a.y) * d.y) / l2;
      const za = zAt(w.a), zb = zAt(w.b);
      const panel = runPanel(w, r);
      if (r.mode === "stairs") {
        panel.profile!.bottomA = za + 0.15;
        panel.profile!.bottomB = zb + 0.15;
      }
      // The escalator's procedural balustrade panel, handrail and top rail are one placeholder group, hidden per run
      // when the kit piece that replaces them is placed; stairs keep their side walls and pipes.
      const panelGeo = enclosureWallGeometry(panel);
      if (r.mode === "stairs") sideGeos.push(panelGeo);
      else balustradeGeos.push(ledger ? ledger.tag("escalator-balustrade", r.edgeId, panelGeo) : panelGeo);
      const a = v3({ ...w.a, z: za + 0.96 }), b = v3({ ...w.b, z: zb + 0.96 });
      if (r.mode === "stairs") {
        handGeos.push(cylAlong(a, b, 0.026));
        // Keep the dark stringer 5 mm inside the side-wall plane to avoid depth fighting.
        const length = Math.sqrt(l2), nx = -d.y / length, ny = d.x / length;
        const side = Math.sign((w.a.x - r.a.x) * nx + (w.a.y - r.a.y) * ny);
        const inward = (p: XY) => ({ x: p.x - nx * side * 0.005, y: p.y - ny * side * 0.005 });
        nosingGeos.push(enclosureWallGeometry({ ...w, a: inward(w.a), b: inward(w.b), profile: { bottomA: za - 0.12, bottomB: zb - 0.12, topA: za + 0.15, topB: zb + 0.15 } }));
        const mid = a.clone().add(b).multiplyScalar(0.5);
        handGeos.push(cylAlong(mid.clone().add(new THREE.Vector3(0, -0.16, 0)), mid, 0.015, 6));
      } else {
        const rubber = boxAlong(a, b, 0.09, 0.07);
        rubberGeos.push(ledger ? ledger.tag("escalator-balustrade", r.edgeId, rubber) : rubber);
        // The steel skirt stays on dressed runs: the kit piece is built with skirts: false.
        steelGeos.push(enclosureWallGeometry({ ...w, profile: { bottomA: za - 0.12, bottomB: zb - 0.12, topA: za + 0.22, topB: zb + 0.22 } }));
        const rail = boxAlong(v3({ ...w.a, z: za + 0.88 }), v3({ ...w.b, z: zb + 0.88 }), 0.025, 0.025);
        steelGeos.push(ledger ? ledger.tag("escalator-balustrade", r.edgeId, rail) : rail);
      }
    }
    const add = (geos: THREE.BufferGeometry[], m: THREE.Material, name?: string) => {
      const geo = merged(geos);
      if (!geo) return undefined;
      const mesh = new THREE.Mesh(track(geo), m);
      if (name) mesh.name = name;
      root.add(mesh);
      return mesh;
    };
    const stairMesh = add(stairGeos, mat.stair, "walkable");
    const riserMesh = add(riserGeos, mat.riser);
    if (stairMesh) stairMesh.userData.goldenRole = "stairs_ramps";
    if (riserMesh) riserMesh.userData.goldenRole = "stairs_ramps";
    add(trussGeos, mat.escTruss);
    const nosingMesh = add(nosingGeos, mat.nosing);
    if (nosingMesh) nosingMesh.userData.goldenRole = "stairs_ramps";
    if (nosingMesh) ledger?.bind("stair-nosing", nosingMesh, nosingGeos);
    add(sideGeos, mat.wall);
    const balustradeMesh = add(balustradeGeos, mat.glass);
    if (balustradeMesh) ledger?.bind("escalator-balustrade", balustradeMesh, balustradeGeos);
    add(handGeos, mat.steel);
    const rubberMesh = add(rubberGeos, mat.rubber);
    if (rubberMesh) ledger?.bind("escalator-balustrade", rubberMesh, rubberGeos);
    const steelMesh = add(steelGeos, mat.steel);
    if (steelMesh) ledger?.bind("escalator-balustrade", steelMesh, steelGeos);
    add(greenGeos, mat.gateOk);
    add(redGeos, mat.flap);
  }

  // ---- ticket gates (machines across the corridor; count/width is a visual simplification)
  {
    const bodyGeos: THREE.BufferGeometry[] = [];
    const topGeos: THREE.BufferGeometry[] = [];
    const icGeos: THREE.BufferGeometry[] = [];
    const okGeos: THREE.BufferGeometry[] = [];
    for (const gl of protection.gates) {
      const yaw = Math.atan2(gl.dir.y, gl.dir.x);
      const tag = <G extends THREE.BufferGeometry>(g: G): G => (ledger ? ledger.tag("gate-machines", gl.edgeId, g) : g);
      for (const c of gateMachines(gl)) {
        const body = new THREE.BoxGeometry(1.5, 0.95, 0.2);
        body.rotateY(yaw);
        body.translate(c.x, gl.center.z + 0.475, -c.y);
        bodyGeos.push(tag(body));
        const top = new THREE.BoxGeometry(1.52, 0.04, 0.22);
        top.rotateY(yaw);
        top.translate(c.x, gl.center.z + 0.97, -c.y);
        topGeos.push(tag(top));
        for (const end of [-1, 1]) {
          const ic = new THREE.BoxGeometry(0.16, 0.012, 0.16);
          ic.rotateY(yaw);
          ic.translate(c.x + gl.dir.x * 0.55 * end, gl.center.z + 0.995, -(c.y + gl.dir.y * 0.55 * end));
          (end > 0 ? icGeos : okGeos).push(tag(ic));
        }
        const wall: WallSeg = { a: { x: c.x - gl.dir.x * 0.75, y: c.y - gl.dir.y * 0.75 }, b: { x: c.x + gl.dir.x * 0.75, y: c.y + gl.dir.y * 0.75 }, zMin: gl.center.z - 0.1, zMax: gl.center.z + 1.0, side: 1, kind: "wall", bodyMin: gl.center.z - 0.5 };
        // Query-only attribution must not change the serialized layout/cache inputs.
        Object.defineProperty(wall, "gtekiGate", { value: true, writable: true, configurable: true });
        propWalls.push(wall);
      }
    }
    for (const [geos, m] of [
      [bodyGeos, mat.gateBody],
      [topGeos, mat.gateTop],
      [icGeos, mat.gateIc],
      [okGeos, mat.gateOk],
    ] as const) {
      const geo = merged(geos);
      if (!geo) continue;
      const mesh = new THREE.Mesh(track(geo), m);
      root.add(mesh);
      ledger?.bind("gate-machines", mesh, geos);
    }
  }

  // ---- source fare borders and unverified procedural access fill
  {
    const steel: THREE.BufferGeometry[] = [], base: THREE.BufferGeometry[] = [], panels: THREE.BufferGeometry[] = [];
    // Joined fence runs hide the rail end faces. Keep the four visible sides;
    // short curved collision pieces do not need separate closed glass boxes.
    const rail = (a: THREE.Vector3, b: THREE.Vector3, w: number, h: number) => {
      const geometry = boxAlong(a, b, w, h);
      geometry.setIndex(Array.from(geometry.index!.array).slice(0, 24));
      geometry.clearGroups();
      return geometry;
    };
    const postCells = new Map<string, THREE.Vector3[]>(), spacing = .45;
    const addPost = (p: THREE.Vector3) => {
      const x = Math.floor(p.x / spacing), y = Math.floor(p.z / spacing), z = Math.round(p.y * 100);
      for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++)
        if ((postCells.get(`${z},${i},${j}`) ?? []).some(q => q.distanceToSquared(p) < spacing * spacing)) return;
      const key = `${z},${x},${y}`, cell = postCells.get(key) ?? [];
      cell.push(p); postCells.set(key, cell);
      const post = new THREE.BoxGeometry(.044, 1.15, .044);
      post.translate(p.x, p.y + .575, p.z);
      steel.push(post);
    };
    for (const f of protection.fences) {
      const z = f.zMin + 0.05, a = v3({ ...f.a, z }), b = v3({ ...f.b, z });
      base.push(rail(a.clone().add(new THREE.Vector3(0, .08, 0)), b.clone().add(new THREE.Vector3(0, .08, 0)), .12, .16));
      panels.push(wallQuad(f.a, f.b, z + .15, z + 1.11));
      steel.push(rail(a.clone().add(new THREE.Vector3(0, 1.13, 0)), b.clone().add(new THREE.Vector3(0, 1.13, 0)), .045, .045));
      const count = Math.max(1, Math.ceil(a.distanceTo(b) / 1.4));
      for (let i = 0; i <= count; i++) addPost(a.clone().lerp(b, i / count));
      propWalls.push(f);
    }
    postCells.clear();
    for (const [geos, material] of [[steel, mat.steel], [base, mat.darkSteel], [panels, mat.glass]] as const) {
      const geo = merged(geos);
      if (geo) { const mesh = new THREE.Mesh(track(geo), material); mesh.name = "fare/access fence"; root.add(mesh); }
    }
    // Classify each closed side from source restrictions; generic fill makes no access claim.
    const signs = accessSigns(protection, plan);
    for (const classification of ["restricted", "closed"] as const) {
      const selected = signs.filter(s => s.classification === classification);
      if (!selected.length) continue;
      const wording = ACCESS_WORDING[classification];
      const tex = signTexture([{ icon: "none", ...wording, tone: "warn" }], 1024);
      track(tex.texture);
      const material = track(new THREE.MeshBasicMaterial({ map: tex.texture, side: THREE.FrontSide, transparent: true }));
      const signGeos: THREE.BufferGeometry[] = [];
      for (const { fence, z } of selected) {
        const width = Math.min(1.25, stableHypot(fence.b.x - fence.a.x, fence.b.y - fence.a.y) - .05);
        const geo = new THREE.PlaneGeometry(width, width / tex.aspect);
        geo.translate(0, 0, .035);
        const mesh = new THREE.Mesh(geo, material);
        const mid = { x: (fence.a.x + fence.b.x) / 2, y: (fence.a.y + fence.b.y) / 2 };
        mesh.position.copy(v3({ ...mid, z: z + .82 }));
        mesh.lookAt(v3({ x: mid.x + fence.b.y - fence.a.y, y: mid.y - fence.b.x + fence.a.x, z: z + .82 }));
        mesh.updateMatrix();
        geo.applyMatrix4(mesh.matrix);
        signGeos.push(geo);
        const back = new THREE.PlaneGeometry(width, width / tex.aspect);
        back.rotateY(Math.PI);
        back.translate(0, 0, -.035);
        back.applyMatrix4(mesh.matrix);
        signGeos.push(back);
      }
      const geo = merged(signGeos);
      if (geo) { const mesh = new THREE.Mesh(track(geo), material); mesh.name = wording.en; root.add(mesh); }
    }
    // Keep closed-off generic fill visible behind its fence, without exporting walkable ground.
    const closedFloors = merged(protection.removedAccess.map(area => slabGeometry(area.rings, area.z, 2)));
    if (closedFloors) { const mesh = new THREE.Mesh(track(closedFloors), mat.floor); mesh.name = "unverified floor behind barrier (render only)"; root.add(mesh); }
  }

  // ---- coverage portals at dataset dead-ends (honest boundary)
  {
    const degree = new Map<string, number>();
    for (const e of bundle.edges) for (const id of [e.from, e.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
    const nodeById = new Map(bundle.nodes.map((n) => [n.id, n]));
    const portalTex = signTexture([{ icon: "nomap", ja: "この先 データ未収録", en: "Not mapped beyond this point", tone: "warn" }], 1024);
    track(portalTex.texture);
    const signMat = track(new THREE.MeshBasicMaterial({ map: portalTex.texture, side: THREE.DoubleSide, transparent: true, forceSinglePass: opts.quality === "low" }));
    // One draw per material instead of one per quad: bake each quad's placement into its geometry (#744).
    const planeGeos: THREE.BufferGeometry[] = [];
    const signGeos: THREE.BufferGeometry[] = [];
    for (const node of bundle.nodes) {
      if (degree.get(node.id) !== 1 || node.inOut !== "inside") continue;
      if (node.kind !== "junction" && node.kind !== "exit") continue;
      const e = bundle.edges.find((x) => x.from === node.id || x.to === node.id)!;
      const other = nodeById.get(e.from === node.id ? e.to : e.from)!;
      const d = { x: node.position.x - other.position.x, y: node.position.y - other.position.y };
      const L = stableHypot(d.x, d.y) || 1;
      const u = { x: d.x / L, y: d.y / L };
      const z = layout.nodeZ.get(node.id) ?? 0;
      const c = { x: node.position.x + u.x * 1.2, y: node.position.y + u.y * 1.2 };
      const plane = new THREE.PlaneGeometry(3.2, 2.6);
      const planeAt = new THREE.Object3D();
      planeAt.position.copy(v3({ ...c, z: z + 1.3 }));
      planeAt.lookAt(v3({ x: c.x - u.x, y: c.y - u.y, z: z + 1.3 }));
      planeAt.updateMatrix();
      plane.applyMatrix4(planeAt.matrix);
      planeGeos.push(plane);
      const sign = new THREE.PlaneGeometry(1.6, 1.6 / portalTex.aspect);
      const signAt = new THREE.Object3D();
      signAt.position.copy(v3({ ...c, z: z + 2.0 }));
      signAt.lookAt(v3({ x: c.x - u.x, y: c.y - u.y, z: z + 2.0 }));
      signAt.updateMatrix();
      sign.applyMatrix4(signAt.matrix);
      signGeos.push(sign);
      propWalls.push({ a: { x: c.x + -u.y * 1.6, y: c.y + u.x * 1.6 }, b: { x: c.x - -u.y * 1.6, y: c.y - u.x * 1.6 }, zMin: z - 0.2, zMax: z + 2.6, side: 1, kind: "wall", bodyMin: z - 0.5 });
    }
    const planeGeo = merged(planeGeos);
    if (planeGeo) root.add(new THREE.Mesh(track(planeGeo), mat.portal));
    const signGeo = merged(signGeos);
    if (signGeo) {
      const signMesh = new THREE.Mesh(track(signGeo), signMat);
      // Coplanar with the veil, so it must draw after it.
      signMesh.renderOrder = 1;
      root.add(signMesh);
    }
  }

  // ---- street level around surface exits (minimal, non-authoritative)
  {
    const geos: THREE.BufferGeometry[] = [];
    for (const sp of layout.streetPads) {
      const c = sp.rings[0]!;
      const pad = new THREE.BoxGeometry(STREET_PAD, 0.2, STREET_PAD);
      pad.translate((c[0]!.x + c[2]!.x) / 2, sp.z - 0.1 - 0.01, -(c[0]!.y + c[2]!.y) / 2);
      geos.push(pad);
    }
    const geo = merged(geos);
    if (geo) {
      const m = new THREE.Mesh(track(geo), mat.sidewalk);
      m.name = "walkable";
      root.add(m);
    }
  }

  // ---- collision world (also supplies the app's normal spawn for identity placement)
  const world = new WalkWorld(layout);
  world.addWalls(propWalls);

  // ---- wayfinding signs from the verified graph and original station identity
  const { signs, identityBoards, mountWayfindingSigns } = buildSigns(bundle, layout, world, root, track, opts.quality, postFxPreview);
  let interior: BuiltStation["interior"];
  if (emitters) {
    for (const sign of signs) {
      const { x, y: z, z: south } = sign.position;
      if (z >= -.5) continue;
      const dx = sign.userData.signHalfWidthX as number, dy = -(sign.userData.signHalfWidthZ as number);
      emitters.push({ a: { x: x - dx, y: -south - dy, z }, b: { x: x + dx, y: -south + dy, z },
        ground: { x, y: -south, z: z - 3.3 }, strength: .23 });
    }
    const finish = interior = track(opts.exitLook
      ? opts.exitLook.underground(layout, emitters, opts.quality === "high")
      : undergroundLook(layout, emitters, opts.quality === "high", true));
    for (const m of [mat.floor, mat.floorPaid, mat.floorPlatform]) finish.shade(m, "floor");
    for (const m of [mat.wall, mat.wallRoom]) finish.shade(m, "wall");
    finish.shade(mat.ceiling, "ceiling");
    for (const m of [mat.stair, mat.riser, mat.nosing, mat.escTruss, mat.tactile]) finish.shade(m, "tread");
    if (opts.exitLook) finish.shade(mat.escStep, "tread");
    else {
      finish.shadeShaft(mat.escStep, "step");
      if (finish.arrivalLight) root.add(finish.arrivalLight, finish.arrivalLight.target);
    }
    finish.shade(mat.steel, "fitting", "guard");
    finish.shade(mat.glass, "fitting", "guard");
    for (const m of [mat.darkSteel, mat.rubber, mat.gateBody, mat.gateTop, mat.gateIc,
      mat.lightHousing, mat.tunnel, mat.trackBed]) finish.shade(m, "fitting");
  }
  if (opts.exitLook) {
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || !object.name.startsWith("sign-faces:") ||
          !(object.material instanceof THREE.MeshStandardMaterial)) return;
      const m = object.material;
      m.emissiveIntensity = .24;
      m.customProgramCacheKey = () => "shinjuku-soft-sign";
      m.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>",
          "outgoingLight = diffuseColor.rgb * vec3(.69,.67,.62);\n#include <opaque_fragment>");
      };
    });
    mat.trainBody.color.set("#151e2a"); mat.trainBody.roughness = .58; mat.trainBody.metalness = .34;
    mat.trainDoor.color.set("#252d37"); mat.trainDoor.roughness = .53; mat.trainDoor.metalness = .40;
  }
  // ---- optional Lane E kit swap (Issue #94): off unless a KitSwap was passed in
  const kitLayout = dressedEscalators ? { ...layout, runs: layout.runs.filter((run) => !dressedEscalators.has(run.edgeId)) } : layout;
  const kitSwap = opts.kit && ledger
    ? opts.kit.apply({ THREE, bundle, plan, layout: kitLayout, protection, liftAnchors, root, ledger, levelGroups, track }) ?? undefined
    : undefined;
  // Runs whose balustrade the kit replaced; only these get the kit comb plates.
  const combed = new Set(kitSwap?.placed.filter((p) => p.replaces === "escalator-balustrade").map((p) => p.anchorKey));
  addWallBackFaces(root, mat.wall, track);
  // #744: level-B6 draws its repeat batches once per material. Merge before the floor light pools
  // bake `uv1` into every floor mesh, so the merged floor keeps its AO coordinates.
  mergeStaticLevelMeshes(root, "level-B6", track);
  if (!opts.exitLook) bakeFloorLightPools(layout, root, [mat.floor, mat.floorPaid, mat.floorPlatform], track);
  // Batch names say what is inside. The steel batch is the stair handrails and brackets, escalator trusses and
  // skirts, fare/access fence rails and posts, lift-portal door finishes and level trim: ~50k triangles in all,
  // of which the portals are only ~650 (#72). The batch used to inherit the name "elevator-portal:finish".
  mergeRootFinishes(root, [[mat.steel, "static-steel-finishes"], [mat.glass, "static-glass-finishes"]], track, true);
  mergeRootFinishes(root, [[mat.darkSteel, "static-dark-steel-finishes"], [mat.gateOk, "static-gate-ok-finishes"], [mat.accent, "static-accent-finishes"]], track);
  installTightCulling(root, opts.quality);

  // ---- platform edge helper
  function placePlatformPanels(parts: THREE.Mesh[], spans: [XY, XY][], z: number, group: THREE.Group) {
    const position = new THREE.Vector3(), scale = new THREE.Vector3(), yaw = new THREE.Euler();
    const rotation = new THREE.Quaternion(), matrix = new THREE.Matrix4();
    for (const part of parts) {
      const batch = new THREE.InstancedMesh(part.geometry, part.material, spans.length);
      spans.forEach(([a, b], i) => {
        position.set((a.x + b.x) / 2, z, -(a.y + b.y) / 2);
        rotation.setFromEuler(yaw.set(0, Math.atan2(b.y - a.y, b.x - a.x), 0));
        scale.set(stableHypot(b.x - a.x, b.y - a.y), 1, 1);
        batch.setMatrixAt(i, matrix.compose(position, rotation, scale));
      });
      group.add(batch);
    }
  }

  function buildPlatformEdge(walls: WallSeg[], z: number, g: THREE.Group, floorId: string) {
    // Group trackside walls into platform edges by outward (track-facing) normal.
    type Grp = { out: XY; walls: WallSeg[]; len: number };
    const groups: Grp[] = [];
    for (const w of walls) {
      const L = stableHypot(w.b.x - w.a.x, w.b.y - w.a.y);
      if (L < 0.3) continue;
      const out = { x: ((w.b.y - w.a.y) / L) * w.side, y: (-(w.b.x - w.a.x) / L) * w.side };
      const grp = groups.find((q) => q.out.x * out.x + q.out.y * out.y > 0.7);
      if (grp) (grp.walls.push(w), (grp.len += L));
      else groups.push({ out, walls: [w], len: L });
    }
    const EXT = 200;
    groups
      .filter((grp) => grp.len > 20)
      .forEach((grp, gi) => {
        // The platform edge is curved: follow it with a smoothed polyline instead of a straight fit.
        const u0 = { x: -grp.out.y, y: grp.out.x };
        const o = grp.walls[0]!.a;
        const pts = grp.walls
          .flatMap((w) => [w.a, w.b])
          .map((p) => ({ p, s: (p.x - o.x) * u0.x + (p.y - o.y) * u0.y }))
          .sort((a, b) => a.s - b.s);
        const s0 = pts[0]!.s;
        const s1 = pts[pts.length - 1]!.s;
        const edge: XY[] = [];
        for (let si = s0; ; si += 4) {
          const ss = Math.min(si, s1);
          let ax = 0;
          let ay = 0;
          let n = 0;
          for (const q of pts)
            if (Math.abs(q.s - ss) < 3) (ax += q.p.x), (ay += q.p.y), n++;
          if (n) edge.push({ x: ax / n, y: ay / n });
          if (ss >= s1) break;
        }
        if (edge.length < 2) return;
        const dirAt = (a: XY, b: XY) => {
          const l = stableHypot(b.x - a.x, b.y - a.y) || 1;
          return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
        };
        const t0 = dirAt(edge[0]!, edge[1]!);
        const tn = dirAt(edge[edge.length - 2]!, edge[edge.length - 1]!);
        const line = [{ x: edge[0]!.x - t0.x * EXT, y: edge[0]!.y - t0.y * EXT }, ...edge, { x: edge[edge.length - 1]!.x + tn.x * EXT, y: edge[edge.length - 1]!.y + tn.y * EXT }];
        const cum = [0];
        for (let i = 1; i < line.length; i++) cum.push(cum[i - 1]! + stableHypot(line[i]!.x - line[i - 1]!.x, line[i]!.y - line[i - 1]!.y));
        const total = cum[cum.length - 1]!;
        const platA = cum[1]!;
        const platB = cum[cum.length - 2]!;
        const sgn = (() => {
          const t = dirAt(line[0]!, line[1]!);
          return t.y * grp.out.x - t.x * grp.out.y > 0 ? 1 : -1;
        })();
        /** tangent at arc-length s (extrapolates beyond the ends) */
        const tangentAt = (s: number): XY => {
          let i = 1;
          while (i < line.length - 1 && cum[i]! < s) i++;
          return dirAt(line[i - 1]!, line[i]!);
        };
        /** point at arc-length s, offset `off` metres toward the track */
        const at = (s: number, off: number): XY => {
          let i = 1;
          while (i < line.length - 1 && cum[i]! < s) i++;
          const a = line[i - 1]!;
          const t = dirAt(a, line[i]!);
          const d = s - cum[i - 1]!;
          return { x: a.x + t.x * d + t.y * sgn * off, y: a.y + t.y * d - t.x * sgn * off };
        };
        const add = (geo: THREE.BufferGeometry | null, m: THREE.Material) => {
          if (!geo) return;
          g.add(new THREE.Mesh(track(geo), m));
        };
        const trackOff = 1.6;
        const bed: THREE.BufferGeometry[] = [];
        const rails: THREE.BufferGeometry[] = [];
        const tunnel: THREE.BufferGeometry[] = [];
        const lamps: THREE.BufferGeometry[] = [];
        const P = (xy: XY, zz: number) => v3({ ...xy, z: zz });
        for (let i = 1; i < line.length; i++) {
          const sa = cum[i - 1]!;
          const sb = cum[i]!;
          // overlap slightly so segment joints at kinks stay closed
          const ea = Math.max(0, sa - 0.15);
          const eb = Math.min(total, sb + 0.15);
          bed.push(boxAlong(P(at(ea, trackOff), z - 1.2), P(at(eb, trackOff), z - 1.2), 3.4, 0.1));
          for (const off of [trackOff - 0.72, trackOff + 0.72]) rails.push(boxAlong(P(at(ea, off), z - 1.08), P(at(eb, off), z - 1.08), 0.07, 0.14));
          // linear-motor reaction plate between the rails (small-profile linear-motor metro)
          rails.push(boxAlong(P(at(ea, trackOff), z - 1.11), P(at(eb, trackOff), z - 1.11), 0.32, 0.03));
          tunnel.push(wallQuad(at(sa, trackOff + 1.75), at(sb, trackOff + 1.75), z - 1.25, z + 3.9));
          tunnel.push(slabGeometry([[at(sa, 0), at(sb, 0), at(sb, trackOff + 1.8), at(sa, trackOff + 1.8)]], z + 3.9, 4, true));
          // beyond the platform the near side is tunnel wall too
          if (i === 1 || i === line.length - 1) tunnel.push(wallQuad(at(sa, 0.02), at(sb, 0.02), z - 1.25, z + 3.9));
        }
        for (let s = 0; s < total; s += 0.9) bed.push(boxAlong(P(at(s, trackOff - 1.1), z - 1.13), P(at(s, trackOff + 1.1), z - 1.13), 0.22, 0.05));
        for (let s = 6; s < total; s += 12) {
          if (s > platA - 2 && s < platB + 2) continue;
          const p = at(s, trackOff + 1.7);
          const b = new THREE.BoxGeometry(0.3, 0.12, 0.1);
          b.translate(p.x, z + 2.6, -p.y);
          lamps.push(b);
        }
        add(merged(bed), mat.trackBed);
        add(merged(rails), mat.rail);
        add(merged(tunnel), mat.tunnel);
        add(merged(lamps), mat.light);

        // Platform screen doors (#870): the openings line up with the train doors, and the fixed panels
        // and caps fill between them out to the same two ends as before. Generic simplified design.
        const stopS = (platA + platB) / 2;
        const module = 5.6;
        const doorW = PLATFORM_DOOR_WIDTH;
        const visStart = platA + 0.3;
        const visEnd = visStart + module * Math.floor((platB + 0.01 - visStart) / module);
        const openings = psdOpeningCenters(stopS, platA, platB).filter((c) => c - doorW / 2 >= visStart && c + doorW / 2 <= visEnd);
        // Generic floor decoration on the walkable (negative-offset) side of the doors.
        const floorQuad = (points: XY[], uv: number[]) => {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.Float32BufferAttribute(points.flatMap(p => [p.x, z + 0.006, -p.y]), 3));
          geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
          geo.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
          const [a, b, c] = points;
          const cross = (b!.x - a!.x) * (c!.y - a!.y) - (b!.y - a!.y) * (c!.x - a!.x);
          geo.setIndex(cross > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]);
          platformTactile.push({ geometry: geo, source: opts.sceneQuery ? { dataId: floorId, floorId } : undefined });
        };
        const breaks = [visStart, ...cum.filter(s => s > visStart && s < visEnd), visEnd];
        for (let i = 1; i < breaks.length; i++) {
          const a = breaks[i - 1]!, b = breaks[i]!;
          const length = b - a;
          floorQuad([at(a, -0.49), at(b, -0.49), at(b, -0.79), at(a, -0.79)], [0, 0, length / 0.3, 0, length / 0.3, 1, 0, 1]);
        }
        for (const c of openings) {
          // Rotation maps v to texture x; v=0.03 is inside the plain yellow margin.
          floorQuad([at(c - doorW / 2, -0.2), at(c + doorW / 2, -0.2), at(c + doorW / 2, -0.49), at(c - doorW / 2, -0.49)], [0.5, 0.03, 0.5, 0.03, 0.5, 0.03, 0.5, 0.03]);
        }
        const spans: [number, number][] = [];
        const leaves: { s: number; dir: number }[] = [];
        let fillFrom = visStart;
        for (const c of openings) {
          if (c - doorW / 2 > fillFrom + 0.01) spans.push([fillFrom, c - doorW / 2]);
          leaves.push({ s: c - doorW * 0.25, dir: -1 }, { s: c + doorW * 0.25, dir: 1 });
          fillFrom = c + doorW / 2;
        }
        if (visEnd > fillFrom + 0.01) spans.push([fillFrom, visEnd]);
        // No closure may capture panels/caps: it would share this block's scope with the train closures,
        // keeping the merged source arrays alive (geometry-lifetime.test.ts).
        const platform = platformDoors;
        if (platform) {
          placePlatformPanels(platform.fixed, spans.map(([a, b]) => [at(a, 0.06), at(b, 0.06)]), z, g);
        } else {
          const panels = spans.map(([a, b]) => boxAlong(P(at(a, 0.06), z + 0.65), P(at(b, 0.06), z + 0.65), 0.16, 1.3));
          const caps = spans.map(([a, b]) => boxAlong(P(at(a, 0.06), z + 1.31), P(at(b, 0.06), z + 1.31), 0.2, 0.04));
          add(merged(panels), mat.psd);
          add(merged(caps), mat.accent);
        }
        // Collision keeps the original 5.6 m modules (#870: unchanged on purpose; see enclosure.test.ts).
        for (let s = platA + 0.3; s + module <= platB + 0.01; s += module) {
          propWalls.push({ a: at(s, 0.02), b: at(s + module, 0.02), zMin: z - 0.1, zMax: z + 1.35, side: 1, kind: "wall", bodyMin: z - 0.5 });
        }
        const leafParts = platform?.leaves ?? [new THREE.Mesh(track(new THREE.BoxGeometry(doorW / 2 - 0.04, 1.2, 0.06)), mat.psdLeaf)];
        const leafMeshes = leafParts.map((part) => {
          const leaf = new THREE.InstancedMesh(part.geometry, part.material, Math.max(1, leaves.length));
          leaf.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          leaf.count = leaves.length;
          g.add(leaf);
          return leaf;
        });

        const cars = buildTrain(TRAIN_CARS);
        for (const c of cars) g.add(c);
        platformTracks.push({ at, tangentAt, z, trackOff, stopS, dirSign: gi % 2 === 0 ? 1 : -1, cars, leafMeshes, leaves, phase: gi * headway / 2, far: EXT + 60 });
      });
  }

  function buildTrain(n: number) {
    const train: THREE.Group[] = [];
    const carLen = 16.3;
    const shape = new THREE.Shape();
    const w = 2.48;
    const h = 2.39;
    const r = 0.3;
    shape.moveTo(-w / 2, -0.25);
    shape.lineTo(w / 2, -0.25);
    shape.lineTo(w / 2, h - r);
    shape.quadraticCurveTo(w / 2, h, w / 2 - r, h);
    shape.lineTo(-w / 2 + r, h);
    shape.quadraticCurveTo(-w / 2, h, -w / 2, h - r);
    shape.closePath();
    const body = track(new THREE.ExtrudeGeometry(shape, { depth: carLen, bevelEnabled: false, curveSegments: 6 }));
    body.translate(0, 0, -carLen / 2);
    const finishes: [THREE.BufferGeometry, THREE.Material][] = [[body, mat.trainBody]];
    if (v2) {
      const panes: THREE.BufferGeometry[] = [];
      const addPane = (z: number, y: number, width: number, height: number, color: THREE.Color) => {
        for (const side of [-1, 1]) {
          const pane = new THREE.PlaneGeometry(width, height)
            .rotateY(side * Math.PI / 2).translate(side * (w / 2 + 0.02), y, z);
          const rgb = color.toArray();
          pane.setAttribute("color", new THREE.Float32BufferAttribute([...rgb, ...rgb, ...rgb, ...rgb], 3));
          panes.push(pane);
        }
      };
      const interior = new THREE.Color("#c7bda9");
      const ceilingLight = new THREE.Color("#fff3dd");
      const doorGlass = new THREE.Color("#d6cab6");
      // Bare bodywork between panes forms the pillars. The upper sliver catches the ceiling light.
      const sidePanes = [[DOOR_PITCH + 1.49, 1.32], [DOOR_PITCH / 2 - 0.91, 1.5], [DOOR_PITCH / 2 + 0.91, 1.5]] as const;
      for (const side of [-1, 1]) {
        for (const [z, width] of sidePanes) {
          addPane(side * z, 1.69, width, 0.48, interior);
          addPane(side * z, 1.9625, width, 0.065, ceilingLight);
        }
      }
      for (const z of [-DOOR_PITCH, 0, DOOR_PITCH]) {
        addPane(z - 0.295, 1.69, 0.43, 0.52, doorGlass);
        addPane(z + 0.295, 1.69, 0.43, 0.52, doorGlass);
      }
      finishes.push([track(merged(panes)!), mat.trainLitWindow]);
    } else {
      const windowBand = track(new THREE.BoxGeometry(w + 0.02, 0.65, carLen - 1.2));
      windowBand.translate(0, 1.745, 0);
      finishes.push([windowBand, mat.trainWindow]);
      const stripe = track(new THREE.BoxGeometry(w + 0.03, 0.12, carLen - 0.4));
      stripe.translate(0, 1.18, 0);
      finishes.push([stripe, mat.accent]);
    }
    const doorGeo = track(merged([-DOOR_PITCH, 0, DOOR_PITCH].map((z) => new THREE.BoxGeometry(w + 0.025, 1.8, 1.3).translate(0, 1.155, z)))!);
    const skirt = track(new THREE.BoxGeometry(w - 0.1, 0.205, carLen - 0.6));
    skirt.translate(0, -0.3525, 0);
    for (let i = 0; i < n; i++) {
      const car = new THREE.Group();
      car.visible = false;
      car.userData.gteki_shadow = "dynamic";
      train.push(car);
    }
    // Cars retain their independent curved-track transforms; repeated finishes share draws.
    const trainFrustum = new THREE.Frustum(), viewProjection = new THREE.Matrix4();
    const carBounds = new THREE.Sphere(new THREE.Vector3(), 8.6);
    finishes.push([skirt, mat.darkSteel], [doorGeo, mat.trainDoor]);
    const meshes = finishes.map(([geo, material]) => {
      const mesh = new THREE.InstancedMesh(geo, material, n);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.name = "train-cars:instanced-finish";
      mesh.visible = false;
      mesh.userData.gteki_shadow = "dynamic";
      // A whole eight-car bounding sphere can intersect an upstairs camera even when
      // all cars lie outside it. Cull that empty batch in both colour and GTAO passes.
      mesh.onBeforeRender = (_renderer, _scene, camera) => {
        trainFrustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
        carBounds.radius = 8.6 * root.matrixWorld.getMaxScaleOnAxis();
        mesh.count = train.some((car) => {
          carBounds.center.copy(car.position).y += 1.6;
          carBounds.center.applyMatrix4(root.matrixWorld);
          return trainFrustum.intersectsSphere(carBounds);
        }) ? n : 0;
      };
      root.add(mesh);
      return mesh;
    });
    trainBatches.push({ cars: train, meshes });
    return train;
  }
  // ---- animation
  const tmpM = new THREE.Matrix4();
  const tmpQ = new THREE.Quaternion();
  const tmpS = new THREE.Vector3(1, 1, 1);
  const zeroS = new THREE.Vector3(0, 0, 0);
  const tmpP = new THREE.Vector3();
  const tmpE = new THREE.Euler();
  /** Train cycle (s): 0–14 arrive (decelerate), 14–40 dwell (doors 16–37), 40–54 depart, then empty until
   * the band's headway. Decorative only (#870). */
  const trainClock = { value: 0 };
  const trainAudio = makeTrainAudio(platformTracks, headway, trainClock);
  let stepTime = 0;
  /** QA: phase of each platform's train cycle (s) and whether a train is in. */
  const trainStatus = () => platformTracks.map((tr) => {
    const tt = (trainClock.value + tr.phase) % headway;
    return { tt: Math.round(tt), present: trainS(tt, tr) !== null, doorsOpen: tt > 16 && tt < 37 };
  });
  function trainS(tt: number, tr: (typeof platformTracks)[number]) {
    if (tt < 14) return tr.stopS - tr.dirSign * tr.far * (1 - tt / 14) ** 2; // decelerate in
    if (tt < 40) return tr.stopS;
    if (tt < 54) return tr.stopS + tr.dirSign * tr.far * ((tt - 40) / 14) ** 2; // accelerate out
    return null;
  }
  function update(_dt: number, t: number) {
    trainClock.value = t;
    for (const tr of platformTracks) {
      const tt = (t + tr.phase) % headway;
      const s = trainS(tt, tr);
      const n = tr.cars.length;
      tr.cars.forEach((car, i) => {
        car.visible = s !== null;
        if (s === null) return;
        const sc = s + (i - (n - 1) / 2) * CAR_PITCH;
        const p = tr.at(sc, tr.trackOff);
        const tg = tr.tangentAt(sc);
        car.position.set(p.x, tr.z - 0.255, -p.y);
        car.rotation.y = Math.atan2(tg.x, -tg.y);
      });
      const open = tt > 16 && tt < 37 ? Math.min(1, (tt - 16) / 2, (37 - tt) / 2) : 0;
      tr.leaves.forEach((lf, i) => {
        const ls = lf.s + lf.dir * open * 1.1;
        const p = tr.at(ls, 0.17);
        const tg = tr.tangentAt(ls);
        tmpP.set(p.x, tr.z + 0.62, -p.y);
        tmpQ.setFromEuler(tmpE.set(0, Math.atan2(tg.y, tg.x), 0));
        tmpM.compose(tmpP, tmpQ, tmpS);
        for (const leaf of tr.leafMeshes) leaf.setMatrixAt(i, tmpM);
      });
      for (const leaf of tr.leafMeshes) leaf.instanceMatrix.needsUpdate = true;
    }
    for (const { cars, meshes } of trainBatches) {
      for (const mesh of meshes) {
        mesh.visible = cars[0]!.visible;
        if (!mesh.visible) continue;
        mesh.count = cars.length;
        for (const [i, car] of cars.entries()) {
          car.updateMatrix();
          mesh.setMatrixAt(i, car.matrix);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
      }
    }
    stepTime = t;
    if (!sharedSteps) for (const esc of escalators) {
      writeSteps(esc, t);
      esc.steps.instanceMatrix.needsUpdate = true;
    }
  }
  const freezeStepPhase = typeof location !== "undefined" && new URLSearchParams(location.search).get("qaEscalatorPhase") === "0";
  function writeSteps(esc: BuiltStation["escalators"][number], t: number, offset = 0) {
    const { lo, hi, yaw, count, L3, stepLen, scale = tmpS } = (esc.steps.userData.ranges?.[esc.run.edgeId] ?? esc.steps.userData) as {
      lo: XYZ; hi: XYZ; yaw: number; count: number; L3: number; stepLen: number; scale?: THREE.Vector3;
    };
    const trim = combed.has(esc.run.edgeId) && (!kitSwap?.lod || kitSwap.lod.active.has(esc.run.edgeId)) ? stepLen / 2 : 0;
    tmpQ.setFromEuler(new THREE.Euler(0, yaw, 0, "YXZ"));
    const phase = freezeStepPhase ? 0 : (((t * esc.speed) % stepLen) + stepLen) % stepLen;
    for (let i = 0; i < count; i++) {
      let s = i * stepLen + phase;
      if (s > L3) s -= L3;
      const f = s / L3;
      tmpP.set(lo.x + (hi.x - lo.x) * f, lo.z + (hi.z - lo.z) * f - 0.03, -(lo.y + (hi.y - lo.y) * f));
      // On a kit run, a step within half a step of either comb would poke a sliver past it: hide it there.
      // Procedural runs have no comb, so hiding would open a gap at the landing instead.
      tmpM.compose(tmpP, tmpQ, s < trim || s > L3 - trim ? zeroS : scale);
      esc.steps.setMatrixAt(offset + i, tmpM);
    }
    return count;
  }
  // #1023: the low tier draws only the levels the camera can be looking into: its own level, the levels
  // directly above and below by z, and every level a stair/escalator run joins to its own. Hiding happens
  // in beforeRender and is undone in afterRender, so raycasts, the walker and overview hooks keep seeing
  // every group. The arrays are copied here because buildStation drops `layout` before the hooks run (#72).
  const levelPlan = layout.levels.map((lv) => ({ floorId: lv.floorId, z: lv.z })).sort((a, b) => a.z - b.z);
  const runEnds = layout.runs.map((r) => ({ a: r.a.z, b: r.b.z }));
  const levelCamera = new THREE.Vector3();
  let hiddenLevels: { group: THREE.Group; visible: boolean }[] = [];
  const restoreLevels = () => {
    for (const h of hiddenLevels) h.group.visible = h.visible;
    hiddenLevels = [];
  };
  /** Floor ids to draw for a camera at this root-local height, or null to draw them all (overview/street). */
  const visibleLevelIds = (cameraY: number): Set<string> | null => {
    const top = levelPlan[levelPlan.length - 1]!;
    if (cameraY > top.z + 3) return null;
    // The camera's level is the highest one at or below the camera (0.5 m of eye-height slack); below the
    // lowest level it is the lowest itself.
    let ownIndex = 0;
    for (const [i, lv] of levelPlan.entries()) if (lv.z <= cameraY + 0.5) ownIndex = i;
    const own = levelPlan[ownIndex]!;
    const ids = new Set<string>();
    for (let i = Math.max(0, ownIndex - 1); i <= Math.min(levelPlan.length - 1, ownIndex + 1); i++) ids.add(levelPlan[i]!.floorId);
    // A run (stairs or escalator) joined to the camera's level keeps its other end visible through the opening.
    const join = (z: number) => {
      for (const lv of levelPlan) if (Math.abs(lv.z - z) <= 0.3) ids.add(lv.floorId);
    };
    for (const run of runEnds) {
      if (Math.abs(run.a - own.z) <= 0.3) join(run.b);
      if (Math.abs(run.b - own.z) <= 0.3) join(run.a);
    }
    return ids;
  };
  const hideUnseenLevels = (camera: THREE.Camera) => {
    restoreLevels(); // a frame whose afterRender never ran must not leak into this one
    const ids = visibleLevelIds(root.worldToLocal(camera.getWorldPosition(levelCamera)).y);
    if (!ids) return;
    for (const [floorId, group] of levelGroups) {
      if (ids.has(floorId)) continue;
      hiddenLevels.push({ group, visible: group.visible });
      group.visible = false;
    }
  };

  let prepareSteps: BuiltStation["beforeRender"];
  if (sharedSteps) {
    const frustum = new THREE.Frustum(), projection = new THREE.Matrix4(), worldBox = new THREE.Box3();
    // Populate the initial pose for scene digests; subsequent low-tier animation happens per view.
    for (const esc of escalators) writeSteps(esc, 0, sharedSteps.userData.ranges[esc.run.edgeId].offset);
    let packedFrame = -1;
    // The mesh's own onBeforeRender stays empty: packing runs from the scene hook (installLowTierSteps),
    // before the upload, and the frame stamp keeps a second call in the same renderer frame a no-op.
    prepareSteps = (renderer, camera) => {
      const frame = renderer?.info?.render?.frame;
      if (frame !== undefined) {
        if (frame === packedFrame) return;
        packedFrame = frame;
      }
      frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      let packed = 0;
      for (const esc of escalators) {
        worldBox.copy(sharedSteps.userData.ranges[esc.run.edgeId].bounds).applyMatrix4(sharedSteps.matrixWorld);
        if (frustum.intersectsBox(worldBox)) packed += writeSteps(esc, stepTime, packed);
      }
      sharedSteps.count = packed;
      sharedSteps.instanceMatrix.needsUpdate = true;
      hideUnseenLevels(camera);
    };
  }
  update(0, 0);

  // W2 surface hook: context adds obstacles only; existing pads remain the walk limit.
  // The street layer and its walls ask for the same polygon derivations; compute each once (see surface-layout.ts).
  const seed = opts.useBakedSurface === false ? null : surfaceSeed(bakedSurface, surfaceJson as SurfaceData, layout, bundle, plan);
  const { surface, surfaceBarriers } = withSurfaceMemo(() => ({
    surface: buildSurface(surfaceJson as SurfaceData, layout, { ...opts, bundle, exitLook: opts.exitLook ?? opts.previewLook?.opening }),
    surfaceBarriers: surfaceWalls(layout, bundle, surfaceJson as SurfaceData, opts.previewNext),
  }), seed);
  surface.root.userData.bakedSurface = seed !== null; // observable by tests: was the baked table used?
  root.add(surface.root);
  propWalls.push(...surfaceBarriers);
  world.addWalls(surfaceBarriers);
  trimSurfaceCeilingFixtures(root, [mat.light, mat.lightHousing]); // remove only floating street ceiling strips
  for (const child of root.children) if (child instanceof THREE.Mesh && child.material === mat.sidewalk) child.visible = false; // replace uncut legacy pad boxes
  for (const lv of layout.levels.filter((l) => Math.abs(l.z) < 0.1)) for (const child of levelGroups.get(lv.floorId)?.children ?? []) if (child instanceof THREE.Mesh && (child.name === "walkable" || child.material === mat.ceiling)) child.visible = false; // cut street ground and original canopies replace generic top-level caps
  track(surface);
  disposeRetiredGeometries(root, disposables);

  let shaftRequested = false;
  let disposed = false;
  const built: BuiltStation = {
    root,
    layout,
    world,
    propWalls,
    escalators,
    signs,
    identityBoards,
    mountWayfindingSigns,
    levelGroups,
    update(dt, t) { update(dt, t); surface.update(dt, t); },
    ...(prepareSteps ? { beforeRender: prepareSteps, afterRender: restoreLevels } : {}),
    ...(loadShaft ? {
      approach(position: THREE.Vector3) {
        // Give the download a head start before the existing 24 m visibility range.
        if (shaftRequested || !escalatorLooks.some(({ bounds }) => bounds.distanceToPoint(position) < 36)) return;
        shaftRequested = true;
        void loadShaft().then((shaft) => {
          if (disposed) { shaft.dispose(); return; }
          track(shaft);
          const skirts = new Set<THREE.MeshStandardMaterial>();
          shaft.root.traverse((object) => {
            if (!(object instanceof THREE.Mesh)) return;
            for (const material of [object.material].flat()) {
              if (material.name === "gteki_escalator_skirt") skirts.add(material);
            }
          });
          for (const skirt of skirts) interior!.shadeShaft(skirt, "skirt");
          for (const { model } of escalatorLooks) {
            const clone = shaft.root.clone();
            model.name = clone.name;
            model.userData = clone.userData;
            model.add(...clone.children.slice());
          }
        });
      },
    } : {}),
    setViewer(position) {
      surface.setViewer(position);
      kitSwap?.lod?.update(position);
      if (escalatorLooks.length) {
        viewerPoint.set(position.x, position.z, -position.y);
        for (const { model, bounds } of escalatorLooks) model.visible = bounds.distanceToPoint(viewerPoint) < 24;
      }
    },
    trainStatus,
    trainAudio,
    ...(interior ? { interior } : {}),
    ...(kitSwap ? { kitSwap } : {}),
    dispose() {
      disposed = true;
      for (const d of disposables) d.dispose();
      root.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) o.dispose(); // frees instance buffers
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
    },
  };
  // The closures above (update, dispose, onBeforeRender hooks) share this function's scope for as long as
  // the scene lives, and they never read the layout or the fare protection again. Without this, a running
  // scene kept ~9 MB of build-time polygons reachable through them (#72). `built.layout` still holds it
  // for callers that want it (the lane app, tests); the shared explorer's scene drops `built`.
  layout = undefined as never;
  protection = undefined as never;
  roomFill = undefined as never;
  markScene("build-geometry");
  return built;
}

/**
 * Install the station's low-tier step packing as `scene`'s onBeforeRender hook, so the shared
 * `escalator-steps:all` batch is packed before Three.js uploads its instance matrices, and its
 * companion `afterRender` as onAfterRender, which restores the level groups that frame hid (#1023).
 * The explorer reaches the same hooks through `StationScene.beforeRender` / `.afterRender`
 * (stations/shinjuku/gteki/scene.ts); the standalone Shinjuku app calls this one. Returns false on the
 * high tier, whose meshes have nothing to pack per view.
 */
export function installLowTierSteps(scene: THREE.Scene, built: BuiltStation): boolean {
  const prepare = built.beforeRender;
  if (!prepare) return false;
  scene.onBeforeRender = (renderer, _scene, camera) => prepare(renderer, camera);
  const restore = built.afterRender;
  if (restore) scene.onAfterRender = () => restore();
  return true;
}

/** #744: one draw per material for a level's static plain meshes. Meshes merge only with meshes
 * that share their name and material object, so `walkable` floors never join a render-only or
 * platform batch. Instanced meshes, animated hooks (`onBeforeRender`), portal instance copies and
 * nested or transformed children stay alone. */
function mergeStaticLevelMeshes(root: THREE.Group, levelName: string, track: <T extends { dispose(): void }>(x: T) => T) {
  const group = root.children.find((g) => g.name === levelName);
  if (!group) return;
  const batches = new Map<string, THREE.Mesh[]>();
  for (const child of group.children) {
    if (!(child instanceof THREE.Mesh) || child instanceof THREE.InstancedMesh) continue;
    if (child.children.length || child.userData.portalInstanceCopy || child.userData.kitLod) continue;
    if (child.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) continue;
    const material = Array.isArray(child.material) ? child.material[0]! : child.material;
    const key = `${child.name}|${material.uuid}`;
    const list = batches.get(key) ?? [];
    list.push(child);
    batches.set(key, list);
  }
  for (const meshes of batches.values()) {
    if (meshes.length < 2) continue;
    const first = meshes[0]!;
    const geo = merged(meshes.map((m) => m.geometry));
    if (!geo) continue;
    const mesh = new THREE.Mesh(track(geo), first.material);
    mesh.name = first.name;
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    mesh.renderOrder = first.renderOrder;
    mesh.userData = first.userData;
    for (const m of meshes) m.removeFromParent();
    group.add(mesh);
  }
}

/** Merge static trim; instanced train finishes, gate leaves and fixtures stay independent. */
function mergeRootFinishes(root: THREE.Group, materials: [THREE.Material, string][], track: <T extends { dispose(): void }>(x: T) => T, includeLevelTrim = false) {
  root.updateMatrixWorld(true);
  for (const [material, name] of materials) {
    const meshes: THREE.Mesh[] = [];
    root.traverse((o) => {
      if (o instanceof THREE.Mesh && !(o instanceof THREE.InstancedMesh) && !o.userData.kitLod && o.material === material &&
        (includeLevelTrim || o.parent === root)) meshes.push(o);
    });
    if (meshes.length < 2) continue;
    const geos = meshes.map((m) => m.geometry.clone().applyMatrix4(m.matrixWorld));
    const mesh = new THREE.Mesh(track(merged(geos)!), material);
    const portal = meshes.find((m) => m.name === "elevator-portal:finish");
    mesh.name = name;
    if (portal) mesh.userData = portal.userData; // the lift portals' metadata rides on the batch that holds them
    for (const m of meshes) m.removeFromParent();
    root.add(mesh);
  }
}

/**
 * Original lift door finishes mounted on existing full-height collision walls. Nearby source
 * nodes can describe opposite ends of the same lift landing, so they share a portal. This is
 * a visual affordance for the existing interaction, not a claim about measured equipment.
 */
function buildElevatorPortals(
  bundle: StationBundle, layout: Layout, root: THREE.Group,
  mat: { wall: THREE.Material; steel: THREE.Material; darkSteel: THREE.Material; gateOk: THREE.Material; accent: THREE.Material },
  track: <T extends { dispose(): void }>(x: T) => T,
  ledger: PlaceholderLedger | null = null,
): LiftAnchor[] {
  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const portals: { nodeIds: string[]; center: XYZ; a: XY; b: XY }[] = [];
  const anchors: LiftAnchor[] = [];
  const nodes = bundle.nodes.filter((n) => n.kind === "elevator" && (layout.nodeZ.get(n.id) ?? 0) < -0.5);
  const groups: (typeof nodes)[] = [];
  for (const n of nodes) {
    const z = layout.nodeZ.get(n.id)!;
    const group = groups.find(([a]) => Math.abs(layout.nodeZ.get(a!.id)! - z) < 0.1 && stableHypot(a!.position.x - n.position.x, a!.position.y - n.position.y) < 1.9);
    if (group) group.push(n); else groups.push([n]);
  }
  for (const group of groups) {
    const z = layout.nodeZ.get(group[0]!.id)!;
    const cabNode = group.find((n) => bundle.edges.filter((e) => e.from === n.id || e.to === n.id).every((e) => e.mode === "elevator"));
    const c = cabNode?.position ?? { x: group.reduce((s, n) => s + n.position.x, 0) / group.length, y: group.reduce((s, n) => s + n.position.y, 0) / group.length };
    const lv = layout.levels.reduce((a, b) => Math.abs(a.z - z) < Math.abs(b.z - z) ? a : b);
    // Prefer the wall beyond an approaching walk edge. Lift-only source nodes have no
    // walk direction; north is a stable decorative orientation, never route information.
    let approach: XY = { x: 0, y: 1 };
    const hasCabNode = !!cabNode;
    const incident = hasCabNode ? undefined : bundle.edges.find((e) => e.mode !== "elevator" && group.some((n) => n.id === e.from || n.id === e.to));
    if (incident) {
      const other = bundle.nodes.find((n) => n.id === (group.some((n) => n.id === incident.from) ? incident.to : incident.from))!;
      const d = { x: c.x - other.position.x, y: c.y - other.position.y }, length = stableHypot(d.x, d.y);
      if (length > 0.1) approach = { x: d.x / length, y: d.y / length };
    }
    const candidates = lv.walls.flatMap((w) => {
      const dx = w.b.x - w.a.x, dy = w.b.y - w.a.y, length = stableHypot(dx, dy);
      if (w.finish === "fascia" || w.zMin > z + 0.02 || w.zMax < z + 2.5 || length < 1.95) return [];
      const t = Math.max(0.98 / length, Math.min(1 - 0.98 / length, ((c.x - w.a.x) * dx + (c.y - w.a.y) * dy) / (length * length)));
      const p = { x: w.a.x + dx * t, y: w.a.y + dy * t };
      const distance = stableHypot(p.x - c.x, p.y - c.y);
      if (distance > 5.5 || distance < 0.4) return [];
      const toward = ((p.x - c.x) * approach.x + (p.y - c.y) * approach.y) / distance;
      return [{ w, p, distance, score: distance + (1 - toward) * 2.3, u: { x: dx / length, y: dy / length } }];
    }).sort((a, b) => a.score - b.score);
    let selected = candidates[0];
    // A cab-only node sits inside a tiny CAD equipment footprint. Give that generic lift
    // surround a legible front wall in the added landing sleeve, if all graph sweeps allow it.
    // The same wall is inserted in layout, so the lane and shared explorer both collide with it.
    if (hasCabNode) {
      const u = { x: -approach.y, y: approach.x };
      const p = { x: c.x + approach.x * 2.65 + u.x * 0.65, y: c.y + approach.y * 2.65 + u.y * 0.65 };
      const w: WallSeg = { a: { x: p.x - u.x * 1.03, y: p.y - u.y * 1.03 }, b: { x: p.x + u.x * 1.03, y: p.y + u.y * 1.03 }, zMin: z - 0.05, zMax: lv.ceilingZ, kind: "elevator", side: 1 };
      const nodeById = new Map(bundle.nodes.map((n) => [n.id, n]));
      const blocked = bundle.edges.some((e) => {
        const a = nodeById.get(e.from)!, b = nodeById.get(e.to)!;
        const za = layout.nodeZ.get(a.id)!, zb = layout.nodeZ.get(b.id)!;
        const points = e.geometry?.length ? e.geometry : [a.position, b.position];
        const lengths = points.slice(1).map((q, i) => stableHypot(q.x - points[i]!.x, q.y - points[i]!.y));
        const total = lengths.reduce((s, v) => s + v, 0);
        let acc = 0;
        return points.slice(1).some((q, i) => {
          const a = points[i]!, length = lengths[i]!, count = Math.max(1, Math.ceil(stableHypot(length, zb - za) / 0.2));
          const start = acc; acc += length;
          for (let k = 0; k <= count; k++) {
            const t = k / count, height = za + (zb - za) * (total ? (start + length * t) / total : t);
            if (height + 1.8 < w.zMin || height + 0.2 > w.zMax) continue;
            const x = a.x + (q.x - a.x) * t, y = a.y + (q.y - a.y) * t;
            const along = Math.max(-1.03, Math.min(1.03, (x - p.x) * u.x + (y - p.y) * u.y));
            if (stableHypot(x - p.x - u.x * along, y - p.y - u.y * along) < 0.65) return true;
          }
          return false;
        });
      });
      const onLanding = [w.a, p, w.b].every((q) => [...lv.slabs, ...layout.pads].some((s) => Math.abs(s.z - z) < 0.1 && pointInRings(q, s.rings)));
      if (!blocked && onLanding && w.zMax >= z + 2.6) {
        lv.walls.push(w);
        const group = root.children.find((g) => g.name === `level-${lv.label}`)!;
        const target = group.children.find((o): o is THREE.Mesh => o instanceof THREE.Mesh && o.material === mat.wall);
        const geo = wallQuad(w.a, w.b, w.zMin, w.zMax);
        if (target) target.geometry = track(merged([target.geometry.clone(), geo])!);
        else group.add(new THREE.Mesh(track(geo), mat.wall));
        selected = { w, p, u, score: 0, distance: 2.65 };
      }
    }
    if (!selected) continue;
    const { w, p, u } = selected;
    const sign = (c.x - p.x) * -u.y + (c.y - p.y) * u.x > 0 ? 1 : -1;
    const normal = { x: -u.y * sign, y: u.x * sign };
    const yaw = Math.atan2(u.y, u.x);
    const box = (x: number, height: number, width: number, h: number, depth: number, m: THREE.Material, inset = 0.025) => {
      const g = new THREE.BoxGeometry(width, h, depth).rotateY(yaw);
      g.translate(p.x + u.x * x + normal.x * inset, z + height, -(p.y + u.y * x + normal.y * inset));
      const list = buckets.get(m) ?? [];
      list.push(ledger ? ledger.tag("lift-portals", String(portals.length), g) : g);
      buckets.set(m, list);
    };
    // Recess, paired door leaves, narrow joints, brushed surround, sill and call plate.
    box(0, 1.14, 1.52, 2.28, 0.025, mat.darkSteel, 0.014);
    for (const s of [-1, 1]) {
      box(s * 0.355, 1.09, 0.694, 2.14, 0.018, mat.steel);
      box(s * 0.775, 1.14, 0.09, 2.28, 0.035, mat.steel);
      box(s * 0.68, 1.1, 0.009, 2.1, 0.02, mat.darkSteel, 0.039);
    }
    box(0, 2.3, 1.64, 0.1, 0.04, mat.steel);
    box(0, 0.025, 1.62, 0.05, 0.055, mat.darkSteel);
    box(0.91, 1.08, 0.13, 0.34, 0.035, mat.steel);
    box(0.91, 1.13, 0.055, 0.055, 0.045, mat.darkSteel);
    box(0.91, 1.03, 0.045, 0.045, 0.05, mat.gateOk);
    box(0, 2.43, 0.4, 0.12, 0.035, mat.darkSteel);
    // Abstract two-bar status indicator: no invented floor number/direction/status claim.
    for (const x of [-0.045, 0.045]) box(x, 2.43, 0.022, 0.05, 0.045, mat.gateOk);
    box(0, 2.58, 1.64, 0.045, 0.025, mat.accent);
    anchors.push({ role: "lift", key: String(portals.length), nodeIds: group.map((n) => n.id), wallPoint: { x: p.x, y: p.y }, z, u: { x: u.x, y: u.y }, normal, floorId: lv.floorId });
    portals.push({ nodeIds: group.map((n) => n.id), center: { ...p, z }, a: w.a, b: w.b });
  }
  for (const [material, geos] of buckets) {
    const mesh = new THREE.Mesh(track(merged(geos)!), material);
    mesh.name = "elevator-portal:finish";
    mesh.userData.portals = portals;
    root.add(mesh);
    ledger?.bind("lift-portals", mesh, geos);
  }
  return anchors;
}

/**
 * A small procedural occlusion atlas gives the existing ambient/IBL light a fixture-shaped
 * falloff. It changes no topology, adds no passes or lights, and preserves the floor maps.
 */
function bakeFloorLightPools(
  layout: Layout, root: THREE.Group, materials: THREE.MeshStandardMaterial[],
  track: <T extends { dispose(): void }>(x: T) => T,
) {
  const levels = layout.levels;
  const cell = 512, cols = 3, rows = Math.ceil(levels.length / cols);
  const canvas = document.createElement("canvas");
  canvas.width = cols * cell;
  canvas.height = rows * cell;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const { min, max } = layout.bounds;
  const dx = max.x - min.x + 8, dy = max.y - min.y + 8;
  const uv = (p: XY) => ({ x: (p.x - min.x + 4) / dx, y: (p.y - min.y + 4) / dy });
  const pools: XYZ[] = [];
  root.traverse((o) => {
    if (!(o instanceof THREE.InstancedMesh) || !o.name.startsWith("linear-light:")) return;
    pools.push(...o.userData.floorPools);
  });
  for (const [i, lv] of levels.entries()) {
    const ox = (i % cols) * cell, oy = Math.floor(i / cols) * cell;
    ctx.save();
    ctx.beginPath(); ctx.rect(ox, oy, cell, cell); ctx.clip();
    ctx.fillStyle = lv.z >= -0.5 ? "#ffffff" : "#696969";
    ctx.fillRect(ox, oy, cell, cell);
    for (const p of [...pools, ...layout.gates.map((g) => g.center)]) {
      if (Math.abs(p.z - lv.z) > 2.4) continue;
      const point = uv(p);
      // Metric ellipse compensates for the atlas aspect ratio. Soft pools overlap along
      // linear fixture runs, with a deliberately darker passage between their ends.
      ctx.save();
      ctx.translate(ox + point.x * cell, oy + (1 - point.y) * cell);
      ctx.scale(cell / dx, cell / dy);
      const gradient = ctx.createRadialGradient(0, 0, 0.2, 0, 0, 3.6);
      gradient.addColorStop(0, "rgba(255,255,255,0.92)");
      gradient.addColorStop(0.35, "rgba(245,245,245,0.7)");
      gradient.addColorStop(1, "rgba(225,225,225,0)");
      ctx.fillStyle = gradient; ctx.fillRect(-3.6, -3.6, 7.2, 7.2); ctx.restore();
    }
    ctx.restore();
  }
  const atlas = track(new THREE.CanvasTexture(canvas));
  atlas.channel = 1; atlas.anisotropy = 4;
  for (const m of materials) { m.aoMap = atlas; m.aoMapIntensity = 1; }
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || !materials.includes(o.material as THREE.MeshStandardMaterial)) return;
    const p = o.geometry.attributes.position!;
    const coords = new Float32Array(p.count * 2);
    for (let j = 0; j < p.count; j++) {
      const z = p.getY(j);
      let i = 0;
      for (let k = 1; k < levels.length; k++) if (Math.abs(levels[k]!.z - z) < Math.abs(levels[i]!.z - z)) i = k;
      const point = uv({ x: p.getX(j), y: -p.getZ(j) });
      coords[j * 2] = ((i % cols) + Math.max(0.002, Math.min(0.998, point.x))) / cols;
      coords[j * 2 + 1] = (rows - 1 - Math.floor(i / cols) + Math.max(0.002, Math.min(0.998, point.y))) / rows;
    }
    o.geometry.setAttribute("uv1", new THREE.BufferAttribute(coords, 2));
  });
}

/** Instanced linear luminaires follow both the corridor axes and the roof pitch of each run. */
function buildUndergroundLighting(
  bundle: StationBundle,
  layout: Layout,
  groups: Map<string, THREE.Group>,
  root: THREE.Group,
  track: <T extends { dispose(): void }>(x: T) => T,
  extraRoofs: Soffit[] = [],
  emitters?: UndergroundEmitter[],
  postFxPreview = false,
) {
  type Fixture = { a: XYZ; b: XYZ; ground: XYZ; upright: boolean; edgeId: string; sample: number; roof: Omit<Soffit, "kind"> };
  const batches = new Map<string, Fixture[]>();
  const nodes = new Map(bundle.nodes.map((n) => [n.id, n]));
  const bounded = <T extends Omit<Soffit, "kind">>(roof: T) => {
    const min = { x: Infinity, y: Infinity }, max = { x: -Infinity, y: -Infinity };
    for (const { x, y } of roof.rings[0] ?? []) {
      min.x = Math.min(min.x, x); min.y = Math.min(min.y, y);
      max.x = Math.max(max.x, x); max.y = Math.max(max.y, y);
    }
    return { roof, min, max };
  };
  const roofs = [...layout.levels.flatMap((lv) => lv.ceilings.map((s) => ({ ...s, floorId: lv.floorId }))),
    ...layout.soffits.filter((s) => !/^shaft-(roof|invert|collar):/.test(s.spaceId)), ...layout.shaftFinishes, ...extraRoofs].map(bounded);
  const shafts = stairShaftGroups(layout.runs);
  const sharedRoofs = (layout.shaftCeilingPreview?.roofs ?? []).map((roof) => ({
    ...bounded(roof),
    edges: new Set(shafts[Number(roof.spaceId.split(":")[1])]?.map((run) => run.edgeId)),
  }));
  const runEdges = new Set(layout.runs.map((r) => r.edgeId));
  const ceilingAt = (p: XYZ, edgeId?: string, floorId?: string): { z: number; floorId: string; roof: Omit<Soffit, "kind">; shared?: Soffit } | null => {
    let best: { z: number; floorId: string; roof: Omit<Soffit, "kind">; shared?: Soffit } | null = null;
    for (const { roof: s, min, max, edges } of sharedRoofs) {
      if (p.x < min.x || p.x > max.x || p.y < min.y || p.y > max.y) continue;
      if (!edges.has(edgeId!) && (runEdges.has(edgeId!) || s.floorId !== floorId)) continue;
      const z = soffitHeight(s, p);
      if (z < p.z + 2.5 || z > p.z + 5.2 || (best && best.z <= z) || !pointInRings(p, s.rings)) continue;
      best = { z, floorId: s.floorId, roof: s, shared: s };
    }
    if (best) return best;
    // Shared landing soffits can span floor labels; geometry and physical clearance own them.
    for (const { roof: s, min, max } of roofs) {
      if (p.x < min.x || p.x > max.x || p.y < min.y || p.y > max.y) continue;
      const z = soffitHeight(s, p);
      if (z < p.z + 2.5 || z > p.z + 5.2 || (best && best.z <= z) || !pointInRings(p, s.rings)) continue;
      best = { z, floorId: s.floorId, roof: s };
    }
    return best;
  };
  const seen = new Set<string>();
  const placed: { a: XYZ; b: XYZ; corners: XY[]; minX: number; maxX: number; minY: number; maxY: number }[] = [];
  for (const e of bundle.edges) {
    if (e.mode === "elevator") continue;
    const a = nodes.get(e.from)!, b = nodes.get(e.to)!;
    const za = layout.nodeZ.get(a.id) ?? 0, zb = layout.nodeZ.get(b.id) ?? 0;
    if (Math.min(za, zb) >= -0.5) continue;
    const length = stableHypot(b.position.x - a.position.x, b.position.y - a.position.y);
    const count = Math.floor(length / 3.2);
    for (let i = 0; i < count; i++) {
      const t0 = (i + 0.18) / count, t1 = (i + 0.82) / count;
      const at = (t: number): XYZ => ({ x: a.position.x + (b.position.x - a.position.x) * t, y: a.position.y + (b.position.y - a.position.y) * t, z: za + (zb - za) * t });
      const p = at(t0), q = at(t1), m = at((t0 + t1) / 2);
      const rm = ceilingAt(m, e.id, a.floorId);
      let p2 = p, q2 = q, upright = false;
      if (rm?.shared && (rm.shared.slope?.x || rm.shared.slope?.y)) {
        upright = true;
        const { x: ux, y: uy } = rm.shared.slope!;
        const n = stableHypot(ux, uy);
        let half = stableHypot(q.x - p.x, q.y - p.y) / 2;
        // Fit the rotated strip inside its roof instead of losing a boundary fixture.
        for (const ring of rm.shared.rings) for (let j = 0; j < ring.length; j++) {
          const a = ring[j]!, b = ring[(j + 1) % ring.length]!;
          const dx = b.x - a.x, dy = b.y - a.y, cross = ux / n * dy - uy / n * dx;
          if (Math.abs(cross) < 1e-9) continue;
          const t = ((a.x - m.x) * dy - (a.y - m.y) * dx) / cross;
          const s = ((a.x - m.x) * uy / n - (a.y - m.y) * ux / n) / cross;
          if (s >= 0 && s <= 1) half = Math.min(half, Math.abs(t) / 1.04 - 0.001);
        }
        if (half <= 0) continue;
        p2 = { x: m.x - ux / n * half, y: m.y - uy / n * half, z: m.z };
        q2 = { x: m.x + ux / n * half, y: m.y + uy / n * half, z: m.z };
        if (!pointInRings(p2, rm.shared.rings) || !pointInRings(q2, rm.shared.rings)) continue;
      }
      // Rotation changes XY along a sloping walkway: project each endpoint onto its source edge.
      const surfaceZ = (p: XY) => {
        const dx = b.position.x - a.position.x, dy = b.position.y - a.position.y;
        const t = ((p.x - a.position.x) * dx + (p.y - a.position.y) * dy) / (dx * dx + dy * dy);
        return za + (zb - za) * t;
      };
      const rp = ceilingAt({ ...p2, z: surfaceZ(p2) }, e.id, a.floorId);
      const rq = ceilingAt({ ...q2, z: surfaceZ(q2) }, e.id, a.floorId);
      if (!rp || !rq || !rm || Math.abs(rm.z - (rp.z + rq.z) / 2) > 0.15) continue;
      // Undirected duplicate links must not double the fixtures.
      const key = `${m.x.toFixed(1)},${m.y.toFixed(1)},${rm.z.toFixed(1)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const candidate = { a: { ...p2, z: rp.z - 0.065 }, b: { ...q2, z: rq.z - 0.065 } };
      const corners = (f: { a: XYZ; b: XYZ }) => {
        const dx = f.b.x - f.a.x, dy = f.b.y - f.a.y, len = stableHypot(dx, dy);
        const ux = dx / len, uy = dy / len, cx = (f.a.x + f.b.x) / 2, cy = (f.a.y + f.b.y) / 2;
        return [-1, 1].flatMap((along) => [-1, 1].map((side) => ({
          x: cx + along * dx * 0.52 - side * uy * 0.15,
          y: cy + along * dy * 0.52 + side * ux * 0.15,
        })));
      };
      const ca = corners(candidate);
      const minX = Math.min(...ca.map(p => p.x)), maxX = Math.max(...ca.map(p => p.x));
      const minY = Math.min(...ca.map(p => p.y)), maxY = Math.max(...ca.map(p => p.y));
      const overlaps = (other: (typeof placed)[number]) => {
        if (maxX < other.minX || minX > other.maxX || maxY < other.minY || minY > other.maxY
          || Math.abs((candidate.a.z + candidate.b.z - other.a.z - other.b.z) / 2) >= 0.5) return false;
        return [candidate, other].every((f) => {
          const dx = f.b.x - f.a.x, dy = f.b.y - f.a.y;
          return [[dx, dy], [-dy, dx]].every(([x, y]) => {
            const pa = ca.map((p) => p.x * x! + p.y * y!), pb = other.corners.map((p) => p.x * x! + p.y * y!);
            return Math.max(...pa) > Math.min(...pb) && Math.max(...pb) > Math.min(...pa);
          });
        });
      };
      if (placed.some(overlaps)) continue;
      placed.push({ ...candidate, corners: ca, minX, maxX, minY, maxY });
      const fixtures = batches.get(rm.floorId) ?? [];
      fixtures.push({ ...candidate, ground: m, upright, edgeId: e.id, sample: i, roof: rm.roof });
      batches.set(rm.floorId, fixtures);
    }
  }
  const fixtures = [...batches].flatMap(([floorId, entries]) => {
    const lv = layout.levels.find((l) => l.floorId === floorId)!;
    const color = new THREE.Color(emitters
      ? (lv.label === "B6" ? "#f6f4ee" : "#f8f0e2")
      : lv.label === "B1" || lv.label === "B5" ? "#fff0d3" : "#e7f4ff").multiplyScalar(emitters ? .99 : 1.05);
    return entries.map((entry) => ({ ...entry, color }));
  });
  if (emitters) for (const { a, b, ground } of fixtures) emitters.push({ a, b, ground, strength: 1 });
  if (fixtures.length) {
    const strip = new THREE.BoxGeometry(0.16, 0.035, 1);
    const casing = new THREE.BoxGeometry(0.25, 0.045, 1.04).translate(0, 0.035, 0);
    for (const [geo, color] of [[strip, new THREE.Color("#ffffff")], [casing, new THREE.Color(emitters ? "#81837e" : "#454b48")]] as const) {
      const colors = new Float32Array(geo.attributes.position!.count * 3);
      for (let i = 0; i < colors.length; i += 3) { colors[i] = color.r; colors[i + 1] = color.g; colors[i + 2] = color.b; }
      geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    }
    // One repeatable luminaire (recessed painted casing + HDR diffuser), one draw. Both
    // vertex colour and instance colour survive so levels keep their warm/cool variation.
    const box = track(mergeGeometries([strip, casing], false)!);
    strip.dispose();
    casing.dispose();
    const material = track(new THREE.MeshBasicMaterial({ color: "#ffffff", vertexColors: true }));
    // The painted casing shares the diffuser's draw. Its vertex colour stays below the emitter cutoff.
    if (postFxPreview) markPostFxEmitter(material, "step(0.35, luminance(diffuseColor.rgb))");
    const strips = new THREE.InstancedMesh(box, material, fixtures.length);
    strips.name = "linear-light:underground";
    strips.userData.floorPools = fixtures.map((f) => f.ground);
    strips.userData.mounts = fixtures.map(({ edgeId, sample, roof }) => ({ edgeId, sample, roof,
      section: layout.shaftCeilingPreview?.roofs.findIndex((s) => s === roof) ?? -1 }));
    const matrix = new THREE.Matrix4(), rotation = new THREE.Quaternion(), center = new THREE.Vector3(), scale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0), xAxis = new THREE.Vector3(), yAxis = new THREE.Vector3(), zAxis = new THREE.Vector3();
    for (const [i, f] of fixtures.entries()) {
      const a = v3(f.a), b = v3(f.b), d = b.clone().sub(a);
      zAxis.copy(d).normalize();
      xAxis.crossVectors(up, zAxis);
      if (!f.upright || xAxis.lengthSq() < 1e-12) {
        rotation.setFromUnitVectors(new THREE.Vector3(0, 0, 1), zAxis);
      } else {
        // Keep the casing above the diffuser, including strips running toward -Z.
        xAxis.normalize();
        yAxis.crossVectors(zAxis, xAxis);
        rotation.setFromRotationMatrix(matrix.makeBasis(xAxis, yAxis, zAxis));
      }
      center.copy(a).add(b).multiplyScalar(0.5);
      scale.set(1, 1, d.length());
      matrix.compose(center, rotation, scale);
      strips.setMatrixAt(i, matrix);
      strips.setColorAt(i, f.color);
    }
    strips.computeBoundingSphere();
    root.add(strips);
  }

  // Bounded, non-shadowing local fill: three gate clusters plus one head/hall anchor per
  // underground level. Most of the perceived illumination remains emissive fixtures + IBL.
  const anchors: XYZ[] = [];
  for (const g of layout.gates) {
    if (g.center.z >= -0.5 || anchors.some((p) => Math.abs(p.z - g.center.z) < 1 && stableHypot(p.x - g.center.x, p.y - g.center.y) < 12)) continue;
    anchors.push(g.center);
  }
  // The guided-walk escalator bank gets one over its upper landing, 2 m past the head, where the soffit fixtures alone
  // leave the arrival flat (vertical-gap expansion item 3). A bank is the runs whose heads lie within 8 m on one level.
  // Only that bank: with the cap of 8, a head on every level would push out the hall fills of other corridors.
  const runLength = (r: (typeof layout.runs)[number]) => stableHypot(r.b.x - r.a.x, r.b.y - r.a.y);
  const banks: { head: XYZ; runs: number; length: number; guided: boolean }[] = [];
  for (const r of layout.runs.filter((r) => r.mode === "escalator")) {
    const [lo, hi] = r.a.z <= r.b.z ? [r.a, r.b] : [r.b, r.a];
    const len = runLength(r);
    if (hi.z >= -0.5 || len < 1e-6) continue;
    const head = { x: hi.x + ((hi.x - lo.x) / len) * 2, y: hi.y + ((hi.y - lo.y) / len) * 2, z: hi.z };
    const bank = banks.find((b) => Math.abs(b.head.z - head.z) < 0.3 && stableHypot(b.head.x - head.x, b.head.y - head.y) < 8);
    const guided = GUIDED_WALK_EDGES.has(r.edgeId);
    if (bank) { bank.runs++; bank.guided ||= guided; if (len > bank.length) Object.assign(bank, { head, length: len }); }
    else banks.push({ head, runs: 1, length: len, guided });
  }
  const heads: XYZ[] = [];
  for (const b of banks.filter((b) => b.guided).sort((x, y) => y.runs - x.runs || y.length - x.length)) {
    if (heads.some((p) => Math.abs(p.z - b.head.z) < 0.3)) continue;
    if (!anchors.some((p) => Math.abs(p.z - b.head.z) < 1 && stableHypot(p.x - b.head.x, p.y - b.head.y) < 8)) heads.push(b.head);
  }
  anchors.push(...heads);
  for (const lv of layout.levels.filter((l) => l.z < -0.5)) {
    const candidates = bundle.nodes.filter((n) => n.floorId === lv.floorId && n.inOut === "inside" && n.kind !== "elevator" && Math.abs((layout.nodeZ.get(n.id) ?? 0) - lv.z) < 0.1);
    const junctions = candidates.filter((n) => bundle.edges.filter((e) => e.from === n.id || e.to === n.id).length >= 3);
    const sameLevel = anchors.filter((p) => Math.abs(p.z - lv.z) < 0.3);
    const score = (n: (typeof candidates)[number]) => sameLevel.length ? Math.min(...sameLevel.map((p) => stableHypot(p.x - n.position.x, p.y - n.position.y))) : 0;
    const n = (junctions.length ? junctions : candidates).sort((a, b) => score(b) - score(a))[0];
    if (n) anchors.push({ ...n.position, z: lv.z });
  }
  // An anchor with no ceiling over it gets no light, so it does not take one of the 8.
  for (const [p, roof] of anchors.flatMap((p) => { const roof = ceilingAt(p, undefined, layout.levels.reduce((a, b) => Math.abs(a.z - p.z) < Math.abs(b.z - p.z) ? a : b).floorId); return roof ? [[p, roof] as const] : []; }).slice(0, 8)) {
    const lv = layout.levels.find((l) => l.floorId === roof.floorId)!;
    const light = new THREE.PointLight(emitters ? "#fff5e6" : lv.label === "B1" || lv.label === "B5" ? "#fff0dc" : "#e0efff", emitters ? 3.0 : 3.5, 12, 2);
    light.position.copy(v3({ ...p, z: roof.z - 0.22 }));
    light.castShadow = false;
    groups.get(lv.floorId)!.add(light);
    track(light);
  }
  return fixtures;
}

/** Escalators on the guided walk (the Golden Slice m1–m3 bank): their bank gets its level's head fill light. */
const GUIDED_WALK_EDGES = new Set(["e:e1fa653048b94a5695777d1063b34417"]);

/** Distance along ray (origin o, unit dir d) to segment ab, or null. */
function raySeg(o: XY, d: XY, a: XY, b: XY): number | null {
  const ex = b.x - a.x;
  const ey = b.y - a.y;
  const den = d.x * ey - d.y * ex;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((a.x - o.x) * ey - (a.y - o.y) * ex) / den;
  const s = ((a.x - o.x) * d.y - (a.y - o.y) * d.x) / den;
  return t > 0.05 && s >= 0 && s <= 1 ? t : null;
}

// ---------------------------------------------------------------- signs
function buildSigns(bundle: StationBundle, layout: Layout, world: WalkWorld, root: THREE.Group, track: <T extends { dispose(): void }>(x: T) => T, quality: BuildOptions["quality"], postFxPreview: boolean): Pick<BuiltStation, "signs" | "identityBoards" | "mountWayfindingSigns"> {
  const router = createRouter(bundle);
  const nodeById = new Map(bundle.nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const e of bundle.edges) {
    adj.set(e.from, [...(adj.get(e.from) ?? []), e.to]);
    adj.set(e.to, [...(adj.get(e.to) ?? []), e.from]);
  }
  const exits = bundle.pois.filter((p) => p.category === "exit").flatMap((p) => p.connectorNodeIds);
  const platform = bundle.pois.find((p) => p.category === "platform")?.connectorNodeIds ?? [];
  const gates = bundle.pois.filter((p) => p.category === "ticket_gate").flatMap((p) => p.connectorNodeIds);
  const elevs = bundle.edges.filter((e) => e.mode === "elevator").flatMap((e) => [e.from, e.to]);

  const out: THREE.Object3D[] = [];
  const caseGeos: THREE.BufferGeometry[] = [], rodGeos: THREE.BufferGeometry[] = [];
  const mounts: { center: XYZ; axis: XY; caseTop: number; ceilingZ: number; upperFloorZ: number }[] = [];
  const placed: XYZ[] = [];
  type FaceDraft = { floorId: string; center: XYZ; facing: XY; lines: Parameters<typeof signTexture>[0]; group: THREE.Group };
  const faceDrafts: FaceDraft[] = [];
  const candidates = bundle.nodes.filter((n) => (adj.get(n.id)?.length ?? 0) >= 3 && n.inOut === "inside" && n.kind !== "elevator");
  // prefer nodes with more connections
  candidates.sort((a, b) => (adj.get(b.id)!.length - adj.get(a.id)!.length) || a.id.localeCompare(b.id));
  for (const n of candidates) {
    const z = layout.nodeZ.get(n.id) ?? 0;
    const lv = layout.levels.find((l) => Math.abs(l.z - z) < 0.3);
    if (!lv) continue;
    if (placed.some((p) => Math.abs(p.z - z) < 1 && stableHypot(p.x - n.position.x, p.y - n.position.y) < 14)) continue;
    // main corridor axis = longest incident walk edge
    const inc = bundle.edges.filter((e) => (e.from === n.id || e.to === n.id) && (e.mode === "walk" || e.mode === "gate"));
    if (!inc.length) continue;
    let axis = { x: 1, y: 0 };
    let best = -1;
    for (const e of inc) {
      const o = nodeById.get(e.from === n.id ? e.to : e.from)!.position;
      const L = stableHypot(o.x - n.position.x, o.y - n.position.y);
      if (L > best) (best = L), (axis = { x: (o.x - n.position.x) / L, y: (o.y - n.position.y) / L });
    }
    const isPaid = inc.some((e) => e.paid === true);
    type Row = { target: string[]; icon: SignIcon; ja: string; en: string; tone: "exit" | "dark" | "line" };
    const rows: Row[] = [];
    if (exits.length) rows.push({ target: exits, icon: "exit", ja: "出口", en: "Exit", tone: "exit" });
    if (isPaid && platform.length) rows.push({ target: platform, icon: "train", ja: "大江戸線 のりば", en: "Oedo Line Platform", tone: "line" });
    if (!isPaid && gates.length) rows.push({ target: gates, icon: "gate", ja: "改札", en: "Ticket Gates", tone: "dark" });
    if (elevs.length && rows.length < 3) rows.push({ target: elevs, icon: "elevator", ja: "エレベーター", en: "Elevator", tone: "dark" });
    const dirs = rows.map((r) => {
      const res = router.route(n.id, r.target, { fare: "ticketed", stepFree: false });
      if (!res.ok) return null;
      // initial direction of the route: towards the first route node ≥ 2 m along it (a chord across
      // later turns would point the wrong way at the sign)
      let acc = 0;
      let p = n.position;
      let prev = n.position;
      for (const id of res.nodeIds.slice(1)) {
        const q = nodeById.get(id)!.position;
        acc += stableHypot(q.x - prev.x, q.y - prev.y);
        prev = q;
        p = q;
        if (acc >= 2) break;
      }
      const d = { x: p.x - n.position.x, y: p.y - n.position.y };
      const L = stableHypot(d.x, d.y);
      return L < 0.5 ? null : { x: d.x / L, y: d.y / L };
    });
    const valid = rows.map((r, i) => ({ r, d: dirs[i] })).filter((x) => x.d);
    if (!valid.length) continue;
    const makeFace = (facing: XY) =>
      valid.map(({ r, d }) => {
        const cross = facing.x * d!.y - facing.y * d!.x;
        const dot = facing.x * d!.x + facing.y * d!.y;
        const ang = Math.atan2(cross, dot); // + = left
        const arrow = Math.abs(ang) < 0.6 ? "up" : Math.abs(ang) > 2.5 ? "down" : ang > 0 ? (ang < 1.2 ? "upLeft" : "left") : ang > -1.2 ? "upRight" : "right";
        return { arrow: arrow as "up", icon: r.icon, ja: r.ja, en: r.en, tone: r.tone };
      });
    const group = new THREE.Group();
    group.name = `sign:${n.id}`;
    const center = { x: n.position.x, y: n.position.y, z: lv.ceilingZ - 0.55 };
    group.position.set(center.x, center.z, -center.y);
    for (const facing of [axis, { x: -axis.x, y: -axis.y }]) {
      faceDrafts.push({ floorId: lv.floorId, center: { x: center.x + facing.x * 0.04, y: center.y + facing.y * 0.04, z: center.z }, facing, lines: makeFace({ x: -facing.x, y: -facing.y }), group });
    }
    const caseHeight = (1.9 / 8) * valid.length + 0.06;
    const box = new THREE.BoxGeometry(1.96, caseHeight, 0.07);
    box.rotateY(Math.atan2(axis.y, axis.x) + Math.PI / 2).translate(center.x, center.z, -center.y);
    caseGeos.push(box);
    const upperFloorZ = layout.levels[layout.levels.indexOf(lv) - 1]?.z ?? Infinity;
    mounts.push({ center, axis, caseTop: center.z + caseHeight / 2, ceilingZ: lv.ceilingZ, upperFloorZ });
    for (const s of [-0.7, 0.7]) {
      const rod = new THREE.CylinderGeometry(0.012, 0.012, 0.55, 6);
      const off = { x: -axis.y * s, y: axis.x * s };
      rod.translate(center.x + off.x, center.z + 0.45, -(center.y + off.y));
      rodGeos.push(rod);
    }
    group.userData = { gteki_role: "sign", faces: [], signHalfWidthX: -axis.y * 0.95, signHalfWidthZ: -axis.x * 0.95, signHalfHeight: (1.9 / 8) * valid.length / 2, nodeId: n.id, generated: "GTEki wayfinding from verified graph (not operator signage)" };
    root.add(group);
    out.push(group);
    placed.push({ x: n.position.x, y: n.position.y, z });
  }

  // Preserve each signTexture drawing, but copy the temporary source canvases into
  // shared atlas pages so all static faces on a page share one draw call. Faces
  // are only two triangles each, so their shared bounds cost less than extra level draws.
  const atlasPages = new Map<string, { texture: THREE.CanvasTexture; material: THREE.MeshStandardMaterial; rects: { u0: number; v0: number; u1: number; v1: number }[] }[]>();
  const faceBuckets = new Map<string, THREE.BufferGeometry[]>();
  const cols = 3, cellW = 1040, margin = 8, pageCapacity = 30;
  const pageW = cols * cellW;
  // Phones (quality "low") get atlas pixels halved on both axes: every shelf, cell and gutter coordinate is
  // scaled by the same factor, and the UV rects are derived in full-resolution space, so the layout is
  // identical and only the sampling is blurrier. High quality keeps the full 3120 px pages (#276).
  const atlasScale = quality === "high" ? 1 : 0.5;
  const byLevel = new Map<string, FaceDraft[]>();
  byLevel.set("station", faceDrafts);
  for (const [floorId, faces] of byLevel) {
    const pages = atlasPages.get(floorId) ?? [];
    for (let pageStart = 0; pageStart < faces.length; pageStart += pageCapacity) {
      const pageFaces = faces.slice(pageStart, pageStart + pageCapacity);
      const pageRows = Math.ceil(pageFaces.length / cols);
      // Preserve full-resolution sign pixels, packing each shelf to its tallest face.
      // Most signs have fewer than three rows; fixed 400 px cells retained large empty canvases.
      const rowHeights = Array.from({ length: pageRows }, (_, row) => Math.max(...pageFaces.slice(row * cols, (row + 1) * cols).map((face) => face.lines.length * SIGN_ROW_HEIGHT + margin * 2)));
      const rowStarts = rowHeights.map((_, row) => rowHeights.slice(0, row).reduce((sum, h) => sum + h, 0));
      const pageH = rowHeights.reduce((sum, h) => sum + h, 0);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(pageW * atlasScale);
      canvas.height = Math.round(pageH * atlasScale);
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      // Draw in full-resolution coordinates; the canvas and the rects stay proportional at either scale.
      if (atlasScale !== 1) ctx.scale(atlasScale, atlasScale);
      const rects: { u0: number; v0: number; u1: number; v1: number }[] = [];
      const pageIndex = pages.length;
      for (const [slot, face] of pageFaces.entries()) {
        const source = signTexture(face.lines);
        const sourceCanvas = source.texture.image as HTMLCanvasElement;
        const sw = sourceCanvas.width, sh = sourceCanvas.height;
        const x = (slot % cols) * cellW + margin;
        const y = rowStarts[Math.floor(slot / cols)]! + margin;
        ctx.drawImage(sourceCanvas, x, y);
        // Extend edge texels into the gutter to keep linear filtering and mipmaps
        // from sampling the neighboring sign when a face is viewed at an angle.
        ctx.drawImage(sourceCanvas, 0, 0, 1, sh, x - margin, y, margin, sh);
        ctx.drawImage(sourceCanvas, sw - 1, 0, 1, sh, x + sw, y, margin, sh);
        ctx.drawImage(sourceCanvas, 0, 0, sw, 1, x, y - margin, sw, margin);
        ctx.drawImage(sourceCanvas, 0, sh - 1, sw, 1, x, y + sh, sw, margin);
        for (const [sx, sy, dx, dy] of [
          [0, 0, x - margin, y - margin], [sw - 1, 0, x + sw, y - margin],
          [0, sh - 1, x - margin, y + sh], [sw - 1, sh - 1, x + sw, y + sh],
        ]) ctx.drawImage(sourceCanvas, sx!, sy!, 1, 1, dx!, dy!, margin, margin);

        const rect = { u0: x / pageW, u1: (x + sw) / pageW, v0: 1 - (y + sh) / pageH, v1: 1 - y / pageH };
        rects.push(rect);
        const geometry = new THREE.PlaneGeometry(1.9, 1.9 / source.aspect);
        const uv = geometry.getAttribute("uv");
        for (let i = 0; i < uv.count; i++) {
          const u = uv.getX(i), v = uv.getY(i);
          uv.setXY(i, rect.u0 + u * (rect.u1 - rect.u0), rect.v0 + v * (rect.v1 - rect.v0));
        }
        const plane = new THREE.Object3D();
        plane.position.copy(v3(face.center));
        plane.lookAt(v3({ x: face.center.x + face.facing.x, y: face.center.y + face.facing.y, z: face.center.z }));
        plane.updateMatrix();
        geometry.applyMatrix4(plane.matrix);
        const position = geometry.getAttribute("position");
        face.group.userData.faces.push({ id: face.group.userData.nodeId, corners: Array.from({ length: position.count }, (_, i) => [position.getX(i), position.getY(i), position.getZ(i)]) });
        const key = `${floorId}:${pageIndex}`;
        faceBuckets.set(key, [...(faceBuckets.get(key) ?? []), geometry]);
        source.texture.dispose();
        sourceCanvas.width = 0;
        sourceCanvas.height = 0;
      }
      const texture = track(new THREE.CanvasTexture(canvas));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
      const material = track(new THREE.MeshStandardMaterial({ map: texture, emissiveMap: texture, emissive: "#ffffff", emissiveIntensity: 0.2, roughness: 0.5 }));
      if (postFxPreview) {
        markPostFxEmitter(material, "clamp(2.5 * luminance(totalEmissiveRadiance), 0.0, 0.5)");
      }
      pages.push({ texture, material, rects });
    }
    atlasPages.set(floorId, pages);
  }
  for (const [floorId, pages] of atlasPages) for (const [pageIndex, page] of pages.entries()) {
    const key = `${floorId}:${pageIndex}`;
    const geo = merged(faceBuckets.get(key) ?? []);
    if (!geo) continue;
    const mesh = new THREE.Mesh(track(geo), page.material);
    mesh.name = `sign-faces:${floorId}:${pageIndex}`;
    mesh.userData.atlasRects = page.rects;
    mesh.userData.faceCount = page.rects.length;
    root.add(mesh);
  }
  const identityBoards = buildIdentityBoards(bundle, layout, world, root, track, quality);
  const cases = merged(caseGeos);
  if (cases) {
    const mesh = new THREE.Mesh(track(cases), track(new THREE.MeshStandardMaterial({ color: "#2b2d30", roughness: 0.4, metalness: 0.4 })));
    mesh.name = "sign-cases";
    root.add(mesh);
  }
  const rodMaterial = track(new THREE.MeshStandardMaterial({ color: "#888888", roughness: 0.4, metalness: 0.8 }));
  const rods = merged(rodGeos);
  if (rods) root.add(new THREE.Mesh(track(rods), rodMaterial));

  const mountWayfindingSigns = () => {
    const batch = root.children.find((o) => o instanceof THREE.Mesh && o.material === rodMaterial);
    if (!batch) return;
    const supports: THREE.Mesh[] = [];
    root.updateMatrixWorld(true);
    root.traverseVisible((o) => {
      if (o instanceof THREE.Mesh && !Array.isArray(o.material) && o.material.visible &&
          ["mat.ceiling", "mat.escTruss", "mat.stair"].includes(o.material.name)) supports.push(o);
    });
    const ray = new THREE.Raycaster();
    ray.ray.direction.set(0, 1, 0);
    const ceilingAt = (bottom: THREE.Vector3, upperFloorZ: number) => {
      ray.ray.origin.copy(bottom);
      ray.far = upperFloorZ - bottom.y;
      return ray.intersectObjects(supports, false).find((hit) => hit.face!.normal.y < 0)?.point.y;
    };
    const geometry: THREE.BufferGeometry[] = [];
    for (const { center, axis, caseTop, ceilingZ, upperFloorZ } of mounts) {
      for (const side of [-0.7, 0.7]) {
        const bottom = v3({ x: center.x - axis.y * side, y: center.y + axis.x * side, z: caseTop });
        let top = ceilingAt(bottom, upperFloorZ);
        if (top === undefined) {
          // Move inward at an opening before falling back to the level's authored ceiling datum.
          bottom.x += axis.y * side / 2;
          bottom.z += axis.x * side / 2;
          top = ceilingAt(bottom, upperFloorZ) ?? ceilingZ;
        }
        geometry.push(cylAlong(bottom, bottom.clone().setY(top), 0.012, 6));
      }
    }
    batch.removeFromParent();
    root.add(new THREE.Mesh(track(merged(geometry)!), rodMaterial));
  };
  // keep centroid helper referenced for tree-shaking clarity
  void centroid;
  return { signs: out, identityBoards, mountWayfindingSigns };
}
