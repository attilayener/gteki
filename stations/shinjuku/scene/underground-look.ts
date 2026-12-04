import * as THREE from "three";
import { OEDO_MAGENTA } from "./palette.ts";
import { soffitHeight, stairShaftGroups, type Layout, type XY } from "./layout.ts";
import { stableHypot } from "./stable-hypot.ts";
import { buildStationLookFields, floorGlossGLSL, satinSheenGLSL, wallCreaseGLSL, type StationLookEmitter } from "../../shared/station-look-v2.ts";

export type UndergroundEmitter = StationLookEmitter;

type Surface = "floor" | "wall" | "ceiling" | "fitting" | "tread" | "pedestrian";
const floorRoughness = .35;

// The guided B3–B6 descent identifies the shared three-lane S2 enclosure.
function s2Shaft(layout: Layout) {
  const run = layout.runs.find((run) => run.edgeId === "e:ac906cd95e89401b9b11858e02f20895");
  if (!run) return;
  const section = stairShaftGroups(layout.runs).findIndex((group) => group.includes(run));
  const roof = layout.shaftCeilingPreview?.roofs.find((roof) => roof.spaceId === `pitched-shaft:${section}`);
  if (!roof) return;
  const origin = new THREE.Vector3(run.a.x, run.a.y, run.a.z);
  const axis = new THREE.Vector2(run.b.x - origin.x, run.b.y - origin.y);
  const slope = (run.b.z - origin.z) / axis.length();
  axis.normalize();
  const along = (p: XY) => (p.x - origin.x) * axis.x + (p.y - origin.y) * axis.y;
  const side = (p: XY) => (p.y - origin.y) * axis.x - (p.x - origin.x) * axis.y;
  const corners = roof.rings.flat();
  const x0 = Math.min(...corners.map(along)), x1 = Math.max(...corners.map(along));
  const y0 = Math.min(...corners.map(side)), y1 = Math.max(...corners.map(side));
  const bounds = new THREE.Vector4(x0, y0, x1 - x0, y1 - y0);
  const clearance = soffitHeight(roof, run.a) - run.a.z;
  const down = slope < 0 ? axis : axis.clone().negate();
  const upper = slope < 0 ? run.a : run.b;
  // Cast the skirt strip's warm pool onto the treads below it, clear of the cat at m5.
  const focal = new THREE.Vector3(upper.x + down.x * 9.52 + down.y * .32,
    upper.y + down.y * 9.52 - down.x * .32, upper.z - Math.abs(slope) * 9.52);
  return { origin, axis, along, side, bounds, x1, y1, slope, clearance, focal };
}

function s2Lightmap(layout: Layout, emitters: UndergroundEmitter[]) {
  const shaft = s2Shaft(layout);
  if (!shaft) return;
  const { origin, axis, along, side, bounds, x1, y1, slope, clearance } = shaft;
  const fixtures = emitters.filter(({ a, b, strength }) => {
    const x = (along(a) + along(b)) / 2, y = (side(a) + side(b)) / 2;
    const h = (a.z + b.z) / 2 - origin.z - slope * x;
    return strength === 1 && x >= bounds.x && x <= x1 &&
      y >= bounds.y && y <= y1 && Math.abs(h - clearance) < .4;
  });
  const texture = bakeInteriorLightmap(bounds, fixtures.map(({ a, b }) => ({
    x: (along(a) + along(b)) / 2, y: (side(a) + side(b)) / 2,
    halfLength: Math.abs(along(a) - along(b)) / 2,
  })));
  return { texture, axis, origin, bounds, pitch: new THREE.Vector2(slope, clearance), focal: shaft.focal };
}

