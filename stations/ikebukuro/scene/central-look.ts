import type * as THREE from "three";
import type { SceneContext } from "@gteki/scene-api";
import type { HeroZone } from "@gteki/scene-api/hero-zones";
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

// Shipped fixture grid and K2 ceiling reservations (#1840, central-kit-placements.json).
const alongX = Math.cos(Math.PI / 9), alongY = -Math.sin(Math.PI / 9);
const along = (x: number, y: number) => alongX * x + alongY * y;
const across = (x: number, y: number) => alongX * y - alongY * x;
const pitch = 2.4, rowPitch = 3, halfTroffer = .6;
const coveSlots = [
  [-34, 19, 30.69], [-30, 19, 30.69], [-24, 19, 30.255], [-23, 19, 30.255],
  [-22, 19, 30.255], [-21, 20, 30.50], [-15, 19, 30.50], [-13, 19, 30.50],
  [-11, 19, 30.50], [-9, 19, 30.50], [-7, 19, 30.50], [-3, 18, 30.255],
  [-1, 18, 30.255], [0, 17, 30.50], [1, 17, 30.50], [3, 17, 30.539],
];
const k2Bands = [
  // Centre, facing and span from K2's adjusted C1 and surveyed C2 mounts.
  [-56.20, 80.15, -.9648, .2631, 4.81],
  [-27.64, 73.793, .9138, -.4061, 4.87],
];

function arrangeTroffers(
  THREE: typeof import("three"),
  roles: ReadonlyMap<string, readonly THREE.Mesh[]>,
  floors: FloorIndex,
  signs: readonly SignLayout[],
  addEmitter: (a: StationLookEmitter["a"], b: StationLookEmitter["b"], strength: number) => void,
) {
  const bandBounds = ([x, y, nx, ny, width]: readonly number[]) => {
    const hw = width! / 2 + .1, hd = .16;
    return {
      u: along(x!, y!), v: across(x!, y!),
      du: hw * Math.abs(along(-ny!, nx!)) + hd * Math.abs(along(nx!, ny!)),
      dv: hw * Math.abs(across(-ny!, nx!)) + hd * Math.abs(across(nx!, ny!)),
    };
  };
  const reservedBands = k2Bands.map(bandBounds);
  const allBands = [...reservedBands, ...signs.filter(({ position }) => inside(position)).map(
    ({ position, facing, widthM }) => bandBounds([position.x, position.y, facing.x, facing.y, widthM]))];
  const obstructed = (a: number, b: number, v: number, bands: typeof allBands) =>
    bands.some(box => a < box.u + box.du && b > box.u - box.du && Math.abs(v - box.v) < box.dv + .075);
  const ceilings = [...(roles.get("ceiling") ?? [])];
  const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 1, 0), 0, .18);
  const p = new THREE.Vector3();
  for (const { geometry, matrixWorld } of roles.get("light_fixtures") ?? []) {
    const position = geometry.attributes.position!, index = geometry.index!;
    const inverse = matrixWorld.clone().invert();
    const color = new Float32Array(position.count * 3).fill(1);
    const drawIndices: number[] = [];
    const fixtures = new Map<number, { u: number; v: number; z: number; i: number; j: number; hidden: boolean }>();
    const rows = new Map<string, number>();
    const key = (i: number, j: number) => `${i},${j}`;
    for (let offset = 0; offset < index.count; offset += 36) {
      // Twelve indexed triangles per shipped 1.2 m box. Opposite corners give its centre.
      const box = new THREE.Box3();
      for (let k = offset; k < offset + 36; k++) {
        box.expandByPoint(p.fromBufferAttribute(position, index.getX(k)).applyMatrix4(matrixWorld));
      }
      box.getCenter(p);
      const x = p.x, y = -p.z, z = p.y;
      if (!inside({ x, y, z }) || !(Math.abs(floors.below(x, -y, z) - FLOOR_Z) < .2)) continue;
      const u = along(x, y), v = across(x, y);
      const i = Math.round(u / pitch), j = Math.round(v / rowPitch);
      const hidden = coveSlots.some(([ci, cj, ceiling]) => ci === i && cj === j && Math.abs(z - (ceiling! - .05)) < .035) ||
        obstructed(u - halfTroffer, u + halfTroffer, v, reservedBands);
      fixtures.set(offset, { u, v, z, i, j, hidden });
      rows.set(key(i, j), offset);
    }
    for (let offset = 0; offset < index.count; offset += 36) {
      const lamp = fixtures.get(offset);
      if (!lamp?.hidden) for (let k = offset; k < offset + 36; k++) drawIndices.push(index.getX(k));
      if (!lamp) continue;
      const { u, v, z, i, j, hidden } = lamp;
      const extension = (side: -1 | 1) => {
        const next = fixtures.get(rows.get(key(i + side, j))!);
        if (hidden || !next || next.hidden || Math.abs(z - next.z) > .025) return 0;
        const from = u + side * halfTroffer, to = next.u - side * halfTroffer;
        if (obstructed(Math.min(from, to), Math.max(from, to), v, allBands)) return 0;
        for (const t of [.25, .5, .75]) {
          const s = from + t * (to - from);
          ray.ray.origin.set(alongX * s - alongY * v, z - .10, -(alongY * s + alongX * v));
          const hit = ray.intersectObjects(ceilings, false)[0];
          if (!hit || Math.abs(hit.point.y - (z + .05)) > .035) return 0;
        }
        return (Math.abs(next.u - u) - .02) / 2 - halfTroffer;
      };
      const left = extension(-1), right = extension(1);
      const end = (s: number) => ({ x: alongX * s - alongY * v, y: alongY * s + alongX * v, z: z - .02 });
      // Keep the bake's pool at reserved cove slots. The runner ends at the edge of the reservation.
      addEmitter(end(u - halfTroffer - left), end(u + halfTroffer + right), .85);
      if (hidden) continue;
      for (const vert of new Set(drawIndices.slice(-36))) {
        p.fromBufferAttribute(position, vert).applyMatrix4(matrixWorld);
        const delta = along(p.x, -p.z) < u ? -left : right;
        p.x += alongX * delta;
        p.z -= alongY * delta;
        p.applyMatrix4(inverse);
        position.setXYZ(vert, p.x, p.y, p.z);
        color.set([1, .86 / .97, .72 / .92], vert * 3);
      }
    }
    geometry.setIndex(drawIndices);
    geometry.setAttribute("color", new THREE.BufferAttribute(color, 3));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    position.needsUpdate = true;
  }
}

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
  arrangeTroffers(THREE, roles, floors, signs, addEmitter);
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

