import * as THREE from "three";
import { OEDO_MAGENTA } from "./palette.ts";
import { soffitHeight, stairShaftGroups, type Layout, type XY, type XYZ } from "./layout.ts";
import { stableHypot } from "./stable-hypot.ts";

export interface UndergroundEmitter {
  a: XYZ;
  b: XYZ;
  ground: XYZ;
  strength: number;
}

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
  return { origin, axis, along, side, bounds, x1, y1, slope, clearance };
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
  return { texture, axis, origin, bounds, pitch: new THREE.Vector2(slope, clearance) };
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
function platformLightmap(layout: Layout, emitters: UndergroundEmitter[], reflections: boolean) {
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
    if (length < 1e-6) return;
    const ux = dx / length, uy = dy / length;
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
  for (const { a, b, ground, strength } of emitters) {
    if (strength !== 1 || Math.abs(ground.z - level.z) > .18) continue;
    const shorten = (p: XY, q: XY) => ({ x: THREE.MathUtils.lerp(p.x, q.x, .23), y: THREE.MathUtils.lerp(p.y, q.y, .23) });
    stamp(shorten(a, b), shorten(b, a), 4.25, 0, (across, along) =>
      Math.exp(-across * across * .55 - along * along * 2.5) * (1 - THREE.MathUtils.smoothstep(Math.abs(across), 3.2, 4.25)));
    if (reflections) {
      // Prefilter the troffer's reflection in ceiling-plane metres.
      const spread = .12 + floorRoughness ** 2 * ((a.z + b.z) / 2 - ground.z);
      stamp(a, b, spread * 4, 3, (across, along) =>
        Math.exp(-.5 * (across * across + along * along) / (spread * spread)));
    }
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
    height: new THREE.Vector2(level.z, level.ceilingZ - level.z) };
}

/** Preview light for the long shaft and platform surfaces. */
export function previewUndergroundLight(
  layout: Layout, emitters: UndergroundEmitter[],
  cladding: THREE.MeshStandardMaterial[], shaftFloors: THREE.MeshStandardMaterial[],
  platformFloor: THREE.MeshStandardMaterial,
) {
  const shaft = s2Shaft(layout);
  const deck = platformLightmap(layout, emitters, true);
  const shaftUniforms = shaft && {
    shaftOrigin: { value: shaft.origin }, shaftAxis: { value: shaft.axis },
    shaftBounds: { value: shaft.bounds },
    shaftPitch: { value: new THREE.Vector2(shaft.slope, shaft.clearance) },
  };
  const shaftDecl = shaft ? "uniform vec3 shaftOrigin; uniform vec2 shaftAxis, shaftPitch; uniform vec4 shaftBounds;" : "";
  const deckUniforms = deck && {
    deckLight: { value: deck.texture }, deckBounds: { value: deck.bounds }, deckHeight: { value: deck.height },
  };
  const deckDecl = "uniform vec4 deckBounds; uniform vec2 deckHeight;";
  const shaftLight = (scatter: string, reflected: string) => shaft ? `{
      vec2 offset = vec2(vPreviewLightPoint.x, -vPreviewLightPoint.z) - shaftOrigin.xy;
      vec2 metres = vec2(dot(offset, shaftAxis), dot(offset, vec2(-shaftAxis.y, shaftAxis.x)));
      vec2 at = metres - shaftBounds.xy;
      float height = vPreviewLightPoint.y - shaftOrigin.z - metres.x * shaftPitch.x;
      float mouth = shaftBounds.z - at.x;
      float extent = smoothstep(-1.5, 1.0, at.x) * smoothstep(-4.0, 0.0, mouth) *
        smoothstep(-.40, 0., min(at.y, shaftBounds.w - at.y)) *
        smoothstep(-.55, -.10, height) * (1. - smoothstep(shaftPitch.y + .25, shaftPitch.y + .7, height));
      // The lower opening lights the last stretch of the incline. The shaft
      // itself picks up the warmer colour of the strips inside it.
      float landing = 1. - smoothstep(0., 23., mouth);
      vec3 tint = mix(vec3(1.08, .99, .87), vec3(.98, 1.05, 1.14), landing);
      vec3 lit = diffuseColor.rgb * (${scatter}) * tint + ${reflected} * outgoingLight;
      outgoingLight = mix(outgoingLight, lit, extent);
    }` : "";
  for (const material of cladding) {
    shadePreview(material, `cladding-${!!shaft}-${!!deck}`, { ...shaftUniforms, ...deckUniforms },
      shaftDecl + (deck ? deckDecl : ""), shaftLight("2.15 + 1.15 * landing", ".06") + (deck ? `{
      vec2 at = vec2(vPreviewLightPoint.x, -vPreviewLightPoint.z) - deckBounds.xy;
      float deckY = vPreviewLightPoint.y - deckHeight.x;
      if (deckY > -.12 && deckY < deckHeight.y + .15 && all(greaterThan(at, vec2(0.))) &&
          all(lessThan(at, deckBounds.zw))) {
        outgoingLight += diffuseColor.rgb * .47 * vec3(.96, .99, 1.02);
      }
    }` : ""));
  }
  if (shaftUniforms) for (const material of shaftFloors) {
    shadePreview(material, "shaft-floor", shaftUniforms, shaftDecl, shaftLight(".57 + .90 * landing", ".55"));
  }
  if (deckUniforms) shadePreview(platformFloor, "platform", deckUniforms, "uniform sampler2D deckLight;" + deckDecl, `
    vec2 at = vec2(vPreviewLightPoint.x, -vPreviewLightPoint.z);
    vec2 uv = (at - deckBounds.xy) / deckBounds.zw;
    if (abs(vPreviewLightPoint.y - deckHeight.x) < .12) {
      float pool = texture2D(deckLight, uv).r;
      vec3 viewDir = normalize(cameraPosition - vPreviewLightPoint);
      vec2 mirror = at - vec2(viewDir.x, -viewDir.z) * (deckHeight.y - .10) / max(viewDir.y, .08);
      vec2 reflected = (mirror - deckBounds.xy) / deckBounds.zw;
      float gloss = texture2D(deckLight, reflected).a * smoothstep(.08, .30, viewDir.y);
      vec3 spill = vec3(.93, .98, 1.04);
      outgoingLight = outgoingLight * .95 + diffuseColor.rgb * (.35 + .72 * pool) * spill + .13 * gloss * spill;
    }
  `);
  return { dispose() { deck?.texture.dispose(); } };
}