// Pack the two wall elevations, floor and ceiling into one grayscale lightmap.
// Wall V is height above the walking plane. Floor/ceiling V is cross-shaft distance.
function bakeInteriorLightmap(bounds: THREE.Vector4, fixtures: { x: number; y: number; halfLength: number }[]) {
  const width = 256, height = 64;
  const pixels = new Uint8Array(width * height * 4);
  const byte = (light: number) => Math.round(255 * Math.min(1, light));
  for (let i = 0; i < width; i++) {
    const x = bounds.x + (i + .5) / width * bounds.z;
    const strips = fixtures.map(({ x: center, y, halfLength }) => {
      const d = Math.max(0, Math.abs(x - center) - halfLength * .46);
      return { y, strength: Math.exp(-d * d * 2.5) };
    });
    const pool = (y: number) => strips.reduce((light, strip) => {
      const d = y - strip.y;
      return Math.max(light, strip.strength * Math.exp(-d * d * .18));
    }, 0);
    const left = pool(bounds.y), right = pool(bounds.y + bounds.w);
    for (let j = 0; j < height; j++) {
      const v = (j + .5) / height, y = v * bounds.w;
      const underFixture = pool(bounds.y + y);
      const contact = 1 - THREE.MathUtils.smoothstep(Math.min(y, bounds.w - y), .02, .32);
      const wash = THREE.MathUtils.smoothstep(v, .015, .66);
      const wallBase = .40 + .41 * wash;
      const index = (j * width + i) * 4;
      pixels[index] = byte(wallBase * (1 + .25 * left));
      pixels[index + 1] = byte(wallBase * (1 + .25 * right));
      pixels[index + 2] = byte(.66 + .28 * underFixture - .18 * contact);
      pixels[index + 3] = byte(.60 + .38 * underFixture);
    }
  }
  const texture = new THREE.DataTexture(pixels, width, height);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

// B7 has several fixture rows and freestanding partitions. Stamp each fixture and
// wall segment into a plan lightmap at metre scale, including the centre block.
function platformLightmap(layout: Layout, emitters: UndergroundEmitter[], reflections: boolean, preview: boolean) {
  const level = layout.levels.find(({ label }) => label === "B6");
  if (!level) return;
  const walls = [...level.walls, ...layout.cornerFills.filter(({ level: label }) => label === level.label)];
  const points = [...level.slabs.flatMap(({ rings }) => rings.flat()), ...walls.flatMap(({ a, b }) => [a, b])];
  const x0 = Math.min(...points.map(({ x }) => x)) - .65;
  const y0 = Math.min(...points.map(({ y }) => y)) - .65;
  const cell = .10;
  const width = Math.ceil((Math.max(...points.map(({ x }) => x)) + .65 - x0) / cell);
  const height = Math.ceil((Math.max(...points.map(({ y }) => y)) + .65 - y0) / cell);
  const pixels = new Uint8Array(width * height * 4);
  const stamp = (a: XY, b: XY, reach: number, channel: number, intensity: (across: number, along: number) => number) => {
    const dx = b.x - a.x, dy = b.y - a.y, length = stableHypot(dx, dy);
    const ux = length ? dx / length : 1, uy = length ? dy / length : 0;
    const minX = Math.max(0, Math.floor((Math.min(a.x, b.x) - x0 - reach) / cell));
    const maxX = Math.min(width, Math.ceil((Math.max(a.x, b.x) - x0 + reach) / cell));
    const minY = Math.max(0, Math.floor((Math.min(a.y, b.y) - y0 - reach) / cell));
    const maxY = Math.min(height, Math.ceil((Math.max(a.y, b.y) - y0 + reach) / cell));
    for (let j = minY; j < maxY; j++) for (let i = minX; i < maxX; i++) {
      const x = x0 + (i + .5) * cell - a.x, y = y0 + (j + .5) * cell - a.y;
      const s = x * ux + y * uy, across = y * ux - x * uy;
      const along = Math.max(0, -s, s - length);
      const index = (j * width + i) * 4 + channel;
      pixels[index] = Math.max(pixels[index]!, Math.round(255 * intensity(across, along)));
    }
  };
  const troffers = emitters.filter(({ ground, strength }) => strength === 1 && Math.abs(ground.z - level.z) <= .18);
  for (const { a, b, ground } of troffers) {
    const shorten = (p: XY, q: XY) => ({ x: THREE.MathUtils.lerp(p.x, q.x, .23), y: THREE.MathUtils.lerp(p.y, q.y, .23) });
    stamp(shorten(a, b), shorten(b, a), 4.25, 0, (across, along) =>
      Math.exp(-across * across * (preview ? .39 : .55) - along * along * (preview ? 1.4 : 2.5)) *
        (1 - THREE.MathUtils.smoothstep(Math.abs(across), 3.2, 4.25)));
    if (reflections) {
      // Prefilter the troffer's reflection in ceiling-plane metres.
      const spread = .12 + floorRoughness ** 2 * ((a.z + b.z) / 2 - ground.z);
      stamp(a, b, spread * 4, 3, (across, along) =>
        Math.exp(-.5 * (across * across + along * along) / (spread * spread)));
    }
  }
  let arrivalLight: THREE.SpotLight | undefined;
  if (preview && troffers.length) {
    // The guide stops at Oedo's arrival node n:e31954cb. Open the nearest mounted
    // troffer's beam just enough for its falloff to reach that spot.
    const stop = new THREE.Vector3(-20.23, level.z, -114.87);
    const segment = new THREE.Line3();
    const nearest = new THREE.Vector3();
    let distance = Infinity;
    for (const { a, b } of troffers) {
      segment.start.set(a.x, a.z, -a.y);
      segment.end.set(b.x, b.z, -b.y);
      const point = segment.closestPointToPoint(stop, true, new THREE.Vector3());
      const gap = stop.distanceToSquared(point);
      if (gap < distance) {
        nearest.copy(point);
        distance = gap;
      }
    }
    const radius = stableHypot(stop.x - nearest.x, stop.z - nearest.z);
    const heightAboveDeck = nearest.y - stop.y;
    const angle = Math.atan2(radius * 1.35, heightAboveDeck);
    arrivalLight = new THREE.SpotLight("#f6f4ee", 48, heightAboveDeck + 4, angle, .46, 2);
    arrivalLight.name = "arrival-troffer-fill";
    arrivalLight.position.copy(nearest);
    arrivalLight.target.position.set(nearest.x, stop.y, nearest.z);
    const center = { x: nearest.x, y: -nearest.z };
    stamp(center, center, radius * 3, 0,
      (across, along) => Math.exp(-.73 * (across * across + along * along) / (radius * radius)));
  }
  const pointKey = ({ x, y }: XY) => `${x.toFixed(3)},${y.toFixed(3)}`;
  const trackEnds = new Set(walls.filter(({ kind }) => kind === "trackside").flatMap(({ a, b }) => [pointKey(a), pointKey(b)]));
  for (const { a, b, kind, zMin, zMax } of walls) {
    if (kind === "trackside" || zMin > level.z + .06 || zMax < level.z + .18) continue;
    stamp(a, b, .32, 1, (across, along) => 1 - THREE.MathUtils.smoothstep(stableHypot(across, along), .02, .32));
    // Short track-edge returns are in front of the continuous wall stripe.
    if (kind === "room" && trackEnds.has(pointKey(a)) && trackEnds.has(pointKey(b))) {
      stamp(a, b, .20, 2, (across, along) => 1 - THREE.MathUtils.smoothstep(stableHypot(across, along), .09, .20));
    }
  }
  const texture = new THREE.DataTexture(pixels, width, height);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { texture, bounds: new THREE.Vector4(x0, y0, width * cell, height * cell),
    height: new THREE.Vector2(level.z, level.ceilingZ - level.z), arrivalLight };
}

export function undergroundLook(layout: Layout, emitters: UndergroundEmitter[], reflections: boolean, preview = false) {
  const spacing = .85, edgeReach = 1.05;
  const min = { x: layout.bounds.min.x - 5, y: layout.bounds.min.y - 5, z: layout.levels.at(-1)!.z - 2 };
  const max = { x: layout.bounds.max.x + 5, y: layout.bounds.max.y + 5, z: 2 };
  // Preserve wall order so equally near contacts keep the same winning segment.
  const walls = [...layout.levels.flatMap((level) => level.walls), ...layout.cornerFills, ...layout.runWalls]
    .filter((w) => !(w.kind === "trackside" || w.zMin >= -.5));
  const { lamps, joints, base, scale } = buildStationLookFields(
    emitters, walls, { min, max, spacing, heightStep: .8, reach: 4.8, edgeReach }, stableHypot,
  );
  const s2 = s2Lightmap(layout, emitters);
  const s3 = platformLightmap(layout, emitters, reflections || preview, preview);
  const concourse = reflections ? layout.levels.find(({ label }) => label === "B1") : undefined;
  const concourseHeight = concourse && new THREE.Vector2(concourse.z, concourse.ceilingZ - concourse.z - .1);
  const stripeColor = new THREE.Color(OEDO_MAGENTA);
  const fixturePools = preview && reflections;
  const fill: Record<Surface, number> = fixturePools
    ? { floor: .89, wall: .91, ceiling: 1.00, fitting: .74, tread: .84, pedestrian: .81 }
    : { floor: .92, wall: .94, ceiling: 1.03, fitting: .74, tread: .84, pedestrian: .81 };
  function shadeShaft(material: THREE.MeshStandardMaterial, part: "step" | "skirt") {
    if (!s2) return;
    const patch = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => `${key}-preview-shaft-${part}`;
    material.onBeforeCompile = (shader, renderer) => {
      patch.call(material, shader, renderer);
      shader.uniforms.shaftAxis = { value: s2.axis };
      shader.uniforms.shaftPitch = { value: s2.pitch.x };
      shader.uniforms.shaftFocal = { value: s2.focal };
      shader.vertexShader = `varying vec3 vShaftPoint;\n${shader.vertexShader}`.replace("#include <worldpos_vertex>", `
        #include <worldpos_vertex>
        vec4 shaftPoint = vec4(transformed, 1.);
        #ifdef USE_INSTANCING
          shaftPoint = instanceMatrix * shaftPoint;
        #endif
        vShaftPoint = (modelMatrix * shaftPoint).xzy * vec3(1., -1., 1.);
      `);
      shader.fragmentShader = `varying vec3 vShaftPoint;
        uniform vec2 shaftAxis;
        uniform vec3 shaftFocal;
        uniform float shaftPitch;
        ${shader.fragmentShader}`.replace("#include <opaque_fragment>", `
          vec3 offset = vShaftPoint - shaftFocal;
          float along = dot(offset.xy, shaftAxis);
          float across = dot(offset.xy, vec2(-shaftAxis.y, shaftAxis.x));
          float height = offset.z - along * shaftPitch;
          ${part === "step" ? `
            vec2 pool = vec2(along / .94, across / .61);
            float spill = (1. - smoothstep(.12, 1., dot(pool, pool))) * (1. - smoothstep(.14, .38, abs(height)));
            float rubber = 1. - smoothstep(.12, .34, diffuseColor.r);
            outgoingLight += spill * rubber * diffuseColor.rgb * vec3(11.5, 7.5, 3.65);
          ` : `
            vec2 pool = vec2(along / 1.15, across / .81);
            float spill = (1. - smoothstep(.15, 1., dot(pool, pool))) * smoothstep(-.06, .25, height);
            outgoingLight += spill * vec3(.42, .245, .105);
          `}
        #include <opaque_fragment>
      `);
    };
  }
  function shade(material: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial, surface: Surface, landingTrim?: "guard" | "shell") {
    const patch = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    const previewShell = preview && landingTrim === "shell";
    const pilot = previewShell || (surface !== "pedestrian" && surface !== "fitting") ? s2 : undefined;
    const platform = previewShell || surface === "wall" || surface === "floor" || surface === "ceiling" ? s3 : undefined;
    const platformPiers = preview && surface === "wall" && platform;
    const reflectFloor = (reflections || preview) && surface === "floor";
    const reflectConcourse = !preview && reflectFloor && concourseHeight;
    material.customProgramCacheKey = () => `shinjuku-interior-${surface}-${landingTrim ?? ""}-${!!pilot}-${!!platform}-${reflectFloor}-${!!reflectConcourse}-${key}${preview ? `-preview-${reflections}` : ""}`;
    material.onBeforeCompile = (s, renderer) => {
      patch.call(material, s, renderer);
      s.uniforms.trofferField = { value: lamps };
      s.uniforms.jointField = { value: joints };
      s.uniforms.fieldBase = { value: base };
      s.uniforms.fieldScale = { value: scale };
      if (surface === "wall") s.uniforms.stripeColor = { value: stripeColor };
      if (pilot) {
        s.uniforms.s2Lightmap = { value: pilot.texture };
        s.uniforms.s2Axis = { value: pilot.axis };
        s.uniforms.s2Origin = { value: pilot.origin };
        s.uniforms.s2Bounds = { value: pilot.bounds };
        s.uniforms.s2Pitch = { value: pilot.pitch };
      }
      if (platform) {
        s.uniforms.platformLightmap = { value: platform.texture };
        s.uniforms.platformBounds = { value: platform.bounds };
        s.uniforms.platformHeight = { value: platform.height };
      }
      if (reflectConcourse) s.uniforms.concourseHeight = { value: reflectConcourse };
      s.vertexShader = `varying vec3 vInteriorPoint;
        varying vec2 vInteriorJoint;
        ${s.vertexShader}`.replace("#include <worldpos_vertex>", `#include <worldpos_vertex>
        vec4 innerPoint = vec4(transformed, 1.);
        #ifdef USE_INSTANCING
          innerPoint = instanceMatrix * innerPoint;
        #endif
        vInteriorPoint = (modelMatrix * innerPoint).xyz;
        vInteriorJoint = uv;
      `);
      s.fragmentShader = `precision highp sampler3D;
        ${platformPiers ? "#define GTEKI_B7_PLATFORM_PIERS" : ""}
        uniform sampler3D trofferField, jointField;
        uniform vec3 fieldBase, fieldScale;
        ${pilot ? `
          uniform sampler2D s2Lightmap;
          uniform vec2 s2Axis, s2Pitch;
          uniform vec3 s2Origin;
          uniform vec4 s2Bounds;
        ` : ""}
        ${platform ? `
          uniform sampler2D platformLightmap;
          uniform vec4 platformBounds;
          uniform vec2 platformHeight;
        ` : ""}
        ${surface === "wall" ? `
          uniform vec3 stripeColor;
          #ifndef TONE_MAPPING
            uniform float toneMappingExposure;
          #endif
        ` : ""}
        varying vec3 vInteriorPoint;
        varying vec2 vInteriorJoint;
        ${reflectConcourse ? "uniform vec2 concourseHeight;" : ""}
        ${reflectFloor ? `
          vec2 reflectedCeiling(vec3 view, float rise) {
            return vec2(vInteriorPoint.x, -vInteriorPoint.z) -
              vec2(view.x, -view.z) * rise / max(view.y, .12);
          }
          ${floorGlossGLSL}
        ` : ""}
        float jointLine(float p, float width) {
          float aa = fwidth(p);
          return (1. - smoothstep(width, width + max(aa, .001), abs(fract(p + .5) - .5))) *
            (1. - smoothstep(.08, .42, aa));
        }
        ${pilot || platform ? `
          vec3 enamelPanels(float panel, float height, vec3 enamel, vec2 foot, vec3 footColor) {
            float joint = jointLine(panel, .006);
            float bevel = jointLine(panel - .013, .003);
            float variation = .986 + .028 * fract(floor(panel) * .381);
            float aa = max(fwidth(height), .005);
            enamel *= variation * mix(.94, 1., smoothstep(1.05-aa, 1.05+aa, height));
            float board = 1. - smoothstep(foot.x-aa, foot.x+aa, height);
            float shadowLine = 1. - smoothstep(.012, .012+aa, abs(height - foot.y));
            return mix(enamel, footColor, board) * (1. - .26 * joint - .23 * shadowLine + .044 * bevel);
          }
          vec3 enamelPanels(float panel, float height, vec3 enamel) {
            return enamelPanels(panel, height, enamel, vec2(.225, .231), vec3(.32, .30, .27));
          }
        ` : ""}
        ${wallCreaseGLSL(spacing, edgeReach)}
        ${s.fragmentShader}`.replace("#include <opaque_fragment>", `
        ${surface === "wall" ? "float stripeCoverage = 0.;" : ""}
        ${platformPiers ? "bool platformPier = false;" : ""}
        ${preview ? `
          bool inShaft = false, onPlatform = false;
          ${pilot ? `
            vec2 offset = vec2(vInteriorPoint.x, -vInteriorPoint.z) - s2Origin.xy;
            vec2 shaftPoint = vec2(dot(offset, s2Axis), dot(offset, vec2(-s2Axis.y, s2Axis.x)));
            vec2 shaftLocal = shaftPoint - s2Bounds.xy;
            float shaftHeight = vInteriorPoint.y - s2Origin.z - shaftPoint.x * s2Pitch.x;
            inShaft = shaftLocal.x > 0. && shaftLocal.x < s2Bounds.z &&
              shaftLocal.y > -.32 && shaftLocal.y < s2Bounds.w + .32 &&
              shaftHeight > -.55 && shaftHeight < s2Pitch.y + .55;
          ` : ""}
          ${platform ? `
            vec2 platformLocal = vec2(vInteriorPoint.x, -vInteriorPoint.z) - platformBounds.xy;
            float platformY = vInteriorPoint.y - platformHeight.x;
            onPlatform = platformY > -.12 && platformY < platformHeight.y + .16 &&
              all(greaterThan(platformLocal, vec2(0.))) && all(lessThan(platformLocal, platformBounds.zw));
          ` : ""}
        ` : ""}
        if (${preview ? "inShaft || onPlatform" : "vInteriorPoint.y < -.9"}) {
          vec3 uvw = (vec3(vInteriorPoint.x, -vInteriorPoint.z, vInteriorPoint.y) - fieldBase) * fieldScale;
          vec3 N = inverseTransformDirection(normal, viewMatrix);
          vec3 V = normalize(cameraPosition - vInteriorPoint);
          ${reflectFloor ? "bool flatFloor = inverseTransformDirection(nonPerturbedNormal, viewMatrix).y > .99;" : ""}
          ${landingTrim ? `
            // The legacy trim at the foot of the B3–B7 bank shares the guards'
            // shoes. Crop only those two side strips, above the landing floor.
            vec2 foot = vInteriorPoint.xz - vec2(-22.07,-117.78);
            float along = dot(foot,vec2(-.277,-.961));
            float side = abs(dot(foot,vec2(.961,-.277)));
            if (along > -.72 && along < 1.95 && side > .43 && side < 1.045 &&
                vInteriorPoint.y > -42.79 && vInteriorPoint.y < -41.40
                ${landingTrim === "shell" ? "&& abs(N.y) < .58" : ""}) discard;
          ` : ""}
          float pool = texture(trofferField, uvw).r;
          float platform = 1. - smoothstep(-40.7, -37.5, vInteriorPoint.y);
          vec3 ivory = mix(${fixturePools ? "vec3(1., 1.01, 1.02)" : "vec3(1.02, 1., .97)"}, vec3(1., 1.02, 1.055), platform);
          vec3 base = diffuseColor.rgb;
          float seam = 0., reveal = 1., sheen = 0.;
          ${surface === "wall" ? `
            float h = vInteriorJoint.y * 3.2;
            float panel = jointLine(vInteriorJoint.x * 2., .003);
            seam = max(panel * .18, jointLine(h * .77 - .14, .002) * .12);
            float ff = max(.006, fwidth(h));
            float plinth = 1.-smoothstep(.14-ff,.14+ff,h);
            float lip = 1.-smoothstep(.009,.009+ff,abs(h-.14));
            base = mix(base, vec3(.24,.25,.25), plinth);
            base += lip * .028;
            reveal = mix(.88, 1., smoothstep(.015, .17, h));
          ` : ""}
          ${surface === "floor" || surface === "ceiling" ? `
            vec2 tile = vInteriorJoint * 4.;
            seam = max(jointLine(tile.x, .0025), jointLine(tile.y, .0025)) * .13;
            reveal = 1. - .13 * wallCrease(uvw);
          ` : ""}
          ${surface === "floor" ? `
            float tileGrain = fract(dot(mod(floor(tile), vec2(17.,19.)), vec2(.237,.381)));
            ${satinSheenGLSL}
            base *= .98 + tileGrain * .04;
          ` : ""}
          vec3 scatter = base * ivory * (${fill[surface].toFixed(2)} + ${fixturePools && surface !== "ceiling" ? ".22" : ".065"} * pool) + sheen * ivory;
          ${surface === "pedestrian" ? `
            scatter += vec3(1.,.94,.84) * pow(1.-max(dot(N,V),0.),2.5) * .025;
          ` : ""}
          outgoingLight = scatter * reveal * (1.-seam) + min(outgoingLight, vec3(1.)) * .045 + totalEmissiveRadiance * .55;
          ${platform ? `
            vec2 deck = (vec2(vInteriorPoint.x, -vInteriorPoint.z) - platformBounds.xy) / platformBounds.zw;
            float deckHeight = vInteriorPoint.y - platformHeight.x;
            if (deckHeight > -.12 && deckHeight < platformHeight.y + .16 &&
                all(greaterThan(deck, vec2(0.))) && all(lessThan(deck, vec2(1.)))) {
              vec3 light = texture2D(platformLightmap, deck).rgb;
              vec3 finish = diffuseColor.rgb;
              ${surface === "wall" ? `
                float aa = max(fwidth(deckHeight), .005);
                float stripe = smoothstep(2.26-aa, 2.26+aa, deckHeight) - smoothstep(2.35-aa, 2.35+aa, deckHeight);
                stripeCoverage = stripe * (1. - light.b);
                float wash = .375 + .435 * smoothstep(.015, .66, deckHeight / platformHeight.y);
                vec2 point = vInteriorPoint.xz;
                ${platformPiers ? `
                  // The two platform-facing pier ends, measured along and across the escalator bank.
                  vec2 axis = vec2(.277, .961), across = vec2(axis.y, -axis.x);
                  vec2 west = point - vec2(-22.771, -116.693);
                  vec2 east = point - vec2(-18.438, -117.986);
                  vec2 w = vec2(dot(west, axis), dot(west, across));
                  vec2 e = vec2(dot(east, axis), dot(east, across));
                  platformPier = (w.x > (w.y < -.27 ? -.49 : -.025) && w.x < 1.16 && w.y > -.34 && w.y < .41)
                    || (e.x > (e.y > .84 ? -.53 : -.025) && e.x < 1.14 && e.y > -.025 && e.y < .94);
                ` : ""}
                bool column = point.x > -24.2 && point.x < -22.35 && point.y > -118.1 && point.y < -115.45
                  ${platformPiers ? "&& !platformPier" : ""};
                float panel = vInteriorJoint.x * (column ? 4. : 2.);
                vec3 enamel = vec3(.86, .77, .65);
                finish = ${platformPiers ? `(platformPier
                  ? enamelPanels(panel, deckHeight, enamel, vec2(.15, .156), vec3(.24, .25, .25))
                  : enamelPanels(panel, deckHeight, enamel))` : "enamelPanels(panel, deckHeight, enamel)"} * wash * (1. + .25 * light.r);
                if (column) {
                  float contact = 1. - smoothstep(0., .09, deckHeight);
                  ${preview ? `
                    vec2 tile = vec2(vInteriorJoint.x * 8., (deckHeight - .225) / .45);
                    float grout = max(jointLine(tile.x, .012), jointLine(tile.y, .012));
                    float bevel = max(jointLine(tile.x - .026, .008), jointLine(tile.y - .026, .008));
                    float variation = fract(dot(mod(floor(tile), vec2(17., 19.)), vec2(.237, .381)));
                    vec3 stone = vec3(.64, .65, .63) * (.90 + .18 * variation);
                    float plinth = 1. - smoothstep(.225 - aa, .225 + aa, deckHeight);
                    float faceLight = .92 + .08 * dot(N.xz, vec2(.8, .6));
                    finish = mix(stone, vec3(.27, .285, .28), plinth) * wash * faceLight * (1. + .25 * light.r)
                      * (1. - .31 * grout + .13 * bevel - .16 * contact);
                  ` : `
                    float joint = jointLine((deckHeight - .225) / .60, .005);
                    finish *= 1. - .16 * joint - .16 * contact;
                  `}
                }
              ` : ""}
              ${surface === "floor" ? `
                finish *= vec3(1.19, 1.06, 1.) * (.74 + .30 * light.r - .20 * light.g) * (1. - seam);
                ${!preview ? `
                  // Lift the matte landing around the cat without raising the reflected troffers.
                  float arrivalPad = 1. - smoothstep(3., 11., length(vInteriorPoint.xz - vec2(-20.23, -114.87)));
                  finish *= 1. + .16 * arrivalPad;
                ` : ""}
              ` : ""}
              ${surface === "ceiling" ? "finish *= vec3(1.04, 1.02, 1.) * (.75 + .25 * light.r) * (1. - seam);" : ""}
              outgoingLight = finish + min(outgoingLight, vec3(1.)) * .045;
              ${preview && surface === "floor" ? `
                // The deck atlas already supplies soft troffer fill. Keep satin and the reflected strip separate from it.
                outgoingLight += sheen * ivory * (1. - seam);
              ` : ""}
              ${reflectFloor ? `
                if (abs(deckHeight) < .02 && flatFloor) {
                  vec2 reflected = (reflectedCeiling(V, platformHeight.y - .1) - platformBounds.xy) / platformBounds.zw;
                  float lamp = texture2D(platformLightmap, reflected).a;
                  outgoingLight += vec3(1., .96, .86) * lamp * floorGloss(V) * (1. - seam) ${preview ? "* 1.4" : ""};
                }
              ` : ""}
            }${pilot ? " else " : ""}
          ` : ""}
          ${pilot ? `
            {
            vec2 offset = vec2(vInteriorPoint.x, -vInteriorPoint.z) - s2Origin.xy;
            vec2 metres = vec2(dot(offset, s2Axis), dot(offset, vec2(-s2Axis.y, s2Axis.x)));
            vec2 atlas = (metres - s2Bounds.xy) / s2Bounds.zw;
            float height = vInteriorPoint.y - s2Origin.z - metres.x * s2Pitch.x;
            if (metres.y > s2Bounds.y - .32 && metres.y < s2Bounds.y + s2Bounds.w + .32 &&
                height > -.55 && height < s2Pitch.y + .55 && atlas.x > 0. && atlas.x < 1.) {
              float fade = smoothstep(0., .65, min(atlas.x, 1.-atlas.x) * s2Bounds.z);
              vec3 finish = diffuseColor.rgb;
              ${surface === "wall" ? `
                vec2 walls = texture2D(s2Lightmap, vec2(atlas.x, height / s2Pitch.y)).rg;
                float light = mix(walls.x, walls.y, step(.5, atlas.y));
                stripeCoverage = fade * smoothstep(.11, .28, finish.r - finish.g);
                // The escalator rails hide the floor-side contact from the guide camera.
                float skirtingContact = 1. - .08 * (1. - smoothstep(.225, .545, height));
                finish = enamelPanels(metres.x / 1.2, height, vec3(.86, .77, .65)) * light * skirtingContact;
              ` : `
                vec4 light = texture2D(s2Lightmap, atlas);
                ${surface === "ceiling" ? "finish *= vec3(1.06, 1.04, 1.00) * light.a * (1. - seam);" : ""}
                ${surface === "floor" ? "finish *= vec3(1.15, 1.08, .98) * light.b * (1. - seam);" : ""}
                ${surface === "tread" ? "finish *= vec3(1.03, 1., .97) * light.b;" : ""}
              `}
              ${preview ? `
                float mouth = (s2Pitch.x < 0. ? 1. - atlas.x : atlas.x) * s2Bounds.z;
                float descent = 1. - smoothstep(0., 36., mouth);
                float nearFloor = 1. - smoothstep(.10, .85, height);
                float landing = nearFloor * (1. - smoothstep(1., 10., mouth));
                finish *= ${surface === "tread" ? ".93" : ".94 + .40 * descent"};
                ${surface === "wall" || surface === "floor" ? "finish += landing * mix(.25, 1., step(.5, atlas.y)) * vec3(.30, .22, .14);" : ""}
              ` : ""}
              outgoingLight = mix(outgoingLight, finish + min(outgoingLight, vec3(1.)) * .045, fade);
            }
            }
          ` : ""}
          ${reflectConcourse ? `
            if (abs(vInteriorPoint.y - concourseHeight.x) < .02 && flatFloor) {
              vec2 reflected = reflectedCeiling(V, concourseHeight.y);
              vec3 reflectedUVW = (vec3(reflected, vInteriorPoint.y) - fieldBase) * fieldScale;
              vec3 spread = vec3(V.z, V.x, 0.) * (concourseHeight.y * ${floorRoughness ** 2}) * fieldScale;
              float lamp = .5 * (texture(trofferField, reflectedUVW + spread).r + texture(trofferField, reflectedUVW - spread).r);
              outgoingLight += vec3(1., .95, .84) * lamp * floorGloss(V) * (1. - seam);
            }
          ` : ""}
        }
        #include <opaque_fragment>`);
      if (surface === "wall") {
        s.fragmentShader = s.fragmentShader.replace("#include <tonemapping_fragment>", `#include <tonemapping_fragment>
          #ifdef TONE_MAPPING
            gl_FragColor.rgb = mix(gl_FragColor.rgb, stripeColor, stripeCoverage);
          #else
            // Palette magenta pre-compensated for V2's desktop compositor at unit exposure.
            vec3 stripeInput = vec3(.449, -.047, .110) / toneMappingExposure;
            gl_FragColor.rgb = mix(gl_FragColor.rgb, stripeInput, stripeCoverage);
          #endif`);
      }
    };
  }
  return { shade, shadeShaft, arrivalLight: s3?.arrivalLight,
    dispose() { lamps.dispose(); joints.dispose(); s2?.texture.dispose(); s3?.texture.dispose(); } };
}
