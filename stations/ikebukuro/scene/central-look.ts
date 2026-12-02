import type * as THREE from "three";
import { buildStationLookFields, wallCreaseGLSL, type StationLookEmitter, type StationLookSegment } from "../../shared/station-look-v2.ts";
import type { FloorIndex } from "./geomattrs.ts";
import { SLEEVE_MARGIN_M, type Column } from "./kit_columns.ts";
import type { SignLayout } from "./signs.ts";

// ENU metres, with Ikebukuro's absolute B1 elevation (Tokyo Peil).
const FLOOR_Z = 27.91;
const min = { x: -64, y: 58, z: FLOOR_Z - .15 };
const max = { x: -9, y: 92, z: 31.5 };
const grid = { min, max, spacing: .25, heightStep: .25, reach: 3.0, edgeReach: .5 };
const inside = ({ x, y, z }: { x: number; y: number; z: number }) =>
  x >= min.x && x <= max.x && y >= min.y && y <= max.y && z >= min.z && z <= max.z;

export function buildCentralLook(
  THREE: typeof import("three"),
  roles: ReadonlyMap<string, readonly THREE.Mesh[]>,
  floors: FloorIndex,
  signs: readonly SignLayout[],
  columns: readonly Column[],
) {
  const emitters: StationLookEmitter[] = [];
  const walls: StationLookSegment[] = [];
  const v = new THREE.Vector3();
  const vertex = (mesh: THREE.Mesh, i: number) => {
    v.fromBufferAttribute(mesh.geometry.attributes.position!, mesh.geometry.index?.getX(i) ?? i).applyMatrix4(mesh.matrixWorld);
    // The shipped glTF is renderer XYZ; the field is east, north, elevation.
    return { x: v.x, y: -v.z, z: v.y };
  };
  const addEmitter = (a: StationLookEmitter["a"], b: StationLookEmitter["b"], strength: number) => {
    const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, z = (a.z + b.z) / 2;
    if (!inside({ x, y, z })) return;
    const floor = floors.below(x, -y, z);
    if (Math.abs(floor - FLOOR_Z) < .2) emitters.push({ a, b, strength, ground: { x, y, z: floor } });
  };
  for (const mesh of roles.get("light_fixtures") ?? []) {
    // Each bake fixture is a box exported in order as twelve triangles. Average the two
    // underside corners at each end of the troffer, whose long axis runs east–west.
    for (let i = 0; i < mesh.geometry.index!.count; i += 36) {
      const corners = new Map<string, ReturnType<typeof vertex>>();
      for (let j = i; j < i + 36; j++) {
        const p = vertex(mesh, j);
        corners.set(`${p.x},${p.y},${p.z}`, p);
      }
      const bottom = [...corners.values()].sort((a, b) => a.z - b.z).slice(0, 4).sort((a, b) => a.x - b.x);
      const centre = (a: (typeof bottom)[number], b: (typeof bottom)[number]) =>
        ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
      addEmitter(centre(bottom[0]!, bottom[1]!), centre(bottom[2]!, bottom[3]!), .85);
    }
  }
  for (const { position: { x, y, z }, facing, widthM } of signs) {
    const dx = -facing.y * widthM / 2, dy = facing.x * widthM / 2;
    addEmitter({ x: x - dx, y: y - dy, z }, { x: x + dx, y: y + dy, z }, .16);
  }

  // Slice real wall faces just above the floor. A horizontal intersection follows
  // the wall's run through both halves of a quad, without tracing triangle diagonals.
  const slice = FLOOR_Z + .05;
  const addContact = (a: StationLookSegment["a"], b: StationLookSegment["b"]) =>
    walls.push({ a, b, zMin: FLOOR_Z, zMax: FLOOR_Z + .2 });
  for (const role of ["wall", "barriers"]) {
    for (const mesh of roles.get(role) ?? []) {
      const position = mesh.geometry.attributes.position!;
      const count = mesh.geometry.index?.count ?? position.count;
      for (let i = 0; i < count; i += 3) {
        const tri = [vertex(mesh, i), vertex(mesh, i + 1), vertex(mesh, i + 2)];
        if (tri.every(p => p.z > slice) || tri.every(p => p.z <= slice)) continue;
        if (tri.every(p => p.x < min.x) || tri.every(p => p.x > max.x) ||
            tri.every(p => p.y < min.y) || tri.every(p => p.y > max.y)) continue;
        const [a, b] = tri.flatMap((p, j) => {
          const q = tri[(j + 1) % 3]!;
          if ((p.z <= slice) === (q.z <= slice)) return [];
          const t = (slice - p.z) / (q.z - p.z);
          return [{ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }];
        });
        addContact(a!, b!);
      }
    }
  }
  // Kit sleeves extend past the shell, so their contact also follows the
  // measured section plus the sleeve margin, including the rounded columns.
  for (const c of columns) {
    const [x, y] = c.centre;
    if (!c.kit || !inside({ x, y, z: c.base_z })) continue;
    const round = c.shape === "round";
    const w = (c.diameter ?? c.width) / 2 + SLEEVE_MARGIN_M;
    const d = (c.diameter ?? c.depth) / 2 + SLEEVE_MARGIN_M;
    const yaw = c.rotation_deg * Math.PI / 180, cos = Math.cos(yaw), sin = Math.sin(yaw);
    const outline = round ? Array.from({ length: 16 }, (_, i) => {
      const angle = i * Math.PI / 8;
      return [w * Math.cos(angle), d * Math.sin(angle)];
    }) : [[-w, -d], [w, -d], [w, d], [-w, d]];
    const points = outline.map(([u, v]) => ({ x: x + u! * cos - v! * sin, y: y + u! * sin + v! * cos }));
    points.forEach((a, i) => addContact(a, points[(i + 1) % points.length]!));
  }
  return buildStationLookFields(emitters, walls, grid, Math.hypot);
}

