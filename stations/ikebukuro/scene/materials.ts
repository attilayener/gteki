// Procedural surface materials for the Ikebukuro B1 passages.
// Everything is generated at runtime (canvas + shader), so no third-party texture
// rights are involved. Textures assume UV0 is metric (1 unit = 1 m), which the
// Blender build guarantees (box projection): horizontal faces uv = (x, y), vertical faces uv = (along, elevation).
import type * as THREE_NS from "three";
import type { FinishPack, FinishPacks } from "./finishes.ts";
type ThreeNS = typeof THREE_NS;

/** Roles whose material draws both faces; every other role is front-face only. The scene's ray-test tiles
 * follow a material's side, so the walker's collision depends on this list too (see scene.ts raycastTiles). */
const DOUBLE_SIDED_ROLES: ReadonlySet<string> = new Set(["wall", "ceiling", "barriers", "windows", "doors", "portal_sky", "portal_beyond"]);
export function roleSide(THREE: ThreeNS, role: string): THREE_NS.Side {
  return DOUBLE_SIDED_ROLES.has(role) ? THREE.DoubleSide : THREE.FrontSide;
}

type Paint = (g: CanvasRenderingContext2D, size: number, rnd: () => number) => void;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function tileTexture(THREE: ThreeNS, c: HTMLCanvasElement, metres: number, srgb: boolean, anisotropy = 8) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1 / metres, 1 / metres);
  t.anisotropy = anisotropy;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return t;
}

function canvasTexture(THREE: ThreeNS, size: number, metres: number, paint: Paint, seed: number, srgb = true) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  paint(c.getContext("2d", { willReadFrequently: true })!, size, rng(seed));
  return tileTexture(THREE, c, metres, srgb);
}

function speckle(g: CanvasRenderingContext2D, size: number, rnd: () => number, n: number, alpha: number, light: string, dark: string) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = rnd() < 0.5 ? light : dark;
    g.globalAlpha = alpha * (0.4 + rnd() * 0.6);
    const r = 0.6 + rnd() * 1.6;
    g.fillRect(rnd() * size, rnd() * size, r, r);
  }
  g.globalAlpha = 1;
}

// ---- height fields -> normal maps ------------------------------------------------------------------------

/**
 * Tangent-space normal map (RGBA8, OpenGL convention: +Y = up the texture, i.e. toward smaller image rows) from a
 * height field `h` (0..1, row-major, size x size, wrapping). `heightM` is the height of 1.0 in metres and
 * `metresPerPx` the texel pitch, so slopes are physical: a 3 mm groove over 7 mm tilts the normal ~25 degrees.
 */
export function normalFromHeight(h: ArrayLike<number>, size: number, metresPerPx: number, heightM: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  const k = heightM / (8 * metresPerPx); // Sobel weights sum to 4 per side, spacing 2 px
  const at = (x: number, y: number) => h[((y + size) % size) * size + ((x + size) % size)]!;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      // N = normalize(-dH/du, -dH/dv, 1), v = up the texture = -y
      const nx = -gx * k, ny = gy * k, inv = 1 / Math.hypot(nx, ny, 1);
      const o = (y * size + x) * 4;
      out[o] = (nx * inv * 0.5 + 0.5) * 255;
      out[o + 1] = (ny * inv * 0.5 + 0.5) * 255;
      out[o + 2] = (inv * 0.5 + 0.5) * 255;
      out[o + 3] = 255;
    }
  return out;
}

/** Paints a greyscale height field (white = high) and returns it as 0..1 floats. `noise` adds per-texel grain. */
function heightField(size: number, paint: Paint, seed: number, noise = 0): Float32Array {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  const rnd = rng(seed);
  paint(g, size, rnd);
  const px = g.getImageData(0, 0, size, size).data;
  const h = new Float32Array(size * size);
  for (let i = 0; i < h.length; i++) h[i] = px[i * 4]! / 255 + (noise ? (rnd() - 0.5) * noise : 0);
  return h;
}

function normalTexture(THREE: ThreeNS, size: number, metres: number, paint: Paint, seed: number, heightM: number, noise = 0) {
  const h = heightField(size, paint, seed, noise);
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  const img = g.createImageData(size, size);
  img.data.set(normalFromHeight(h, size, metres / size, heightM));
  g.putImageData(img, 0, 0);
  return tileTexture(THREE, c, metres, false);
}

const grey = (v: number) => `rgb(${v | 0},${v | 0},${v | 0})`;

// ---- floor: 600 mm porcelain tiles ------------------------------------------------------------------------

const FLOOR_TILES = 4; // 2.4 m canvas
/** Tile faces with a hair of per-tile tone shift, thin grout. Rough variant is greyscale (three reads roughnessMap.g). */
function floorPaint(rough: boolean): Paint {
  return (g, size, rnd) => {
    const t = size / FLOOR_TILES;
    for (let i = 0; i < FLOOR_TILES; i++)
      for (let j = 0; j < FLOOR_TILES; j++) {
        const v = rnd() * 10 - 5;
        g.fillStyle = rough ? `rgb(${88 + v * 2},${88 + v * 2},${88 + v * 2})` : `rgb(${204 + v},${203 + v},${198 + v})`;
        g.fillRect(i * t, j * t, t, t);
        // gentle diagonal sheen across each face: tiles never read as one flat colour
        const gr = g.createLinearGradient(i * t, j * t, (i + 1) * t, (j + 1) * t);
        const s = (rnd() - 0.5) * 2;
        gr.addColorStop(0, rough ? `rgba(255,255,255,${0.05 + 0.04 * s})` : `rgba(255,255,255,${0.05 + 0.04 * s})`);
        gr.addColorStop(1, `rgba(0,0,0,${0.04 - 0.03 * s})`);
        g.fillStyle = gr;
        g.fillRect(i * t, j * t, t, t);
      }
    if (!rough) speckle(g, size, rnd, 9000, 0.18, "#f2f1ec", "#97948d");
    else {
      // scuffed, hand-polished patches: the glossy floor is not uniformly glossy
      for (let n = 0; n < 90; n++) {
        const x = rnd() * size, y = rnd() * size, r = size * (0.015 + rnd() * 0.05);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        const dark = rnd() < 0.5;
        gr.addColorStop(0, dark ? "rgba(40,40,40,0.28)" : "rgba(230,230,230,0.22)");
        gr.addColorStop(1, "rgba(128,128,128,0)");
        g.fillStyle = gr;
        g.fillRect(x - r, y - r, 2 * r, 2 * r);
      }
      g.globalAlpha = 0.12;
      g.strokeStyle = "rgb(170,170,170)";
      g.lineWidth = 0.6;
      for (let n = 0; n < 500; n++) {
        const x = rnd() * size, y = rnd() * size, a = rnd() * Math.PI, l = 4 + rnd() * 18;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
        g.stroke();
      }
      g.globalAlpha = 1;
    }
    g.fillStyle = rough ? "rgb(210,210,210)" : "#aeaba4";
    const gw = rough ? 2 : 3;
    for (let i = 0; i <= FLOOR_TILES; i++) {
      g.fillRect(i * t - gw / 2, 0, gw, size);
      g.fillRect(0, i * t - gw / 2, size, gw);
    }
  };
}

