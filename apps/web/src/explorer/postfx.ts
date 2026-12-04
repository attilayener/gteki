// High-quality post-processing chain for the explorer (presentation only).
//
// HDR scene (half float, MSAA) → GTAO → bloom on true highlights only → tone map (AgX) + sRGB → grade.
// Bloom keys on linear luma above the lighting plan's threshold (2.5 under the environment light, where lit
// white surfaces pass 1; 1.0 for scene-lit stations): lit surfaces stay crisp, and only emitters (fixtures,
// bright signs, daylight) get a halo. The grade adds gentle
// contrast, a vignette and dither so dark ceilings and fog never band. Everything here is renderer-neutral styling; it never changes what the scene shows.
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { FLOOR_REFLECTION_DEFAULTS, FloorReflectionPass, type FloorReflectionSettings } from "./floorReflectionPass.ts";
import { avatarDitherActive, ditherFade, sanitizeAvatarFade } from "./avatarDither.ts";
import type { GradeParams } from "./toneComp.ts";

export interface PostFxSettings {
  bloom: { strength: number; radius: number; threshold: number; emittersOnly?: boolean };
  ao: { blend: number; radius: number; distanceFallOff: number; thickness: number };
  grade: GradeParams & { vignette: number };
  msaa: number;
  /** Screen-space floor reflections (reuse GTAO's depth/normal buffers). */
  reflections: boolean;
  reflectionSettings?: FloorReflectionSettings;
}

export const POSTFX_HIGH: PostFxSettings = {
  bloom: { strength: 0.3, radius: 0.32, threshold: 2.5 },
  ao: { blend: 0.85, radius: 0.5, distanceFallOff: 1.0, thickness: 1.0 },
  grade: { contrast: 1.12, saturation: 1.2, vignette: 0.18, lift: 0.004 },
  msaa: 4,
  reflections: true,
};

export const POSTFX_SHINJUKU_V2: PostFxSettings = {
  ...POSTFX_HIGH,
  bloom: { ...POSTFX_HIGH.bloom, strength: 0 },
  ao: { ...POSTFX_HIGH.ao, blend: 0.24, radius: 0.18 },
  grade: { contrast: 1.02, saturation: 1.06, vignette: 0.025, lift: 0.004 },
  reflections: false,
};

export const POSTFX_NEXT: PostFxSettings = {
  ...POSTFX_HIGH,
  bloom: { strength: 0.16, radius: 0, threshold: 1.05, emittersOnly: true },
  ao: { ...POSTFX_HIGH.ao, blend: 0.45, radius: 0.36 },
  grade: { contrast: 1.06, saturation: 1.12, vignette: 0.06, lift: 0.036, shadowToe: 0.28 },
  reflectionSettings: { ...FLOOR_REFLECTION_DEFAULTS, blur: 2.2, emittersOnly: true },
};