export function applyCentralLook(byRole: Record<string, THREE.Material>, field: ReturnType<typeof buildCentralLook>) {
  for (const role of ["floor", "wall", "barriers"]) {
    const material = byRole[role]!;
    const patchLit = material.onBeforeCompile, cacheKey = material.customProgramCacheKey();
    material.customProgramCacheKey = () => `${cacheKey}-central-look`;
    material.onBeforeCompile = (shader, renderer) => {
      patchLit.call(material, shader, renderer);
      shader.uniforms.centralLamps = { value: field.lamps };
      shader.uniforms.jointField = { value: field.joints };
      shader.uniforms.centralBase = { value: field.base };
      shader.uniforms.centralScale = { value: field.scale };
      shader.fragmentShader = shader.fragmentShader
        .replace("varying vec3 vWP;", `varying vec3 vWP;
uniform highp sampler3D centralLamps;
uniform highp sampler3D jointField;
uniform vec3 centralBase, centralScale;
${wallCreaseGLSL(grid.spacing, grid.edgeReach)}`)
        .replace("#include <opaque_fragment>", `
// Renderer (east, up, -north) to ENU at the station's original elevation.
vec3 gtCentralUVW = (vec3(vWP.x, -vWP.z, vWP.y) - centralBase) * centralScale;
if (all(greaterThan(gtCentralUVW, vec3(0.0))) && all(lessThan(gtCentralUVW, vec3(1.0)))) {
  vec2 gtEdge = min(gtCentralUVW.xy, 1.0 - gtCentralUVW.xy) / centralScale.xy;
  float gtBlend = smoothstep(0.0, 1.25, min(gtEdge.x, gtEdge.y));
  float gtPool = texture(centralLamps, gtCentralUVW).r;
  float gtCrease = wallCrease(gtCentralUVW)${role === "floor" ? "" :
    " * vFloorOk * vVert * (1.0 - smoothstep(.025, .22, abs(vPanelUv.y)))"};
  outgoingLight += gtBlend * (.32 * gtPool * diffuseColor.rgb - .28 * gtCrease * outgoingLight);
}
#include <opaque_fragment>`);
    };
  }
}