const floorHeightPaint: Paint = (g, size, rnd) => {
  const t = size / FLOOR_TILES;
  g.fillStyle = grey(70); // grout
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < FLOOR_TILES; i++)
    for (let j = 0; j < FLOOR_TILES; j++) {
      const top = 205 + (rnd() - 0.5) * 10;
      g.fillStyle = grey(top - 38); // chamfered arris
      g.fillRect(i * t + 1.5, j * t + 1.5, t - 3, t - 3);
      g.fillStyle = grey(top);
      g.fillRect(i * t + 3.5, j * t + 3.5, t - 7, t - 7);
    }
};

// ---- walls and columns: shader-drawn cladding (see CLAD_*) -----------------------------------------------

// ---- ceiling: 600 mm lay-in tiles on a T-bar grid ---------------------------------------------------------

const CEIL_TILES = 4;
const ceilingPaint: Paint = (g, size, rnd) => {
  const t = size / CEIL_TILES;
  g.fillStyle = "#e1e3e4";
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < CEIL_TILES; i++)
    for (let j = 0; j < CEIL_TILES; j++) {
      const v = (rnd() - 0.5) * 5;
      g.fillStyle = `rgba(${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${v > 0 ? 255 : 0},${Math.abs(v) / 100})`;
      g.fillRect(i * t, j * t, t, t);
    }
  speckle(g, size, rnd, size * 5, 0.1, "#f4f5f6", "#b4b6b8");
  // pin-hole / fissure acoustic board
  g.fillStyle = "#8d9194";
  for (let n = 0; n < size * 7; n++) {
    g.globalAlpha = 0.18 + rnd() * 0.3;
    g.fillRect(rnd() * size, rnd() * size, 0.9 + rnd() * 1.1, 0.8 + rnd() * 0.6);
  }
  g.globalAlpha = 1;
  const bar = size / 100; // ~24 mm flange
  for (let i = 0; i <= CEIL_TILES; i++) {
    const p = i * t;
    // shadow gap each side of the flange, then the flange itself
    g.fillStyle = "rgba(70,74,78,0.55)";
    g.fillRect(p - bar * 0.5 - 1.2, 0, bar + 2.4, size);
    g.fillRect(0, p - bar * 0.5 - 1.2, size, bar + 2.4);
    g.fillStyle = "#c9cccd";
    g.fillRect(p - bar * 0.5, 0, bar, size);
    g.fillRect(0, p - bar * 0.5, size, bar);
  }
};

const ceilingHeightPaint: Paint = (g, size, rnd) => {
  const t = size / CEIL_TILES;
  g.fillStyle = grey(150); // tile face, a few mm behind the flange
  g.fillRect(0, 0, size, size);
  g.fillStyle = grey(95);
  for (let n = 0; n < size * 7; n++) g.fillRect(rnd() * size, rnd() * size, 1 + rnd(), 1);
  const bar = size / 100;
  g.fillStyle = grey(210);
  for (let i = 0; i <= CEIL_TILES; i++) {
    g.fillRect(i * t - bar * 0.5, 0, bar, size);
    g.fillRect(0, i * t - bar * 0.5, size, bar);
  }
};

// ---- stairs: terrazzo (matches Shinjuku's vertical_hero treads, docs/visual/vertical-gap.md item 5) ---------------

/** Light terrazzo stair treads: a pale cement ground with fine grey and warm aggregate chips. */
const stairPaint: Paint = (g, size, rnd) => {
  g.fillStyle = "#c7c2b8";
  g.fillRect(0, 0, size, size);
  // faint cloudiness in the ground, then the chips on top
  for (let n = 0; n < 160; n++) {
    const x = rnd() * size, y = rnd() * size, r = size * (0.02 + rnd() * 0.06);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, rnd() < 0.5 ? "rgba(225,220,210,0.08)" : "rgba(120,114,104,0.08)");
    gr.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  speckle(g, size, rnd, size * 22, 0.55, "#a49c8f", "#6f6a63");
  speckle(g, size, rnd, size * 6, 0.45, "#e8e4dc", "#8a7a66");
};

const stairHeightPaint: Paint = (g, size, rnd) => {
  g.fillStyle = grey(128);
  g.fillRect(0, 0, size, size);
  for (let n = 0; n < size * 40; n++) {
    g.fillStyle = grey(70 + rnd() * 120);
    const r = 0.8 + rnd() * 1.6;
    g.fillRect(rnd() * size, rnd() * size, r, r);
  }
};

// ---- shader patches ----------------------------------------------------------------------------------------
// All lit surfaces are lit by a baked lightmap, which carries no normal-dependent shading. These patches add:
//  * relief shading: the perturbed normal re-weights the baked irradiance as if lit from above-front, so grout,
//    seams and grain show as relief and not only in the (dim) environment reflection;
//  * floor: large-scale tone drift that breaks the 2.4 m texture repeat;
//  * wall / column: large-format panel cladding drawn analytically (crisp seams at any distance, no texture
//    memory) measured from the *local floor* (see geomattrs.ts), with a skirting or a stainless kick plate;
//  * stairs: a non-slip nosing strip on each tread's front edge.

const GLSL_COMMON = /* glsl */ `
varying vec3 vWP;
float gtHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float gtNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gtHash(i), gtHash(i + vec2(1.0, 0.0)), f.x), mix(gtHash(i + vec2(0.0, 1.0)), gtHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// Surface gradient (per metre, tangent to the surface) of a scalar field s, after Mikkelsen's bump mapping.
vec3 gtGrad(vec3 N, vec3 P, float s) {
  vec3 dpx = dFdx(P), dpy = dFdy(P);
  vec3 r1 = cross(dpy, N), r2 = cross(N, dpx);
  float det = dot(dpx, r1);
  return (dFdx(s) * r1 + dFdy(s) * r2) / (abs(det) < 1e-12 ? 1e-12 : det);
}
// Gaussian groove of half-width w and depth d around the nearest multiple of P. Returns (coverage, dH/dc);
// the groove widens to the pixel footprint (fw) with its depth scaled down, so it never aliases.
vec2 gtSeam(float c, float P, float w, float depth, float fw) {
  float x = c - P * floor(c / P + 0.5);
  float we = max(w, fw * 0.8);
  float g = exp(-(x * x) / (we * we));
  float amp = w / we;
  return vec2(g * amp, depth * amp * 2.0 * x / (we * we) * g);
}
`;