const EmitterBloomShader = {
  name: "GtekiEmitterBloom",
  uniforms: { tDiffuse: { value: null }, strength: { value: 0 }, threshold: { value: 0 } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float strength, threshold;
    varying vec2 vUv;
    vec3 emitter(vec4 sampleColor) {
      float coverage = clamp(sampleColor.a - 1.0, 0.0, 1.0);
      float luma = dot(sampleColor.rgb, vec3(0.2126, 0.7152, 0.0722));
      return sampleColor.rgb * coverage * smoothstep(threshold, threshold + 0.15, luma);
    }
    void main() {
      vec4 base = texture2D(tDiffuse, vUv);
      vec2 pixel = 1.0 / vec2(textureSize(tDiffuse, 0));
      vec3 glow = vec3(0.0);
      // Full-resolution tent filter: no sample reaches beyond the adjacent eight pixels.
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          vec2 offset = vec2(float(x), float(y));
          float weight = (2.0 - abs(offset.x)) * (2.0 - abs(offset.y));
          glow += emitter(texture2D(tDiffuse, vUv + pixel * offset)) * weight;
        }
      }
      gl_FragColor = vec4(base.rgb + glow * (strength / 16.0), base.a);
    }`,
};

/** QA-only URL override; every value except 0/off/false preserves the selected tier's setting. */
export function qaPostFxSettings(search: string, base: PostFxSettings = POSTFX_HIGH): PostFxSettings {
  const value = new URLSearchParams(search).get("qaReflections")?.toLowerCase();
  return { ...base, reflections: value === "0" || value === "off" || value === "false" ? false : base.reflections };
}

/** Display-referred grade, after OutputPass (tone mapping + sRGB). */
export const GradeShader = {
  name: "GtekiGradeShader",
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uContrast: { value: 1 },
    uSaturation: { value: 1 },
    uVignette: { value: 0 },
    uLift: { value: 0 },
    uShadowToe: { value: 0 },
    uAspect: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uContrast, uSaturation, uVignette, uLift, uShadowToe, uAspect;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 col = c.rgb;
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      // Contrast pivots around mid-grey in display space; highlights and blacks keep their ends.
      col = clamp((col - 0.5) * uContrast + 0.5, 0.0, 1.0);
      vec3 lifted = col + uLift * (1.0 - col);
      // Anchor preview shadows to black and blend back into the existing grade below mid-grey.
      if (uShadowToe > 0.0) lifted *= smoothstep(0.04, uShadowToe, col);
      col = lifted;
      vec2 d = (vUv - 0.5) * vec2(uAspect, 1.0);
      float v = smoothstep(0.35, 1.05, length(d) * 1.25);
      col *= 1.0 - uVignette * v;
      // Triangular dither (±1/255) breaks the 8-bit banding of dark gradients.
      float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453)
              + fract(sin(dot(gl_FragCoord.xy + 17.0, vec2(39.3468, 11.135))) * 24634.6345) - 1.0;
      col += n / 255.0;
      gl_FragColor = vec4(col, c.a);
    }`,
};

/**
 * GTAOPass whose depth/normal render shows the avatar body exactly as the main render does while it is dithered:
 * the same surviving screen-door fragments, no more. GTAO draws the whole scene with one override material that
 * would otherwise ignore the body's `discard` (a full-body silhouette: a dark halo on the walls behind, and a
 * floor-reflection mask over holes the camera sees through). So while the fade is active each avatar mesh is
 * drawn with a normal-material twin carrying the same dither (`allowOverride = false` keeps it out of the
 * override). The swap is a pointer write per mesh around that one draw: nothing is allocated and the twins'
 * programs compile once. A per-draw flag uniform on the override material is not an option: three uploads the
 * uniforms of a non-ShaderMaterial only when the material or camera changes, so it would not reach the GPU.
 *
 * The pattern keys on gl_FragCoord, and the composer sizes GTAO's targets in device pixels like the main target
 * (see PostFx), so both discard the same pixels. The main render and the shadow pass are untouched.
 */
export class FadeAwareGTAOPass extends GTAOPass {
  excluded: THREE.Object3D[] = [];
  /** The one uniform object every twin reads; written by `setFade`, never reallocated. */
  readonly fadeUniform = { value: 1 };
  private object: THREE.Object3D | null = null;
  private active = false;
  private meshes: THREE.Mesh[] = [];
  private twins: THREE.Material[] = [];
  private originals: THREE.Material[] = [];
  private readonly twinBySource = new Map<THREE.Material, THREE.MeshNormalMaterial>();
  private depthTwins: { mesh: THREE.Mesh; twin: THREE.Material; original: THREE.Material }[] = [];
  private dynamicDepthTwins: (typeof this.depthTwins)[] = [];

  /** Call once per frame before the composer renders; `fade` is the object's opacity (1 opaque). */
  setFade(object: THREE.Object3D | null, fade: number): void {
    if (object !== this.object) this.collect(object);
    this.fadeUniform.value = sanitizeAvatarFade(fade);
    this.active = this.meshes.length > 0 && avatarDitherActive(this.fadeUniform.value);
  }