function shadePreview(
  material: THREE.MeshStandardMaterial, key: string, uniforms: Record<string, THREE.IUniform>,
  declarations: string, light: string,
) {
  const patch = material.onBeforeCompile;
  material.customProgramCacheKey = () => `shinjuku-preview-light-${key}`;
  material.onBeforeCompile = (shader, renderer) => {
    patch.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    const varying = "varying vec3 vPreviewLightPoint;\n";
    shader.vertexShader = varying + shader.vertexShader.replace("#include <worldpos_vertex>", `
      #include <worldpos_vertex>
      vec4 previewLightPoint = vec4(transformed, 1.);
      #ifdef USE_INSTANCING
        previewLightPoint = instanceMatrix * previewLightPoint;
      #endif
      vPreviewLightPoint = (modelMatrix * previewLightPoint).xyz;
    `);
    shader.fragmentShader = varying + declarations + "\n" +
      shader.fragmentShader.replace("#include <opaque_fragment>", light + "\n#include <opaque_fragment>");
  };
}

/**
 * Rasterize the mounted luminaires and the actual cladding planes in station metres.
 * Keep fixture fill and wall contacts at the height of each stair and pitched roof.
 * Contact cells store the closest wall and its direction so the shader can recover
 * the crease in metres, even though the field itself uses a coarser grid.
 */