/** The lightmap balance never lifts a surface's final linear luminance past this (bloom threshold is 1.0). */
const BALANCE_KNEE = 0.9;
const glslReliefEnd = (relief: number, gain: number, evenCeilingFill: boolean) => /* glsl */ `
#include <lights_fragment_end>
${evenCeilingFill ? `#ifdef USE_LIGHTMAP
reflectedLight.indirectDiffuse += diffuseColor.rgb * 0.15;
#endif` : ""}
{
  vec3 gtUp = normalize(viewMatrix[1].xyz);
  vec3 gtL = normalize(gtUp * 0.75 + vec3(0.25, 0.0, 0.65));
  reflectedLight.indirectDiffuse *= max(1.0 + ${relief.toFixed(3)} * dot(normal - nonPerturbedNormal, gtL), 0.0);
  reflectedLight.indirectSpecular *= gtEnvBoost;
}
${gain === 1 ? "" : `#ifdef USE_LIGHTMAP
{
  // Lightmap balance with a soft knee, applied last: dark baked diffuse gets the full gain, tapering so the
  // boost only fills headroom up to the knee in the FINAL sum (after relief and every other term); a surface
  // already brighter than the knee keeps its own value.
  const float G = ${gain.toFixed(3)}, K = ${BALANCE_KNEE.toFixed(3)};
  const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
  float gtD = dot(reflectedLight.indirectDiffuse, Y);
  float gtS = dot(reflectedLight.directDiffuse + reflectedLight.directSpecular + reflectedLight.indirectSpecular + totalEmissiveRadiance, Y);
  float gtK = K - gtS;
  if (gtK > 0.0 && gtD > 1e-5) {
    float gtD1 = max(gtD, G * gtD / (1.0 + (G - 1.0) * gtD / gtK));
    reflectedLight.indirectDiffuse *= gtD1 / gtD;
  }
}
#endif`}
`;

interface CladSpec {
  /** Panel width and height (m). */
  pw: number;
  ph: number;
  /** Seam half-width and depth (m). */
  seamW: number;
  seamD: number;
  /** Height of the kick plate / skirting above the local floor (m). */
  kick: number;
  steel: boolean;
  /** Per-panel tone amplitude, in-panel mottle amplitude, seam darkening. */
  tone: number;
  mottle: number;
  seamDark: number;
  /** Faint accent band (height range above the floor, linear tint) or null. */
  band: [number, number, [number, number, number]] | null;
  /** Skirting colour (linear), used when the kick is not stainless. */
  skirt: [number, number, number];
  /** Extra environment reflection on the stainless plate. */
  steelEnv: number;
  /** Fine stone grain amplitude. */
  grain: number;
  /** Specular-only environment boost on the panels (envMapIntensity also lifts the diffuse, which the bake owns). */
  panelEnv: number;
}

const f4 = (n: number) => n.toFixed(4);
const v3 = (c: [number, number, number]) => `vec3(${f4(c[0])}, ${f4(c[1])}, ${f4(c[2])})`;

function cladGlsl(c: CladSpec, centralWall: boolean): string {
  const bandUse = centralWall ? "(useF - central)" : "useF";
  const band = c.band
    ? /* glsl */ `
  float bd = smoothstep(${f4(c.band[0])} - fw.y, ${f4(c.band[0])} + fw.y, hh) * (1.0 - smoothstep(${f4(c.band[1])} - fw.y, ${f4(c.band[1])} + fw.y, hh)) * ${bandUse};
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * ${v3(c.band[2])}, bd);
  vec2 b0 = gtSeam(hh - ${f4(c.band[0])}, 100.0, ${f4(c.seamW * 0.7)}, ${f4(c.seamD * 0.7)}, fw.y) * ${bandUse};
  vec2 b1 = gtSeam(hh - ${f4(c.band[1])}, 100.0, ${f4(c.seamW * 0.7)}, ${f4(c.seamD * 0.7)}, fw.y) * ${bandUse};
  sV += vec2(0.0, b0.y + b1.y);
  seam = clamp(seam + (b0.x + b1.x) * 0.6, 0.0, 1.0);`
    : "";
  const kick = c.steel
    ? /* glsl */ `
  float brush = mix(0.5, gtNoise(vec2(pc.x * 2.5, pc.y * 520.0)) * 0.6 + gtNoise(vec2(pc.x * 9.0, pc.y * 130.0)) * 0.4, 1.0 - smoothstep(0.0006, 0.004, fw.y));
  float vgrad = mix(1.0, 0.72, smoothstep(0.0, ${f4(c.kick)}, pc.y)); // darker toward the top edge: reflects the column above
  vec3 steel = vec3(0.50, 0.53, 0.57) * (0.7 + 0.6 * brush) * vgrad;
  diffuseColor.rgb = mix(diffuseColor.rgb, steel, kickM);
  metalnessFactor = mix(metalnessFactor, 0.8, kickM);
  roughnessFactor = mix(roughnessFactor, 0.28 + 0.14 * brush, kickM);
  gtEnvBoost = mix(1.0, ${f4(c.steelEnv)} * (0.6 + 0.8 * brush), kickM);`
    : /* glsl */ `
  diffuseColor.rgb = mix(diffuseColor.rgb, ${centralWall ? `mix(${v3(c.skirt)}, vec3(.075, .061, .046), central)` : v3(c.skirt)} * (0.9 + 0.2 * gtNoise(pc * vec2(1.5, 30.0))), kickM);
  roughnessFactor = mix(roughnessFactor, 0.5, kickM);`;
  const seamWidth = centralWall ? "seamW" : f4(c.seamW);
  const seamDark = centralWall ? `mix(${f4(c.seamDark)}, .58, central)` : f4(c.seamDark);
  return /* glsl */ `