type CentralProjection = { origin: [number, number]; span: [number, number]; axis: [number, number]; inset: number };

export function applyCentralLook(
  ctx: SceneContext, root: THREE.Group, byRole: Record<string, THREE.Material>, field: ReturnType<typeof buildCentralLook>,
): HeroZone {
  const T = ctx.THREE;
  const cycles = {
    centralBaked: { value: false },
    centralAtlas: { value: null as THREE.Texture | null },
    centralChart: { value: new T.Vector4() },
    centralAxis: { value: new T.Vector2() },
    centralInset: { value: 0 },
  };
  const floorAtlasGLSL = `
uniform bool centralBaked;
uniform sampler2D centralAtlas;
uniform vec4 centralChart;
uniform float centralInset;
varying vec2 vCentralChart;
vec3 gtCentralBake(vec3 light, vec3 albedo) {
  vec2 edge = min(vCentralChart, centralChart.zw - vCentralChart);
  float weight = smoothstep(0.0, 4.0, min(edge.x, edge.y))
    * (1.0 - smoothstep(.20, .54, abs(vWP.y - ${FLOOR_Z})));
  if (weight > 0.0) {
    vec2 local = vCentralChart / centralChart.zw;
    vec2 uv = centralInset + vec2(local.x, 1.0 - local.y) * (1.0 - 2.0 * centralInset);
    vec3 baked = texture2D(centralAtlas, uv).rgb;
    light += weight * (1.30 * albedo * baked - .29 * light);
  }
  return light;
}`;
  byRole.light_fixtures!.vertexColors = true;
  for (const role of ["floor", "wall", "barriers", "ceiling"]) {
    const material = byRole[role]!;
    const patchLit = material.onBeforeCompile, cacheKey = material.customProgramCacheKey();
    material.customProgramCacheKey = () => `${cacheKey}-central-look`;
    material.onBeforeCompile = (shader, renderer) => {
      patchLit.call(material, shader, renderer);
      shader.uniforms.centralLamps = { value: field.lamps };
      shader.uniforms.jointField = { value: field.joints };
      shader.uniforms.centralBase = { value: field.base };
      shader.uniforms.centralScale = { value: field.scale };
      if (role === "floor") {
        Object.assign(shader.uniforms, cycles);
        shader.vertexShader = shader.vertexShader
          .replace("varying vec3 vWP;", `varying vec3 vWP;
uniform vec4 centralChart;
uniform vec2 centralAxis;
varying vec2 vCentralChart;`)
          .replace("vWP = gtW;", `vWP = gtW;
vec2 enu = vec2(gtW.x, -gtW.z);
vCentralChart = vec2(dot(enu, centralAxis), dot(enu, vec2(-centralAxis.y, centralAxis.x))) - centralChart.xy;`);
      }
      shader.fragmentShader = shader.fragmentShader
        .replace("varying vec3 vWP;", `varying vec3 vWP;
uniform highp sampler3D centralLamps;
uniform highp sampler3D jointField;
uniform vec3 centralBase, centralScale;
// Renderer (east, up, -north) to ENU at the station's original elevation.
vec3 gtCentralUVW() {
  return (vec3(vWP.x, -vWP.z, vWP.y) - centralBase) * centralScale;
}
float gtCentralBlend() {
  vec3 uvw = gtCentralUVW();
  vec2 edge = min(uvw.xy, 1.0 - uvw.xy) / centralScale.xy;
  return step(0.0, uvw.z) * step(uvw.z, 1.0) * smoothstep(0.0, 1.25, min(edge.x, edge.y));
}
${wallCreaseGLSL(grid.spacing, grid.edgeReach)}
${role === "floor" ? floorAtlasGLSL : ""}`)
        .replace("#include <map_fragment>", `#include <map_fragment>
${role === "floor" ? "diffuseColor.rgb *= mix(vec3(1.0), vec3(1.13, 1.04, .88), gtCentralBlend());" :
    role === "ceiling" ? "diffuseColor.rgb *= mix(vec3(1.0), vec3(1.20, 1.09, .91), gtCentralBlend());" : ""}`)
        .replace("#include <opaque_fragment>", `
float gtBlend = gtCentralBlend();
if (gtBlend > 0.0) {
  vec3 uvw = gtCentralUVW();
  float gtPool = texture(centralLamps, uvw).r;
  // Linear fixture-white tint from the bake's 4000 K emitter.
  vec3 gtFill = (${role === "ceiling" ? ".36 + .16 * gtPool" : role === "wall" ? ".19 + .38 * gtPool" :
    role === "floor" ? ".075 + .34 * gtPool" : ".20 * gtPool"}) * vec3(1.0, .86, .72) * diffuseColor.rgb;
  float gtCrease = ${role === "ceiling" ? "0.0" : role === "floor" ? "wallCrease(uvw)" :
    "wallCrease(uvw) * vFloorOk * vVert * (1.0 - smoothstep(.025, .26, abs(vPanelUv.y)))"};
  outgoingLight += gtBlend * (gtFill - .59 * gtCrease * (outgoingLight + gtFill));
}
${role === "floor" ? "if (centralBaked) outgoingLight = gtCentralBake(outgoingLight, diffuseColor.rgb);" : ""}
#include <opaque_fragment>`);
    };
  }
  return {
    approachBounds: new T.Box3(new T.Vector3(-77, 27.15, -103), new T.Vector3(50, 30.55, -29)),
    async load() {
      const [{ scene }, lightMap] = await Promise.all([
        ctx.loadGlb("assets/hero-zones/central-b1/gteki_ikebukuro_central_b1.glb"),
        ctx.loadTexture("assets/hero-zones/central-b1/central-b1-lightmap.jpg", { flipY: false }),
      ]);
      const { origin, span, axis, inset } = scene.children[0]!.userData.projection as CentralProjection;
      return {
        mount() {
          cycles.centralChart.value.set(...origin, ...span);
          cycles.centralAxis.value.set(...axis);
          cycles.centralInset.value = inset;
          cycles.centralAtlas.value = lightMap;
          cycles.centralBaked.value = true;
          root.userData.centralB1Cycles = true;
        },
        dispose() { lightMap.dispose(); },
      };
    },
  };
}