  /** Finds the object's single-material meshes and their twins; runs when the registered object changes, not per frame. */
  private collect(object: THREE.Object3D | null): void {
    this.object = object;
    this.meshes = [];
    this.twins = [];
    this.originals = [];
    object?.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material)) return;
      this.meshes.push(mesh);
      this.twins.push(this.twinOf(mesh.material));
      this.originals.push(mesh.material);
    });
  }

  private twinOf(source: THREE.Material): THREE.MeshNormalMaterial {
    let twin = this.twinBySource.get(source);
    if (!twin) {
      twin = new THREE.MeshNormalMaterial({ side: source.side });
      twin.blending = THREE.NoBlending;
      twin.allowOverride = false;
      ditherFade(twin, this.fadeUniform);
      this.twinBySource.set(source, twin);
    }
    return twin;
  }

  /** Scene-owned normal twins, including lists populated by lazily loaded interiors. */
  setDepthTwins(root: THREE.Object3D | null): void {
    this.depthTwins = [];
    this.dynamicDepthTwins = [];
    root?.traverse((child) => {
      if (child.userData.gteki_gtao_depth_twins) this.dynamicDepthTwins.push(child.userData.gteki_gtao_depth_twins);
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material)) return;
      const twin = mesh.userData.gteki_gtao_twin as THREE.Material | undefined;
      if (twin) this.depthTwins.push({ mesh, twin, original: mesh.material });
    });
  }

  override render(...args: Parameters<GTAOPass["render"]>): void {
    const { meshes, twins, originals } = this;
    const avatarMeshCount = this.active ? meshes.length : 0;
    const depthTwins = [...this.depthTwins, ...this.dynamicDepthTwins.flat()];
    const excludedVisibility = this.excluded.map((object) => object.visible);
    for (const object of this.excluded) object.visible = false;
    for (let i = 0; i < avatarMeshCount; i++) { originals[i] = meshes[i]!.material as THREE.Material; meshes[i]!.material = twins[i]!; }
    for (const depth of depthTwins) { depth.original = depth.mesh.material as THREE.Material; depth.mesh.material = depth.twin; }
    try { super.render(...args); } finally {
      this.excluded.forEach((object, i) => { object.visible = excludedVisibility[i]!; });
      for (let i = 0; i < avatarMeshCount; i++) meshes[i]!.material = originals[i]!;
      for (const depth of depthTwins) depth.mesh.material = depth.original;
    }
  }

  override dispose(): void {
    for (const twin of this.twinBySource.values()) twin.dispose();
    this.twinBySource.clear();
    super.dispose();
  }
}