float gtEnvBoost = ${f4(c.panelEnv)};
{
  vec2 pc = vPanelUv;
  float useF = vFloorOk * vVert;
  vec2 fw = fwidth(pc);
  float fwm = max(fw.x, fw.y);
  ${centralWall ? `float central = gtCentralBlend() * useF;
  float hh = pc.y - useF * mix(${f4(c.kick)}, .30, central);
  float seamW = mix(${f4(c.seamW)}, .005, central);` : `float hh = pc.y - useF * ${f4(c.kick)};`}
  float kickM = useF * (1.0 - smoothstep(-fw.y, fw.y, hh));
  float aaD = 1.0 - smoothstep(0.02, 0.07, fwm);

  vec2 sU = mix(gtSeam(pc.x, ${f4(c.pw)}, ${seamWidth}, ${f4(c.seamD)}, fw.x), gtSeam(pc.x, ${f4(c.pw * 2)}, ${seamWidth}, ${f4(c.seamD)}, fw.x), kickM);
  vec2 sV = gtSeam(hh, ${f4(c.ph)}, ${seamWidth}, ${f4(c.seamD)}, fw.y) * step(-0.02, hh);
  float seam = clamp(sU.x + sV.x, 0.0, 1.0);

  vec2 id = vec2(floor(pc.x / ${f4(c.pw)}), floor(max(hh, 0.0) / ${f4(c.ph)}));
  float t1 = gtHash(id + vec2(3.7, 1.3)), t2 = gtHash(id + vec2(8.1, 5.9));
  vec3 tone = vec3(1.0 + (t1 - 0.5) * ${f4(c.tone)}) * vec3(1.0 + (t2 - 0.5) * 0.03, 1.0, 1.0 - (t2 - 0.5) * 0.03);
  float mott = gtNoise(pc * vec2(4.0, 3.0) + id * 17.0) * 0.6 + gtNoise(pc * 17.0 + id * 5.0) * 0.4;
  tone *= 1.0 + (mott - 0.5) * ${f4(c.mottle)} * aaD;
  tone *= mix(1.0, mix(0.84, 1.0, smoothstep(0.0, 0.8, pc.y)), useF); // scuffed where bags and shoes reach
  // stone / enamel grain, only while a texel is bigger than a pixel's footprint
  float grain = gtHash(floor(pc * 190.0)) * 0.5 + gtHash(floor(pc * 61.0 + 7.0)) * 0.5;
  tone *= 1.0 + (grain - 0.5) * ${f4(c.grain)} * (1.0 - smoothstep(0.0015, 0.006, fwm));
  diffuseColor.rgb *= tone;
  // panels are never perfectly flat: a faint per-panel tilt and bow makes each one catch the light differently
  vec2 pf = fract(vec2(pc.x / ${f4(c.pw)}, max(hh, 0.0) / ${f4(c.ph)})) - 0.5;
  vec2 bow = vec2((t1 - 0.5) * 0.03 - pf.x * (t2 - 0.5) * 0.05, (t2 - 0.5) * 0.03 - pf.y * (t1 - 0.5) * 0.05) * (1.0 - kickM);
  ${band}
  ${centralWall ? "diffuseColor.rgb *= mix(vec3(1.0), vec3(1.28, 1.13, .86), central);\n  " : ""}diffuseColor.rgb *= 1.0 - ${seamDark} * seam;
  ${kick}

  vec3 gU = gtGrad(normal, -vViewPosition, pc.x);
  vec3 gV = gtGrad(normal, -vViewPosition, pc.y);
  normal = normalize(normal - ((sU.y + bow.x) * gU + (sV.y + bow.y) * gV));
}
`;
}

const STAIR_NOSE_W = 0.045;
const stairGlsl = /* glsl */ `
float gtEnvBoost = 1.0;
{
  float d = vNose;
  float fwn = fwidth(d);
  float onT = 1.0 - vVert;
  float strip = (1.0 - smoothstep(${f4(STAIR_NOSE_W)} - fwn, ${f4(STAIR_NOSE_W)} + fwn, d)) * onT;
  float aa = 1.0 - smoothstep(0.004, 0.012, fwn);
  float rp = 0.0125, ph = 6.2831853 * d / rp;
  float ribAmp = 0.0016 * strip * aa;
  float dHdd = -ribAmp * 0.5 * (6.2831853 / rp) * sin(ph);
  float ge = (d - ${f4(STAIR_NOSE_W)}) / 0.0016;
  float groove = exp(-ge * ge) * onT;
  dHdd += 0.0022 * groove * 2.0 * ge / 0.0016 * aa;
  // each step reads as its own slab
  float stepId = floor(vWP.y / 0.16 + 0.5);
  diffuseColor.rgb *= 1.0 + (gtHash(vec2(stepId, 4.0)) - 0.5) * 0.07;
  vec3 nose = vec3(0.44, 0.41, 0.33) * (0.80 + 0.4 * mix(0.5, 0.5 + 0.5 * cos(ph), aa));
  diffuseColor.rgb = mix(diffuseColor.rgb, nose, strip);
  diffuseColor.rgb *= 1.0 - 0.45 * groove * aa;
  roughnessFactor = mix(roughnessFactor, 0.85, strip);
  // enamel risers (#dbdbd6, as Shinjuku): vertical faces drop the terrazzo for a smooth light face
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.708, 0.708, 0.672), vVert);
  roughnessFactor = mix(roughnessFactor, 0.3, vVert);
  normal = normalize(normal - dHdd * gtGrad(normal, -vViewPosition, d));
}
`;

const floorGlsl = /* glsl */ `
float gtEnvBoost = 1.0;
{
  vec2 q = vWP.xz;
  float aaM = 1.0 - smoothstep(0.1, 0.5, max(fwidth(q.x), fwidth(q.y)));
  float m1 = gtNoise(q * 0.07), m2 = gtNoise(q * 0.33 + 11.0), m3 = gtNoise(q * 1.9 + 3.0);
  diffuseColor.rgb *= 1.0 + 0.07 * (m1 - 0.5) + 0.05 * (m2 - 0.5) + 0.03 * (m3 - 0.5) * aaM;
  roughnessFactor = clamp(roughnessFactor * (1.0 + 0.5 * (m2 - 0.5)), 0.05, 1.0);
}
`;

type Kind = "floor" | "wall" | "column" | "ceiling" | "stairs";

function patchLit(m: THREE_NS.MeshStandardMaterial, kind: Kind, relief: number, clad?: CladSpec, evenCeilingFill = false, centralWall = false) {
  const isClad = kind === "wall" || kind === "column";
  const gain = LIGHTMAP_BALANCE[kind === "column" ? "barriers" : kind] ?? 1;
  const isStair = kind === "stairs";
  const vHead = `varying vec3 vWP;
${isClad ? "attribute float aFloorY;\nvarying vec2 vPanelUv;\nvarying float vFloorOk;\nvarying float vVert;" : ""}
${isStair ? "attribute float aNose;\nvarying float vNose;\nvarying float vVert;" : ""}`;
  const vBody = `vec3 gtW = (modelMatrix * vec4(transformed, 1.0)).xyz;
vWP = gtW;
${isClad ? `float gtOk = step(-500.0, aFloorY);
vFloorOk = gtOk;
vVert = 1.0 - step(0.5, abs(normal.y));
vPanelUv = vec2(uv.x, mix(uv.y, gtW.y - aFloorY, gtOk * vVert));` : ""}
${isStair ? "vNose = aNose;\nvVert = 1.0 - step(0.5, abs(normal.y));" : ""}`;
  const fHead = GLSL_COMMON + (isClad ? "varying vec2 vPanelUv;\nvarying float vFloorOk;\nvarying float vVert;\n" : "") + (isStair ? "varying float vNose;\nvarying float vVert;\n" : "");
  const fBody = isClad && clad ? cladGlsl(clad, centralWall) : isStair ? stairGlsl : kind === "floor" ? floorGlsl : "float gtEnvBoost = 1.0;\n";
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>\n${vHead}`)
      .replace("#include <project_vertex>", `#include <project_vertex>\n${vBody}`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\n${fHead}`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${fBody}`)
      .replace("#include <lights_fragment_end>", glslReliefEnd(relief, gain, evenCeilingFill));
  };
  m.customProgramCacheKey = () => `gteki-ikebukuro-${kind}-3${evenCeilingFill ? "-even-fill" : ""}`;
}

