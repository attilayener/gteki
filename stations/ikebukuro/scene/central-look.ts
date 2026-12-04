import type * as THREE from "three";
import type { SceneContext } from "@gteki/scene-api";
import type { HeroZone } from "@gteki/scene-api/hero-zones";
import { buildStationLookFields, wallCreaseGLSL, type StationLookEmitter, type StationLookSegment } from "../../shared/station-look-v2.ts";
import type { FloorIndex } from "./geomattrs.ts";
import { SLEEVE_MARGIN_M, type Column } from "./kit_columns.ts";
import type { SignLayout } from "./signs.ts";

// Same plan axes and footprint as the Central B1 bake, at Tokyo Peil elevation.
const FLOOR_Z = 27.91;
const HAZE_COLOR = 0xb2b0ab;
const alongX = Math.cos(Math.PI / 9), alongY = -Math.sin(Math.PI / 9);
const along = (x: number, y: number) => alongX * x + alongY * y;
const across = (x: number, y: number) => alongX * y - alongY * x;
const plan = ({ x, y }: { x: number; y: number }) => ({ x: along(x, y), y: across(x, y) });
const min = { x: -92, y: 44, z: FLOOR_Z - .15 };
const max = { x: 22, y: 70, z: 31.5 };
const grid = { min, max, spacing: .25, heightStep: .25, reach: 3.0, edgeReach: .5 };
export const containsCentralFinish = ({ x, y, z }: { x: number; y: number; z: number }) => {
  const p = plan({ x, y });
  return p.x >= min.x && p.x <= max.x && p.y >= min.y && p.y <= max.y && z >= min.z && z <= max.z;
};

// Shipped fixture grid and K2 ceiling reservations (#1840, central-kit-placements.json).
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

// Two continuous surveyed soffits run 0.245 m below the surrounding Central
// ceiling. Their long western triangles need a full lift at both ends to meet
// the adjoining tile grid. Feather the separate transition at the east end.
const soffitCos = Math.cos(23.3 * Math.PI / 180), soffitSin = Math.sin(23.3 * Math.PI / 180);
function ceilingLift(x: number, y: number, z: number) {
  const u = soffitCos * x - soffitSin * y, v = soffitSin * x + soffitCos * y;
  const ramp = Math.max(0, Math.min(u, 19.095) - 3.067);
  const soffit = 30.255 + ramp * .0317 + Math.max(0, u - 19.095) * .039;
  const inStrip = u >= 19.08 ? v >= 47.99 && v < 65.81
    : (v > 53.11 && v < 54.44) || (v > 59.31 && v < 60.72);
  if (!inStrip || Math.abs(z - soffit) >= .035) return 0;
  if (u < -77.75) return 0;
  const taper = Math.max(0, Math.min(1, (20.44 - u) / 1.34));
  return taper * (.245 + ramp * .00094);
}

function alignCeiling(THREE: typeof import("three"), ceilings: readonly THREE.Mesh[], walls: readonly THREE.Mesh[]) {
  const point = new THREE.Vector3();
  for (const { geometry, matrixWorld } of ceilings) {
    // The surveyed x39 opening can leave the ceiling as a non-indexed mesh.
    const position = geometry.attributes.position!, index = geometry.index;
    const inverse = matrixWorld.clone().invert();
    const lifted = new Map<number, number>();
    const read = (id: number) => point.fromBufferAttribute(position, id).applyMatrix4(matrixWorld);
    const vertexId = (i: number) => index ? index.getX(i) : i;
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      const ids = [vertexId(i), vertexId(i + 1), vertexId(i + 2)];
      const lifts = ids.map(id => {
        read(id);
        return ceilingLift(point.x, -point.z, point.y);
      });
      if (lifts.every(lift => lift > 0)) ids.forEach((id, j) => lifted.set(id, lifts[j]!));
    }
    for (const [id, lift] of lifted) {
      read(id).y += lift;
      point.applyMatrix4(inverse);
      position.setXYZ(id, point.x, point.y, point.z);
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
  // Remove the vertical returns between the old and new heights of the soffits.
  for (const { geometry, matrixWorld } of walls) {
    const position = geometry.attributes.position!, index = geometry.index;
    const draw: number[] = [];
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      const ids = [i, i + 1, i + 2].map(j => index ? index.getX(j) : j);
      const isReturn = ids.every(id => {
        point.fromBufferAttribute(position, id).applyMatrix4(matrixWorld);
        return ceilingLift(point.x, -point.z, point.y) > 0 || ceilingLift(point.x, -point.z, point.y - .25) > 0;
      });
      if (!isReturn) draw.push(...ids);
    }
    geometry.setIndex(draw);
  }
}