export function undergroundLook(layout: Layout, emitters: UndergroundEmitter[], reflections: boolean) {
  const spacing = .85, heightStep = .8, reach = 4.8;
  const x0 = layout.bounds.min.x - 5, y0 = layout.bounds.min.y - 5;
  const z0 = layout.levels.at(-1)!.z - 2;
  const width = Math.ceil((layout.bounds.max.x + 5 - x0) / spacing);
  const depth = Math.ceil((layout.bounds.max.y + 5 - y0) / spacing);
  const height = Math.ceil((2 - z0) / heightStep);
  const size = width * depth * height;
  const pools = new Uint8Array(size);
  const contact = new Uint8Array(size * 4), nearest = new Uint8Array(size).fill(255);
  const base = new THREE.Vector3(x0, y0, z0);
  const scale = new THREE.Vector3(1 / (width * spacing), 1 / (depth * spacing), 1 / (height * heightStep));

  for (const { a, b, ground, strength } of emitters) {
    const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
    const zMin = Math.max(0, Math.floor((ground.z - .66 - z0) / heightStep));
    const zMax = Math.min(height, Math.ceil((Math.max(a.z, b.z) + .48 - z0) / heightStep));
    for (let j = Math.max(0, Math.floor((Math.min(a.y, b.y) - reach - y0) / spacing)); j < Math.min(depth, Math.ceil((Math.max(a.y, b.y) + reach - y0) / spacing)); j++) {
      const y = y0 + (j + .5) * spacing;
      for (let i = Math.max(0, Math.floor((Math.min(a.x, b.x) - reach - x0) / spacing)); i < Math.min(width, Math.ceil((Math.max(a.x, b.x) + reach - x0) / spacing)); i++) {
        const x = x0 + (i + .5) * spacing;
        const t = THREE.MathUtils.clamp(((x - a.x) * dx + (y - a.y) * dy) / length2, 0, 1);
        const ex = a.x + dx * t - x, ey = a.y + dy * t - y, ez = a.z + (b.z - a.z) * t;
        const d2 = ex * ex + ey * ey;
        if (d2 >= reach * reach) continue;
        const pool = strength * Math.exp(-d2 * .40) * (1 - d2 / (reach * reach));
        const floor = ground.z + ez - (a.z + b.z) / 2;
        for (let k = zMin; k < zMax; k++) {
          const z = z0 + (k + .5) * heightStep;
          const vertical = Math.min(1, Math.max(0, (z - floor + .85) / .82), Math.max(0, (ez - z + .65) / .65));
          const amount = Math.round(255 * Math.min(1, pool * vertical));
          if (!amount) continue;
          const index = (k * depth + j) * width + i;
          pools[index] = Math.min(255, pools[index]! + Math.round(amount * .83));
        }
      }
    }
  }

  // Actual partitions and column returns, including pitched cladding.
  const walls = [...layout.levels.flatMap((level) => level.walls), ...layout.cornerFills, ...layout.runWalls];
  const edgeReach = 1.05;
  for (const w of walls) {
    if (w.kind === "trackside" || w.zMin >= -.5) continue;
    const { a, b, profile } = w;
    const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
    if (length2 === 0) continue;
    const angle = Math.round(255 * (Math.atan2(dy, dx) / (2 * Math.PI) + .5));
    for (let j = Math.max(0, Math.floor((Math.min(a.y, b.y) - edgeReach - y0) / spacing)); j < Math.min(depth, Math.ceil((Math.max(a.y, b.y) + edgeReach - y0) / spacing)); j++) {
      const y = y0 + (j + .5) * spacing;
      for (let i = Math.max(0, Math.floor((Math.min(a.x, b.x) - edgeReach - x0) / spacing)); i < Math.min(width, Math.ceil((Math.max(a.x, b.x) + edgeReach - x0) / spacing)); i++) {
        const x = x0 + (i + .5) * spacing;
        const t = THREE.MathUtils.clamp(((x - a.x) * dx + (y - a.y) * dy) / length2, 0, 1);
        const nearX = a.x + dx * t - x, nearY = a.y + dy * t - y;
        const distance = stableHypot(nearX, nearY);
        if (distance >= edgeReach) continue;
        const bottom = profile ? THREE.MathUtils.lerp(profile.bottomA, profile.bottomB, t) : w.zMin;
        const top = profile ? THREE.MathUtils.lerp(profile.topA, profile.topB, t) : w.zMax;
        const low = Math.max(0, Math.floor((bottom - .35 - z0) / heightStep));
        const high = Math.min(height, Math.ceil((top + .35 - z0) / heightStep));
        const value = Math.round(255 * distance / edgeReach);
        for (let k = low; k < high; k++) {
          const index = (k * depth + j) * width + i;
          if (value >= nearest[index]!) continue;
          nearest[index] = value;
          contact[index * 4] = Math.round(127.5 * (1 + nearX / edgeReach));
          contact[index * 4 + 1] = Math.round(127.5 * (1 + nearY / edgeReach));
          contact[index * 4 + 2] = angle;
          contact[index * 4 + 3] = t === 0 || t === 1 ? 128 : 255;
        }
      }
    }
  }

  const lamps = new THREE.Data3DTexture(pools, width, depth, height);
  const joints = new THREE.Data3DTexture(contact, width, depth, height);
  lamps.format = THREE.RedFormat;
  lamps.minFilter = lamps.magFilter = THREE.LinearFilter;
  lamps.needsUpdate = joints.needsUpdate = true;
  const s2 = s2Lightmap(layout, emitters);
  const s3 = platformLightmap(layout, emitters, reflections);
  const concourse = reflections ? layout.levels.find(({ label }) => label === "B1") : undefined;
  const concourseHeight = concourse && new THREE.Vector2(concourse.z, concourse.ceilingZ - concourse.z - .1);
  const stripeColor = new THREE.Color(OEDO_MAGENTA);
  const fill: Record<Surface, number> = { floor: .92, wall: .94, ceiling: 1.03, fitting: .74, tread: .84, pedestrian: .81 };
  function shade(material: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial, surface: Surface, landingTrim?: "guard" | "shell") {
    const patch = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    const pilot = surface === "pedestrian" || surface === "fitting" ? undefined : s2;
    const platform = surface === "wall" || surface === "floor" || surface === "ceiling" ? s3 : undefined;
    const reflectFloor = reflections && surface === "floor";
    const reflectConcourse = reflectFloor && concourseHeight;
    material.customProgramCacheKey = () => `shinjuku-interior-${surface}-${landingTrim ?? ""}-${!!pilot}-${!!platform}-${reflectFloor}-${!!reflectConcourse}-${key}`;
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
          float floorGloss(vec3 view) {
            float fresnel = .04 + .96 * pow(1. - clamp(view.y, 0., 1.), 5.);
            return (.04 + .26 * fresnel) * smoothstep(.12, .36, view.y);
          }
        ` : ""}
        float jointLine(float p, float width) {
          float aa = fwidth(p);
          return (1. - smoothstep(width, width + max(aa, .001), abs(fract(p + .5) - .5))) *
            (1. - smoothstep(.08, .42, aa));
        }
        ${pilot || platform ? `
          vec3 enamelPanels(float panel, float height, vec3 enamel) {
            float joint = jointLine(panel, .006);
            float bevel = jointLine(panel - .013, .003);
            float variation = .986 + .028 * fract(floor(panel) * .381);
            float aa = max(fwidth(height), .005);
            enamel *= variation * mix(.94, 1., smoothstep(1.05-aa, 1.05+aa, height));
            float board = 1. - smoothstep(.225-aa, .225+aa, height);
            float shadowLine = 1. - smoothstep(.012, .012+aa, abs(height - .231));
            return mix(enamel, vec3(.32, .30, .27), board) * (1. - .26 * joint - .23 * shadowLine + .044 * bevel);
          }
        ` : ""}
        float wallCrease(vec3 uvw) {
          ivec3 size = textureSize(jointField, 0);
          vec3 at = uvw * vec3(size);
          ivec3 cell = clamp(ivec3(floor(at)), ivec3(0), size - 1);
          vec4 wall = texelFetch(jointField, cell, 0);
          vec2 delta = (fract(at.xy) - .5) * ${spacing} - (wall.rg * 2. - 1.) * ${edgeReach};
          float angle = (wall.b - .5) * 6.2831853;
          float distance = wall.a > .75 ? abs(dot(delta, vec2(-sin(angle), cos(angle)))) : length(delta);
          return step(.25, wall.a) * (1. - smoothstep(.035, .19, distance));
        }
        ${s.fragmentShader}`.replace("#include <opaque_fragment>", `
        ${surface === "wall" ? "float stripeCoverage = 0.;" : ""}
        if (vInteriorPoint.y < -.9) {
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
          vec3 ivory = mix(vec3(1.02, 1., .97), vec3(1., 1.02, 1.055), platform);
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
            float grazing = pow(1. - max(dot(V, N), 0.), 2.);
            sheen = pool * (.012 + .017 * grazing);
            base *= .98 + tileGrain * .04;
          ` : ""}
          vec3 scatter = base * ivory * (${fill[surface].toFixed(2)} + .065 * pool) + sheen * ivory;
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
                finish = enamelPanels(vInteriorJoint.x * 2., deckHeight, vec3(.86, .77, .65)) * wash * (1. + .25 * light.r);
              ` : ""}
              ${surface === "floor" ? "finish *= vec3(1.19, 1.06, 1.) * (.74 + .30 * light.r - .20 * light.g) * (1. - seam);" : ""}
              ${surface === "ceiling" ? "finish *= vec3(1.04, 1.02, 1.) * (.75 + .25 * light.r) * (1. - seam);" : ""}
              outgoingLight = finish + min(outgoingLight, vec3(1.)) * .045;
              ${reflectFloor ? `
                if (abs(deckHeight) < .02 && flatFloor) {
                  vec2 reflected = (reflectedCeiling(V, platformHeight.y - .1) - platformBounds.xy) / platformBounds.zw;
                  float lamp = texture2D(platformLightmap, reflected).a;
                  outgoingLight += vec3(1., .96, .86) * lamp * floorGloss(V) * (1. - seam);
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
  return { shade, dispose() { lamps.dispose(); joints.dispose(); s2?.texture.dispose(); s3?.texture.dispose(); } };
}