const WALL_CLAD: CladSpec = {
  pw: 1.2, ph: 0.6, seamW: 0.0022, seamD: 0.0025, kick: 0.1, steel: false,
  tone: 0.06, mottle: 0.07, seamDark: 0.32, band: [1.02, 1.14, [0.92, 0.935, 0.95]],
  skirt: [0.27, 0.255, 0.23], steelEnv: 1, grain: 0.03, panelEnv: 1.5,
};
const COLUMN_CLAD: CladSpec = {
  pw: 0.6, ph: 0.9, seamW: 0.0025, seamD: 0.003, kick: 0.18, steel: true,
  tone: 0.05, mottle: 0.06, seamDark: 0.4, band: null,
  skirt: [0.1, 0.1, 0.1], steelEnv: 6, grain: 0.07, panelEnv: 2.5,
};

/** Environment-reflection strength per role (scene.ts assigns the shared envMap). */
/**
 * Baked-light balance per role (multiplies the lightmap intensity). The bake lights mostly the floor under
 * the downlights; real passages read bright because enamel walls, cladding and ceiling panels get wall-wash
 * and floor bounce the bake underestimates. Applied in the lit shader with a soft knee (BALANCE_KNEE), so no
 * boosted surface crosses the bloom threshold. Presentation only; the floor (and with it exposure) is unchanged.
 */
export const LIGHTMAP_BALANCE: Record<string, number> = { wall: 2.0, barriers: 1.9, ceiling: 2.0 };

export const ENV_INTENSITY: Record<string, number> = { floor: 0.35, ceiling: 0.05, transport: 0.9, wall: 0.2, barriers: 0.2, stairs_ramps: 0.2, floor_elements: 0.2 };

/** Generic lit shopfront: mullions and a warm interior gradient (no brands). */
const shopPaint: Paint = (g, size, rnd) => {
  const grd = g.createLinearGradient(0, 0, 0, size);
  grd.addColorStop(0, "#fff1d6");
  grd.addColorStop(0.55, "#f4c98f");
  grd.addColorStop(1, "#b98953");
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < 18; i++) {
    g.fillStyle = `rgba(${120 + rnd() * 80},${80 + rnd() * 60},${50 + rnd() * 50},0.35)`;
    g.fillRect(rnd() * size, size * (0.45 + rnd() * 0.4), 10 + rnd() * 40, 20 + rnd() * 60);
  }
  g.fillStyle = "#3a352e";
  for (let i = 0; i <= 2; i++) g.fillRect(i * (size / 2) - 3, 0, 6, size);
};

/**
 * Daylight gain for street openings (linear, before ACES). The explorer's bloom keys on linear values above
 * 0.85, so the old 2.4 put the whole opening far over threshold and flooded every exit stair top.
 */
const SKY_GAIN = 1.0;

/**
 * Street opening at the top of an exit stair. Seen from below it is daylight, bright enough to read as
 * the way out, with only a soft halo under the explorer's bloom. Seen from above, once you stand at street
 * level, it is the pavement around the stairwell: neutral and below the bloom threshold, so the
 * destination stair stays readable on arrival.
 */
function skyMaterial(THREE: ThreeNS) {
  const m = new THREE.MeshBasicMaterial({ color: 0xffffff, side: roleSide(THREE, "portal_sky") });
  const uniforms = { uSky: { value: new THREE.Color(0.86, 0.92, 1.0).multiplyScalar(SKY_GAIN) }, uStreet: { value: new THREE.Color(0.26, 0.255, 0.245) } };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWorldP;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvWorldP = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWorldP;\nuniform vec3 uSky;\nuniform vec3 uStreet;")
      .replace(
        "vec4 diffuseColor = vec4( diffuse, opacity );",
        // cameraPosition is not uploaded for MeshBasicMaterial: recover the eye from the view matrix.
        `vec3 eye = -transpose(mat3(viewMatrix)) * viewMatrix[3].xyz;
        float above = smoothstep(-0.05, 0.05, eye.y - vWorldP.y);
        vec4 diffuseColor = vec4( mix(uSky, uStreet, above), opacity );`,
      );
  };
  m.customProgramCacheKey = () => "gteki-ikebukuro-sky-1";
  return m;
}

/**
 * Box-filtered periodic bar (period 1, half-width hw, centred on integers) averaged over a footprint of
 * width w. Exact integral of the pulse train, so it converges to the duty cycle 2 * hw as w grows.
 */
const GLSL_PULSE = `
float gtPulse(float x, float hw, float w) {
  w = max(w, 1e-3);
  float a = x - 0.5 * w, b = x + 0.5 * w;
  float na = floor(a + 0.5), nb = floor(b + 0.5);
  float ca = clamp(fract(a + 0.5) - 0.5, -hw, hw), cb = clamp(fract(b + 0.5) - 0.5, -hw, hw);
  return ((nb - na) * 2.0 * hw + cb - ca) / w;
}`;