function arrangeTroffers(
  THREE: typeof import("three"),
  roles: ReadonlyMap<string, readonly THREE.Mesh[]>,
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
  const allBands = [...reservedBands, ...signs.filter(({ position }) => containsCentralFinish(position)).map(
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
      if (!containsCentralFinish({ x, y, z })) continue;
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
      const lift = ceilingLift(alongX * u - alongY * v, alongY * u + alongX * v, z + .05);
      const end = (s: number) => ({ x: alongX * s - alongY * v, y: alongY * s + alongX * v, z: z + lift - .02 });
      // Keep the bake's pool at reserved cove slots. The runner ends at the edge of the reservation.
      addEmitter(end(u - halfTroffer - left), end(u + halfTroffer + right), .85);
      if (hidden) continue;
      for (const vert of new Set(drawIndices.slice(-36))) {
        p.fromBufferAttribute(position, vert).applyMatrix4(matrixWorld);
        const delta = along(p.x, -p.z) < u ? -left : right;
        p.x += alongX * delta;
        p.y += lift;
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
    if (!containsCentralFinish({ x, y, z })) return;
    const floor = floors.below(x, -y, z);
    if (floor >= min.z && floor < z) {
      emitters.push({ a: { ...plan(a), z: a.z }, b: { ...plan(b), z: b.z }, strength, ground: { ...plan({ x, y }), z: floor } });
    }
  };
  arrangeTroffers(THREE, roles, signs, addEmitter);
  alignCeiling(THREE, roles.get("ceiling")!, roles.get("wall")!);
  for (const { position: { x, y, z }, facing, widthM } of signs) {
    const dx = -facing.y * widthM / 2, dy = facing.x * widthM / 2;
    addEmitter({ x: x - dx, y: y - dy, z }, { x: x + dx, y: y + dy, z }, .16);
  }

  // Slice real wall faces just above the floor. A horizontal intersection follows
  // the wall's run through both halves of a quad, without tracing triangle diagonals.
  const aboveSlice = ({ x, y, z }: { x: number; y: number; z: number }) => {
    const u = soffitCos * x - soffitSin * y;
    // The east end's surveyed floor rises 28 mm per metre from the ramp foot.
    return z - (FLOOR_Z + .05 + .0282 * Math.max(0, u - 3.067));
  };
  const addContact = (a: StationLookSegment["a"], b: StationLookSegment["b"]) =>
    walls.push({ a: plan(a), b: plan(b), zMin: FLOOR_Z, zMax: FLOOR_Z + .45 });
  for (const role of ["wall", "barriers"]) {
    for (const mesh of roles.get(role) ?? []) {
      const position = mesh.geometry.attributes.position!;
      const count = mesh.geometry.index?.count ?? position.count;
      for (let i = 0; i < count; i += 3) {
        const tri = [vertex(mesh, i), vertex(mesh, i + 1), vertex(mesh, i + 2)];
        const heights = tri.map(aboveSlice);
        if (heights.every(z => z > 0) || heights.every(z => z <= 0)) continue;
        const [a, b] = tri.flatMap((p, j) => {
          const k = (j + 1) % 3, q = tri[k]!;
          const pz = heights[j]!, qz = heights[k]!;
          if ((pz <= 0) === (qz <= 0)) return [];
          const t = pz / (pz - qz);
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
    if (!containsCentralFinish({ x, y, z: c.base_z })) continue;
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
  return { ...buildStationLookFields(emitters, walls, grid, Math.hypot), ceilingLift };
}

type CentralProjection = { origin: [number, number]; span: [number, number]; axis: [number, number]; inset: number };

export function applyCentralLook(
  ctx: SceneContext, root: THREE.Group, byRole: Record<string, THREE.Material>, field: ReturnType<typeof buildCentralLook>,
): HeroZone {
  const T = ctx.THREE;
  const fieldCoordinates = `
const vec2 centralAxisXY = vec2(${alongX.toFixed(8)}, ${alongY.toFixed(8)});
vec3 gtCentralCoords(vec3 world) {
  vec2 enu = vec2(world.x, -world.z);
  vec2 plan = vec2(dot(enu, centralAxisXY), dot(enu, vec2(-centralAxisXY.y, centralAxisXY.x)));
  return (vec3(plan, world.y) - centralBase) * centralScale;
}`;
  const fieldMask = `
float gtCentralField(vec3 uvw) {
  vec3 top = vec3(1.0, 1.0, ${(max.z - min.z).toFixed(8)} * centralScale.z);
  vec3 inside = step(vec3(0.0), uvw) * step(uvw, top);
  return inside.x * inside.y * inside.z;
}`;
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
  const beyond = byRole.portal_beyond!;
  const patchBeyond = beyond.onBeforeCompile, beyondKey = beyond.customProgramCacheKey();
  beyond.customProgramCacheKey = () => `${beyondKey}-central-look`;
  beyond.onBeforeCompile = (shader, renderer) => {
    patchBeyond.call(beyond, shader, renderer);
    shader.uniforms.centralBase = { value: field.base };
    shader.uniforms.centralScale = { value: field.scale };
    shader.uniforms.centralHaze = { value: new T.Color(HAZE_COLOR) };
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
uniform vec3 centralBase, centralScale;
uniform vec3 centralHaze;
${fieldCoordinates}
${fieldMask}`)
      .replace("vec3 col = mix(farc * vig, near, vis);", `vec3 col = mix(farc * vig, near, vis);
        // The survey ends behind these two barriered openings, including the east return
        // just outside the finish field. Keep the virtual floor and ceiling close to the mouth.
        vec2 p = vWorldP.xz;
        bool westRoom = all(greaterThan(p, vec2(-12.71, -79.84))) && all(lessThan(p, vec2(-7.41, -77.54)));
        bool eastRoom = all(greaterThan(p, vec2(34.13, -34.71))) && all(lessThan(p, vec2(37.28, -27.43)));
        // Continue the Central materials in the simulated hall at surveyed openings.
        if (westRoom || eastRoom || gtCentralField(gtCentralCoords(vWorldP)) > 0.0) {
          vec3 tile = vec3(.46, .42, .35) * (1.0 - .11 * grout);
          vec3 ceiling = vec3(.58, .57, .55) * (1.0 - .12 * seam);
          ceiling = mix(ceiling, vec3(.86, .84, .81), lamp);
          col = mix(westRoom || eastRoom ? centralHaze : vec3(.31, .30, .285), down ? tile : ceiling, vis);
        }`);
  };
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
      }
      shader.vertexShader = shader.vertexShader
        .replace("varying vec3 vWP;", `varying vec3 vWP;
varying vec3 vCentralUVW;
uniform vec3 centralBase, centralScale;
${fieldCoordinates}
${role === "floor" ? `
uniform vec4 centralChart;
uniform vec2 centralAxis;
varying vec2 vCentralChart;` : ""}`)
        .replace("vWP = gtW;", `vWP = gtW;
vCentralUVW = gtCentralCoords(gtW);
${role === "floor" ? `vec2 chartEnu = vec2(gtW.x, -gtW.z);
vCentralChart = vec2(dot(chartEnu, centralAxis), dot(chartEnu, vec2(-centralAxis.y, centralAxis.x))) - centralChart.xy;` : ""}`);
      shader.fragmentShader = shader.fragmentShader
        .replace("varying vec3 vWP;", `varying vec3 vWP;
varying vec3 vCentralUVW;
uniform highp sampler3D centralLamps;
uniform highp sampler3D jointField;
uniform vec3 centralScale;
${fieldMask}
float gtCentralBlend() {
  vec3 uvw = vCentralUVW;
  vec2 edge = min(uvw.xy, 1.0 - uvw.xy) / centralScale.xy;
  return step(0.0, uvw.z) * step(uvw.z, 1.0) * smoothstep(0.0, 1.25, min(edge.x, edge.y));
}
${role === "ceiling" ? "" : wallCreaseGLSL(grid.spacing, grid.edgeReach, .30)}
${role === "floor" ? floorAtlasGLSL : ""}`)
        .replace("#include <map_fragment>", `#include <map_fragment>
${role === "floor" ? "diffuseColor.rgb *= mix(vec3(1.0), vec3(1.13, 1.04, .88), gtCentralBlend());" : ""}`)
        .replace("#include <opaque_fragment>", `
float gtBlend = ${role === "floor" ? "gtCentralBlend()" : "gtCentralField(vCentralUVW)"};
if (gtBlend > 0.0) {
  ${role === "ceiling" ? `// Preserve the tile texture in a neutral-white diffuse fill on both tiers.
  const vec3 luma = vec3(.2126, .7152, .0722);
  float gtEastFill = .045 * smoothstep(.62, .84, vCentralUVW.x);
  float gtWhite = dot(diffuseColor.rgb, luma) * (.87 + gtEastFill);
  outgoingLight = mix(outgoingLight, vec3(1.006, 1.0, .982) * max(dot(outgoingLight, luma), gtWhite), gtBlend);` : `
  vec3 uvw = vCentralUVW;
  float gtPool = texture(centralLamps, uvw).r;
  // Linear fixture-white tint from the bake's 4000 K emitter.
  vec3 gtFill = (${role === "wall" ? ".19 + .38 * gtPool" :
    role === "floor" ? ".075 + .34 * gtPool" : ".09 + .20 * gtPool"}) * vec3(1.0, .86, .72) * diffuseColor.rgb;
  outgoingLight += gtBlend * gtFill;
  ${role === "floor" ? "if (centralBaked) outgoingLight = gtCentralBake(outgoingLight, diffuseColor.rgb);" : ""}
  ${role === "floor" ? "" : "outgoingLight = mix(outgoingLight, vec3(.085, .054, .033), gtCentralBaseBand);"}
  float gtCrease = ${role === "floor" ? "wallCrease(uvw)" :
    "wallCrease(uvw) * vFloorOk * vVert * (1.0 - smoothstep(.025, .26, abs(vPanelUv.y)))"};
  outgoingLight *= 1.0 - gtBlend * ${role === "floor" ? ".70" : ".59"} * gtCrease;`}
}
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
      // Cover clear pixels through the south JR openings without obscuring the stairs
      // or any geometry beyond them. Draw this before the opaque station surfaces.
      const backdrop = new T.Mesh(new T.PlaneGeometry(22, 9), new T.MeshBasicMaterial({
        color: HAZE_COLOR, side: T.BackSide, toneMapped: false, fog: false, depthWrite: false,
      }));
      backdrop.name = "central-b1-jr-haze";
      backdrop.position.set(0, 32.3, -19);
      backdrop.renderOrder = -1;
      backdrop.material.allowOverride = false;
      return {
        mount() {
          cycles.centralChart.value.set(...origin, ...span);
          cycles.centralAxis.value.set(...axis);
          cycles.centralInset.value = inset;
          cycles.centralAtlas.value = lightMap;
          cycles.centralBaked.value = true;
          root.userData.centralB1Cycles = true;
          root.add(backdrop);
        },
        dispose() {
          backdrop.removeFromParent();
          backdrop.geometry.dispose();
          backdrop.material.dispose();
          lightMap.dispose();
        },
      };
    },
  };
}