export class PostFx {
  readonly composer: EffectComposer;
  private readonly gtao: FadeAwareGTAOPass;
  private readonly bloom: UnrealBloomPass | ShaderPass;
  private readonly grade: ShaderPass;
  private readonly reflections?: FloorReflectionPass;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, readonly settings: PostFxSettings = POSTFX_HIGH) {
    const size = renderer.getSize(new THREE.Vector2());
    const pr = renderer.getPixelRatio();
    // Half float keeps HDR highlights above 1 for the bloom threshold; MSAA restores the edge quality
    // the default framebuffer would have had (composer targets are not antialiased otherwise).
    // On high-DPI screens pixels are already small: MSAA there costs far more than it shows.
    const hiDpi = pr >= 1.5;
    const target = new THREE.WebGLRenderTarget(size.x * pr, size.y * pr, { type: THREE.HalfFloatType, samples: hiDpi ? 0 : settings.msaa });
    this.composer = new EffectComposer(renderer, target);
    // The supplied target is already in device pixels; size the composer in CSS pixels so passes added
    // below are not scaled by the pixel ratio a second time.
    this.composer.setSize(size.x, size.y);
    this.composer.addPass(new RenderPass(scene, camera));
    this.gtao = new FadeAwareGTAOPass(scene, camera, size.x, size.y);
    this.gtao.blendIntensity = settings.ao.blend;
    this.gtao.updateGtaoMaterial({ radius: settings.ao.radius, distanceFallOff: settings.ao.distanceFallOff, thickness: settings.ao.thickness });
    const b = settings.bloom;
    if (b.emittersOnly || settings.reflectionSettings?.emittersOnly) {
      // AO multiplies the lit RGB. Keep the RenderPass alpha channel for the emitter coverage.
      this.gtao.blendMaterial.blendSrcAlpha = THREE.ZeroFactor;
      this.gtao.blendMaterial.blendDstAlpha = THREE.OneFactor;
    }
    this.composer.addPass(this.gtao);
    if (settings.reflections) {
      this.reflections = new FloorReflectionPass(camera, this.gtao.depthTexture, this.gtao.normalTexture, settings.reflectionSettings, hiDpi ? 0.25 : 0.5);
      this.composer.addPass(this.reflections);
    }
    if (b.emittersOnly) {
      this.bloom = new ShaderPass(EmitterBloomShader);
      this.bloom.uniforms.strength!.value = b.strength;
      this.bloom.uniforms.threshold!.value = b.threshold;
    } else {
      this.bloom = new UnrealBloomPass(size, b.strength, b.radius, b.threshold);
    }
    this.bloom.enabled = b.strength > 0;
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    const g = settings.grade;
    this.grade.uniforms.uContrast!.value = g.contrast;
    this.grade.uniforms.uSaturation!.value = g.saturation;
    this.grade.uniforms.uVignette!.value = g.vignette;
    this.grade.uniforms.uLift!.value = g.lift;
    this.grade.uniforms.uShadowToe!.value = g.shadowToe ?? 0;
    this.grade.uniforms.uAspect!.value = size.x / Math.max(1, size.y);
    this.composer.addPass(this.grade);
  }

  get passes() {
    return this.composer.passes;
  }

  setSize(w: number, h: number): void {
    this.composer.setSize(w, h);
    this.grade.uniforms.uAspect!.value = w / Math.max(1, h);
  }

  /** Per-station bloom threshold (see lighting.ts BLOOM_THRESHOLD). */
  setBloomThreshold(threshold: number): void {
    if (this.bloom instanceof UnrealBloomPass) this.bloom.threshold = threshold;
  }

  /** Mirrors a dithered `avatar` into GTAO and so the floor reflection (both read GTAO's depth/normals); null clears it. */
  setAvatarFade(avatar: THREE.Object3D | null, fade: number): void {
    this.gtao.setFade(avatar, fade);
  }

  /** Registers the scene's own distance-faded meshes with GTAO; null clears them. */
  setDepthTwins(root: THREE.Object3D | null): void {
    this.gtao.setDepthTwins(root);
  }

  setOcclusionExcluded(...roots: THREE.Object3D[]): void {
    this.gtao.excluded = roots;
  }

  render(dt: number, inFountainPlaza = false): void {
    // The plaza bakes the floor finish and confines bloom to the LED picture.
    if (this.reflections) this.reflections.enabled = !inFountainPlaza;
    this.bloom.enabled = !inFountainPlaza && this.settings.bloom.strength > 0;
    this.grade.uniforms.uVignette!.value = inFountainPlaza ? 0.045 : this.settings.grade.vignette;
    this.composer.render(dt);
  }

  /** EffectComposer.dispose() frees only its own targets; each pass owns targets/materials too. */
  dispose(): void {
    for (const pass of this.composer.passes) {
      pass.dispose();
      // three's GTAOPass.dispose() leaves these two shader materials allocated.
      if (pass instanceof GTAOPass) { pass.gtaoMaterial.dispose(); pass.blendMaterial.dispose(); }
    }
    this.composer.dispose();
  }
}