function beyondMaterial(THREE: ThreeNS) {
  const m = new THREE.MeshBasicMaterial({ color: 0xffffff, side: roleSide(THREE, "portal_beyond") });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 band;\nvarying vec2 vBand;\nvarying vec3 vWorldP;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvBand = band;\nvWorldP = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec2 vBand;\nvarying vec3 vWorldP;\n${GLSL_PULSE}`)
      .replace(
        "vec4 diffuseColor = vec4( diffuse, opacity );",
        // cameraPosition is not uploaded for basic materials; recover the eye from the view matrix.
        // All plane intersections and derivatives are computed unconditionally (uniform control flow);
        // only the shaded results are selected.
        `vec3 eye = -transpose(mat3(viewMatrix)) * viewMatrix[3].xyz;
        vec3 rd = normalize(vWorldP - eye);
        float H = max(vBand.y - vBand.x, 0.5);
        float ady = abs(rd.y);
        bool down = rd.y < 0.0;
        // Floor and ceiling hits (denominator-guarded) and the mirrored floor ray up to the ceiling.
        float tF = max((vBand.x - vWorldP.y) / min(rd.y, -0.004), 0.0);
        float tC = max((vBand.y - vWorldP.y) / max(rd.y, 0.004), 0.0);
        vec2 hF = vWorldP.xz + rd.xz * tF;
        vec2 hC = vWorldP.xz + rd.xz * tC;
        float tc = H / max(ady, 0.004);
        vec2 hR = hF + rd.xz * tc;
        vec2 qF = hF / 0.6, qC = hC / 0.6;
        vec2 qL = hC / vec2(2.4, 3.0), qR = hR / vec2(2.4, 3.0);
        vec2 wF = max(fwidth(qF), 1e-3), wC = max(fwidth(qC), 1e-3);
        vec2 wL = max(fwidth(qL), 1e-3), wRd = fwidth(qR);
        float t = down ? tF : tC;
        // Readable depth is short: legible for the first few metres, then it sinks into dim, featureless
        // dark by about 18 m, so it reads as "the station continues" and not as a hall of any size.
        float vis = smoothstep(1.0 / 18.0, 1.0 / 3.0, 1.0 / max(t, 0.01)); // even in screen space (~1/t)
        vis *= smoothstep(0.004, 0.06, ady);
        // Distant dark with a faint gradient (brighter toward the horizon line, darker at the extremes).
        vec3 farc = vec3(0.026, 0.028, 0.031) + vec3(0.03, 0.029, 0.027) * exp(-ady * 22.0);
        float hh = clamp((vWorldP.y - vBand.x) / H, 0.0, 1.0);
        float vig = 1.0 - 0.3 * pow(abs(hh - 0.45) * 2.0, 2.0);
        // Lamp dimensions in cell units (cells 2.4 m by 3.0 m): 0.34 m wide, 1.9 m long.
        const float lampX = 0.07, lampY = 0.32;
        // Floor: the station's own tile scale and brightness at the opening plane, then falloff.
        vec2 fF = fract(qF);
        float grout = 1.0 - smoothstep(0.035, 0.035 + wF.x, fF.x) * smoothstep(0.035, 0.035 + wF.y, fF.y);
        grout *= 1.0 - smoothstep(0.1, 0.4, max(wF.x, wF.y));
        vec3 floorC = mix(vec3(0.31, 0.30, 0.28), vec3(0.23, 0.222, 0.208), grout * exp(-tF / 5.0));
        // Glossy reflection of the ceiling fixtures, blurred with path length, strongest at grazing.
        vec2 wR = wRd * 0.75 + vec2(0.05 * (tF + tc) + 0.03) / vec2(2.4, 3.0);
        float refl = gtPulse(qR.x, lampX, wR.x) * gtPulse(qR.y, lampY, wR.y);
        float fres = 0.04 + 0.96 * pow(1.0 - ady, 5.0);
        floorC += vec3(1.0, 0.97, 0.9) * refl * fres * 0.8 * (1.0 - smoothstep(2.0, 14.0, tF + 0.5 * tc));
        // Ceiling: tile seams at the station's panel scale plus linear fixtures receding in rows.
        vec2 fC = fract(qC);
        float seam = 1.0 - smoothstep(0.02, 0.02 + wC.x, fC.x) * smoothstep(0.02, 0.02 + wC.y, fC.y);
        seam *= 1.0 - smoothstep(0.1, 0.4, max(wC.x, wC.y));
        vec3 ceilC = mix(vec3(0.13, 0.126, 0.118), vec3(0.07, 0.068, 0.064), seam * exp(-tC / 5.0));
        float lamp = gtPulse(qL.x, lampX, wL.x) * gtPulse(qL.y, lampY, wL.y);
        // Averaged (unresolved) fixtures stay under the bloom threshold (luminance 0.92); the extra core
        // emission is gated by resolution, so only fixtures resolved on both axes exceed it.
        float res = 1.0 - smoothstep(0.5, 1.0, max(wL.x / (2.0 * lampX), wL.y / (2.0 * lampY)));
        const vec3 lampC = vec3(1.0, 0.97, 0.91);
        ceilC = mix(ceilC, lampC * 0.95, lamp) + lampC * (0.75 * res * lamp);
        vec3 near = down ? floorC : ceilC;
        vec3 col = mix(farc * vig, near, vis);
        vec4 diffuseColor = vec4(col * diffuse, opacity);`,
      );
  };
  m.customProgramCacheKey = () => "gteki-ikebukuro-beyond-7";
  return m;
}

/** Interior visible through the two Central survey caps, with the cap still writing its own depth. */
function centralMouthMaterial(THREE: ThreeNS) {
  const m = new THREE.MeshBasicMaterial({ side: roleSide(THREE, "portal_beyond"), fog: false });
  m.onBeforeCompile = (sh) => {
    const varyings = "varying vec2 vBand; varying vec3 vWorldP; varying vec4 vMouth;";
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>\nattribute vec2 band; attribute vec4 mouth;\n${varyings}`)
      .replace("#include <project_vertex>", `#include <project_vertex>
        vBand = band;
        vWorldP = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vMouth = mouth;`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\n${varyings}\n${GLSL_PULSE}`)
      .replace("vec4 diffuseColor = vec4( diffuse, opacity );", `
        vec3 eye = -transpose(mat3(viewMatrix)) * viewMatrix[3].xyz;
        vec2 offset = vWorldP.xz - eye.xz;
        vec2 right = vMouth.zw;
        float width = abs(vMouth.y);
        bool west = vMouth.y < 0.0;
        float height = vBand.y - vBand.x;
        float y = vWorldP.y - vBand.x;
        float gap = max(0.1, abs(dot(offset, vec2(right.y, -right.x))));
        // Retain view-dependent parallax while giving the first bays enough screen space
        // to read from the west end of the long eastbound sightline.
        float focal = min(gap, west ? 6.0 : 4.6);
        float mid = 0.42 * height;
        vec2 local = vec2(vMouth.x, y - mid);
        vec2 ray = local / focal + vec2(dot(offset, right) - local.x, mid + vBand.x - eye.y) / gap;

        float end = west ? 8.5 : 12.0;
        float bendAt = 3.5;
        float bend = west ? 0.34 : 0.0; // NW from Central towards the west hall
        float tFloor = y / max(-ray.y, 0.001);
        float tCeil = (height - y) / max(ray.y, 0.001);
        float signX = ray.x < 0.0 ? -1.0 : 1.0;
        float tWall = (width - signX * local.x) / max(abs(ray.x), 0.001);
        if (tWall > bendAt) {
          float atBend = local.x + ray.x * bendAt;
          float slope = ray.x - bend;
          signX = slope < 0.0 ? -1.0 : 1.0;
          tWall = bendAt + (width - signX * atBend) / max(abs(slope), 0.001);
        }
        float t = min(end, min(tWall, min(tFloor, tCeil)));
        float x = local.x + ray.x * t - bend * max(0.0, t - bendAt);

        // Neutral ceiling panels and recessed troffers above the warm stone tile floor.
        vec2 grid = vec2(x, t) / 0.6;
        vec2 cell = vec2(x / 2.4, (t - 1.35) / 3.0);
        vec2 gw = fwidth(grid), cw = fwidth(cell);
        float joint = max(gtPulse(grid.x, 0.021, gw.x), gtPulse(grid.y, 0.021, gw.y));
        float lamp = gtPulse(cell.x, 0.085, cw.x) * gtPulse(cell.y, 0.24, cw.y);
        float edge = smoothstep(0.72, 1.0, abs(x) / width);
        vec3 floorColor = vec3(0.38, 0.356, 0.309) * (1.0 - 0.12 * joint - 0.17 * edge);
        vec3 ceilingColor = vec3(0.48) * (1.0 - 0.14 * joint - 0.15 * edge);
        ceilingColor = mix(ceilingColor, vec3(0.97), lamp);
        float wallY = clamp((y + ray.y * t) / height, 0.0, 1.0);
        float bay = gtPulse(cell.y, 0.015, cw.y);
        vec3 wallColor = vec3(0.37, 0.345, 0.29) *
          mix(0.59, 1.0 - 0.16 * bay, smoothstep(0.0, 0.27, wallY));
        vec3 surface = t == tWall ? wallColor : (ray.y < 0.0 ? floorColor : ceilingColor);
        vec3 litDistance = vec3(0.31, 0.30, 0.275);
        vec4 diffuseColor = vec4(mix(surface, litDistance, smoothstep(0.56 * end, end, t)), opacity);`);
  };
  m.customProgramCacheKey = () => "gteki-ikebukuro-central-mouth";
  return m;
}

type CentralApproach = "east" | "west" | null;

/** Keep the surveyed passage finishes visible along the distant Central B1 sightlines. */
function lightCentralApproach(material: THREE_NS.Material, role: string) {
  const compile = material.onBeforeCompile;
  const cacheKey = material.customProgramCacheKey;
  const baseKey = cacheKey.call(material);
  const fixture = role === "light_fixtures";
  const position = fixture ? "vCentralEastPosition" : "vWP";
  const eastDistant = fixture ? "vec3 distant = min(centralEastUnfogged, vec3(1.15));" : `
          vec3 litTone = linearToOutputTexel(vec4(.34, .33, .31, 1.0)).rgb;
          float fade = mix(.25, .56, smoothstep(18.0, 86.0, along));
          vec3 distant = mix(centralEastUnfogged, litTone, fade);`;
  const westTone = role === "ceiling" ? ".41, .41, .41" : role === "floor" ? ".36, .34, .30" : ".31, .29, .25";
  const westDistant = fixture ? "vec3 distant = min(centralEastUnfogged, vec3(1.15));" : `
          vec3 litTone = linearToOutputTexel(vec4(${westTone}, 1.0)).rgb;
          float fade = mix(.24, .68, smoothstep(92.0, 204.0, along));
          vec3 distant = mix(centralEastUnfogged, litTone, fade);`;
  const approachCompile = (direction: "east" | "west"): THREE_NS.Material["onBeforeCompile"] => (shader, renderer) => {
    compile.call(material, shader, renderer);
    if (fixture) {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCentralEastPosition;")
        .replace("#include <project_vertex>", `#include <project_vertex>
          vCentralEastPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCentralEastPosition;");
    }
    const p = role === "portal_beyond" ? "vWorldP" : position;
    shader.fragmentShader = shader.fragmentShader.replace("#include <fog_fragment>", `
      #ifdef USE_FOG
        vec3 centralEastUnfogged = gl_FragColor.rgb;
      #endif
      #include <fog_fragment>
      #ifdef USE_FOG
        ${direction === "east" ? `
        // The C1 sightline reaches surveyed floor, walls and soffits well before the cap.
        if (${position}.x > -8.0 && fogFactor > 0.0) {
          const vec2 east = vec2(.920, .392);
          const vec2 across = vec2(-.392, .920);
          vec3 eye = -transpose(mat3(viewMatrix)) * viewMatrix[3].xyz;
          float eyeAlong = dot(eye.xz, east);
          float eyeAcross = abs(dot(eye.xz, across) + 52.0);
          float facing = dot(-vec2(viewMatrix[0].z, viewMatrix[2].z), east);
          float approach = (1.0 - smoothstep(-47.0, -29.0, eyeAlong)) *
            (1.0 - smoothstep(7.0, 13.0, eyeAcross)) * smoothstep(.3, .6, facing);
          float along = dot(${position}.xz, east);
          float side = abs(dot(${position}.xz, across) + 52.0);
          float band = smoothstep(-25.0, -3.0, along) * (1.0 - smoothstep(86.0, 103.0, along)) *
            (1.0 - smoothstep(8.0, 12.0, side)) *
            smoothstep(27.35, 27.74, ${position}.y) * (1.0 - smoothstep(31.3, 31.9, ${position}.y));
          ${eastDistant}
          gl_FragColor.rgb = mix(gl_FragColor.rgb, distant, approach * band * fogFactor);
        }` : `
        // C3 looks under the west wayfinding band into the surveyed B1 passage.
        if (${p}.x < -53.0 && fogFactor > 0.0) {
          const vec2 west = vec2(-.927, -.375);
          const vec2 across = vec2(-.375, .927);
          vec3 eye = -transpose(mat3(viewMatrix)) * viewMatrix[3].xyz;
          float facing = dot(-vec2(viewMatrix[0].z, viewMatrix[2].z), west);
          float approach = smoothstep(5.0, 22.0, eye.x) *
            (1.0 - smoothstep(6.0, 13.0, abs(dot(eye.xz, across) + 53.0))) *
            smoothstep(.55, .85, facing);
          float along = dot(${p}.xz, west);
          float side = abs(dot(${p}.xz, across) + 54.0);
          float band = smoothstep(76.0, 87.0, along) * (1.0 - smoothstep(10.0, 16.0, side)) *
            smoothstep(27.35, 27.75, ${p}.y) * (1.0 - smoothstep(31.15, 31.8, ${p}.y));
          ${westDistant}
          gl_FragColor.rgb = mix(gl_FragColor.rgb, distant, approach * band * fogFactor);
        }`}
      #endif`);
  };
  const variants = { east: approachCompile("east"), west: approachCompile("west") };
  return (direction: CentralApproach) => {
    material.onBeforeCompile = direction ? variants[direction] : compile;
    material.customProgramCacheKey = direction ? () => `${baseKey}-central-${direction}-approach` : cacheKey;
    material.needsUpdate = true;
  };
}

export interface StationMaterials {
  byRole: Record<string, THREE_NS.Material> & { light_fixtures: THREE_NS.MeshBasicMaterial };
  setCentralWallFinish(): void;
  centralApproach(): (direction: CentralApproach) => void;
  setLightmap(tex: THREE_NS.Texture | null, intensity: number): void;
  dispose(): void;
}

/**
 * Material parameters from a finish pack (scene/finishes.ts). With a roughness map the factor is 1, as for the
 * canvas floor; without one it is `roughness`. The pack's colour tints its textures. A pack with no albedo keeps
 * `color` (the role's own base colour) unless the pack sets one.
 */
function fromPack(pack: FinishPack, roughness: number, color?: number): THREE_NS.MeshStandardMaterialParameters {
  return {
    ...(pack.map ? { map: pack.map } : {}),
    ...(pack.normalMap ? { normalMap: pack.normalMap } : {}),
    ...(pack.roughnessMap ? { roughnessMap: pack.roughnessMap, roughness: 1 } : { roughness }),
    ...(pack.color !== null ? { color: pack.color } : color !== undefined && !pack.map ? { color } : {}),
  };
}

/**
 * Surface materials per mesh role. `packs` swaps a role's procedural texture for a kit texture set; a role
 * without a pack (and so an empty `packs`) builds exactly the procedural material. Pack textures are owned
 * by the caller (LoadedFinishes.dispose), not by this object.
 */
export function createMaterials(THREE: ThreeNS, mobile: boolean, packs: FinishPacks = {}, previewNext = false): StationMaterials {
  const size = mobile ? 512 : 1024;
  const evenCeilingFill = previewNext && !mobile;
  const half = size / 2;
  const tex: THREE_NS.Texture[] = [];
  const keep = <T extends THREE_NS.Texture>(t: T) => (tex.push(t), t);
  // Procedural textures are only painted for roles without a pack.
  const proc = <T>(role: keyof FinishPacks, make: () => T): T | null => (packs[role] ? null : make());
  const floorMap = proc("floor", () => keep(canvasTexture(THREE, size, 2.4, floorPaint(false), 11)));
  const floorRough = proc("floor", () => keep(canvasTexture(THREE, half, 2.4, floorPaint(true), 11, false)));
  const ceilMap = proc("ceiling", () => keep(canvasTexture(THREE, size, 2.4, ceilingPaint, 31)));
  const stairMap = proc("stairs_ramps", () => keep(canvasTexture(THREE, half, 1.2, stairPaint, 41)));
  const shopMap = proc("shopfront", () => keep(canvasTexture(THREE, 256, 2.4, shopPaint, 61)));
  // Relief maps are generated from height canvases; skipped on low quality, where the shader relief is a no-op.
  const floorNormal = mobile ? null : proc("floor", () => keep(normalTexture(THREE, size, 2.4, floorHeightPaint, 12, 0.0065, 0.02)));
  const ceilNormal = mobile ? null : proc("ceiling", () => keep(normalTexture(THREE, half, 2.4, ceilingHeightPaint, 32, 0.012)));
  const stairNormal = mobile ? null : proc("stairs_ramps", () => keep(normalTexture(THREE, half, 1.2, stairHeightPaint, 42, 0.0016)));

  const lit: THREE_NS.MeshStandardMaterial[] = [];
  const std = (p: THREE_NS.MeshStandardMaterialParameters, baked = true) => {
    const m = new THREE.MeshStandardMaterial(p);
    if (baked) lit.push(m);
    return m;
  };
  const floor = std(packs.floor
    ? { ...fromPack(packs.floor, 0.4), metalness: 0, envMapIntensity: ENV_INTENSITY.floor }
    : { map: floorMap, roughnessMap: floorRough, roughness: 1, metalness: 0, normalMap: floorNormal, envMapIntensity: ENV_INTENSITY.floor });
  const wall = std(packs.wall
    ? { ...fromPack(packs.wall, 0.42, 0xdedee0), metalness: 0, side: roleSide(THREE, "wall") }
    : { color: 0xdedee0, // cooler than the warm bake, never brighter than the old 0xe2e0da (luminance 0.731 vs 0.745)
        roughness: 0.42, metalness: 0, side: roleSide(THREE, "wall") });
  const ceiling = std(packs.ceiling
    ? { ...fromPack(packs.ceiling, 0.95), side: roleSide(THREE, "ceiling") }
    : { map: ceilMap, normalMap: ceilNormal, roughness: 0.95, side: roleSide(THREE, "ceiling") });
  const stairs = std(packs.stairs_ramps ? fromPack(packs.stairs_ramps, 0.7) : { map: stairMap, normalMap: stairNormal, roughness: 0.45 });
  const barriers = std(packs.barriers
    ? { ...fromPack(packs.barriers, 0.3, 0xc6cacf), metalness: 0, side: roleSide(THREE, "barriers") }
    : { color: 0xc6cacf, roughness: 0.3, metalness: 0, side: roleSide(THREE, "barriers") });
  // One shopfront pack drives both glazed roles: the albedo is also the emissive map, as the canvas is.
  const shop = packs.shopfront
    ? { ...fromPack(packs.shopfront, 0.18), ...(packs.shopfront.map ? { emissiveMap: packs.shopfront.map } : {}) }
    : { map: shopMap, emissiveMap: shopMap };
  const shopRough = (r: number): THREE_NS.MeshStandardMaterialParameters => (packs.shopfront?.roughnessMap ? {} : { roughness: r });
  patchLit(floor, "floor", 0.9);
  patchLit(wall, "wall", 0.9, WALL_CLAD);
  patchLit(ceiling, "ceiling", 0.6, undefined, evenCeilingFill);
  patchLit(stairs, "stairs", 0.8);
  patchLit(barriers, "column", 0.9, COLUMN_CLAD);

  const byRole: StationMaterials["byRole"] = {
    floor,
    wall,
    ceiling,
    stairs_ramps: stairs,
    barriers,
    floor_elements: std({ color: 0x9b958c, roughness: 0.6 }),
    transport: std({ color: 0x9aa0a7, roughness: 0.38, metalness: 0.35 }),
    windows: std({ ...shop, emissive: 0xffffff, emissiveIntensity: 1.15, ...shopRough(0.15), side: roleSide(THREE, "windows") }, false),
    doors: std({ ...shop, emissive: 0xffffff, emissiveIntensity: 1.35, ...shopRough(0.2), side: roleSide(THREE, "doors") }, false),
    light_fixtures: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.97, 0.92).multiplyScalar(2.2) }),
    // Openings to the street at the top of exit stairs: daylight.
    portal_sky: skyMaterial(THREE),
    // Openings into spaces the open data does not model (fare areas, shops): a fogged continuation of the
    // opening's own floor and ceiling heights, ray-traced per pixel behind the opening (no geometry, no
    // layout claims), so it reads as "the station continues" with parallax instead of a flat bright wall.
    portal_beyond: beyondMaterial(THREE),
    ...(previewNext ? { central_mouth: centralMouthMaterial(THREE) } : {}),
  };
  return {
    byRole,
    setCentralWallFinish() {
      patchLit(wall, "wall", 0.9, WALL_CLAD, false, true);
    },
    centralApproach() {
      const patches = ["floor", "wall", "ceiling", "barriers", "light_fixtures"]
        .map(role => lightCentralApproach(byRole[role]!, role));
      const portal = lightCentralApproach(byRole.portal_beyond!, "portal_beyond");
      return direction => {
        for (const patch of patches) patch(direction);
        portal(direction === "west" ? direction : null);
      };
    },
    setLightmap(t, intensity) {
      for (const m of lit) {
        m.lightMap = t;
        // The bake carries fixture spill on the ceiling. Keep its tile material and fill it evenly in the preview.
        m.lightMapIntensity = evenCeilingFill && m === ceiling ? 0 : intensity;
        m.needsUpdate = true;
      }
    },
    dispose() {
      for (const m of new Set(Object.values(byRole))) m.dispose();
      for (const t of tex) t.dispose();
    },
  };
}
