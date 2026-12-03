/** #339 X1: optional rigged GLB avatar; X2 replaces the isolated clip-name crossfade below. */
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import type { CatGaitChoice } from "./avatarSelection.ts";
import type { AvatarRig } from "./avatar.ts";
import { ditherFade, patchAvatarDither, sanitizeAvatarFade } from "./avatarDither.ts";
import { MEOW_SECONDS, meowPose, type CatPose } from "./catMeow.ts";
import { fetchGlb } from "./fetchGlb.ts";

type AvatarAsset = Pick<GLTF, "scene" | "animations"> & Partial<Pick<GLTF, "scenes">>;
/** Like GLTFLoader, an injected loader transfers ownership of the asset's resources to the rig. */
export interface AvatarGlbLoader { loadAsync(url: string): Promise<AvatarAsset> }

/** Every primitive that carries geometry and materials: meshes plus the Line/Points a GLB may also contain. */
type Drawable = THREE.Mesh | THREE.Line | THREE.Points;

function isDrawable(object: THREE.Object3D): object is Drawable {
  return object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points;
}

/** Per-clip stride speeds baked into the cat GLB's `extras.gteki_cat.calib`, in m/s. */
export interface CatCalibration { walk: number; trot: number; run: number }

/** #854: each tail bone's share of the meow's lift; the tail points +Z, so a negative rotation lifts it. */
const TAIL_WEIGHTS: Record<string, number> = { tail_01: 0.35, tail_02: 0.25, tail_03: 0.15, tail_04: 0.15 };

export interface GlbAvatarOptions {
  quality: "low" | "high";
  loader?: AvatarGlbLoader;
  /** Bind-pose height in metres; the human protagonist's 1.70 is the default. */
  heightM?: number;
  /** Four-legged protagonist: gait clip policy and floor-hugging draw order (see `catClips`). */
  cat?: boolean;
  catGait?: CatGaitChoice;
  catLight?: { rim: { value: THREE.Color }; fur: { value: number } };
}

export async function loadGlbAvatar(url: string, opts: GlbAvatarOptions): Promise<AvatarRig> {
  // Both quality tiers use the supplied URL for now; Lane E supplies the tiered assets later.
  const gltf = await (opts.loader
    ? opts.loader.loadAsync(url)
    : fetchGlb(new GLTFLoader().setMeshoptDecoder(MeshoptDecoder), url));
  const root = new THREE.Group();
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const skeletons = new Set<THREE.Skeleton>();
  const clones = new Map<THREE.Material, THREE.Material>();
  const fade = { value: 1 };
  let mixer: THREE.AnimationMixer | undefined;
  let disposed = false;

  // Include unused glTF scenes too. Original materials remain unpatched, but are owned by this load.
  for (const scene of new Set([gltf.scene, ...(gltf.scenes ?? [])])) scene.traverse((object) => {
    if (!isDrawable(object)) return;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material);
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    }
    if (object instanceof THREE.SkinnedMesh) skeletons.add(object.skeleton);
  });

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    root.removeFromParent();
    mixer?.stopAllAction();
    mixer?.uncacheRoot(gltf.scene);
    // Bone textures can be allocated lazily by the renderer, after load. Deduplicate them with all maps.
    for (const skeleton of skeletons) {
      if (skeleton.boneTexture) textures.add(skeleton.boneTexture);
      skeleton.boneTexture = null;
    }
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    // GLTFLoader decodes images through ImageBitmapLoader, and Texture.dispose() does not close the decoded
    // bitmap. One image can back several textures, so close each owned bitmap once, by identity.
    const bitmaps = new Set<ImageBitmap>();
    for (const texture of textures) {
      for (const image of Array.isArray(texture.image) ? texture.image : [texture.image]) {
        if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) bitmaps.add(image);
      }
      texture.dispose();
    }
    for (const bitmap of bitmaps) bitmap.close();
  };

  try {
    let skinned = false;
    gltf.scene.traverse((object) => { if (object instanceof THREE.SkinnedMesh) skinned = true; });
    if (!skinned) throw new Error("Avatar GLB requires a SkinnedMesh");
    gltf.scene.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(gltf.scene);
    const height = bounds.max.y - bounds.min.y;
    if (bounds.isEmpty() || ![...bounds.min, ...bounds.max, height].every(Number.isFinite) || height <= 0) {
      throw new Error("Avatar GLB has invalid bounds");
    }
    // Contract: Y up, faces -Z (unlike the station kit's +Z); no axis rotation is applied.
    // Scale bind-pose height to the requested size and centre X/Z with the feet at Y=0. Keep animated nodes intact.
    const normalized = new THREE.Group();
    const scale = (opts.heightM ?? 1.7) / height;
    normalized.scale.setScalar(scale);
    normalized.position.set(-(bounds.min.x + bounds.max.x) * 0.5 * scale, -bounds.min.y * scale, -(bounds.min.z + bounds.max.z) * 0.5 * scale);
    normalized.add(gltf.scene);
    root.add(normalized);
    gltf.scene.traverse((object) => {
      if (!isDrawable(object)) return;
      object.castShadow = true;
      // The cat walks the station floor under the always-on-top route band (renderOrder 21):
      // draw it later so that band never covers it.
      if (opts.cat) object.renderOrder = 30;
      if (object instanceof THREE.SkinnedMesh) object.frustumCulled = false;
      const clone = (source: THREE.Material): THREE.Material => {
        let material = clones.get(source);
        if (!material) {
          material = source.userData.gteki_toon ? toonClone(source) : source.clone();
          if (opts.cat) {
            material.transparent = true;
            material.depthWrite = true;
          }
          clones.set(source, material);
          materials.add(material);
          const light = opts.catLight;
          if (light) {
            const texturedFur = material instanceof THREE.MeshStandardMaterial && Boolean(material.normalMap);
            material.customProgramCacheKey = () => texturedFur ? "avatar-dither-fur-rim" : "avatar-dither-rim";
            material.onBeforeCompile = (shader) => {
              patchAvatarDither(shader, fade);
              shader.uniforms.catRim = light.rim;
              shader.uniforms.catFurValue = light.fur;
              // Bind-pose normals keep the lighter belly and face attached during animation.
              shader.vertexShader = `varying float catPaleFur;\n${shader.vertexShader}`.replace("#include <beginnormal_vertex>", `
                #include <beginnormal_vertex>
                catPaleFur = max(smoothstep(0.35, 0.85, -normal.y), smoothstep(0.45, 0.95, -normal.z));
              `);
              shader.fragmentShader = `uniform vec3 catRim;\nuniform float catFurValue;\nvarying float catPaleFur;\n${shader.fragmentShader}`.replace("#include <opaque_fragment>", `
                vec3 rimNormal = ${texturedFur ? "normalize(mix(nonPerturbedNormal, normal, 0.22))" : "normal"};
                float grazing = pow(1.0 - clamp(dot(rimNormal, normalize(vViewPosition)), 0.0, 1.0), 3.4);
                float backlight = smoothstep(-0.55, 0.8, dot(rimNormal, vec3(-0.58, 0.77, -0.27)));
                float furValue = mix(catFurValue, sqrt(catFurValue), catPaleFur);
                vec3 slate = mix(vec3(0.85, 0.93, 1.0), vec3(1.0), catFurValue);
                ${texturedFur ? `
                  // Preserve the baked coat contrast on dark treads and soften the grazing edge.
                  furValue = mix(furValue, 1.0, 0.34);
                  vec3 velvet = diffuseColor.rgb * grazing * (0.05 + 0.1 * backlight)
                    * roughnessFactor * (1.0 - metalnessFactor);
                  outgoingLight = outgoingLight * furValue * slate
                    + (catRim * 0.62) * grazing * backlight + velvet;
                ` : `
                outgoingLight = outgoingLight * furValue * slate + catRim * grazing * backlight;
                `}
                #include <opaque_fragment>
              `);
            };
          } else ditherFade(material, fade);
        }
        return material;
      };
      object.material = Array.isArray(object.material) ? object.material.map(clone) : clone(object.material);
    });
    mixer = new THREE.AnimationMixer(gltf.scene);
    let hold: "sit" | null = null;
    let catPose: CatPose | null = null;
    let poseSeconds = 0;
    let rubSide = 1;
    let pawTarget: THREE.Vector3 | undefined;
    let pawWeight = 0;
    let turnLead = 0;
    if (opts.cat) {
      // glTF keys its single brisket weight as an array. Bind it to its own
      // slot so clip crossfades leave the separately driven jaw alone.
      for (const clip of gltf.animations) {
        for (const track of clip.tracks) {
          if (track.name.endsWith(".morphTargetInfluences")) track.name += "[0]";
        }
      }
    }
    const animate = opts.cat
      ? catClips(mixer, gltf.animations, catCalibration(gltf.scene),
        () => catPose === "sit" ? "sit" : catPose && catPose !== "idle" ? "idle" : hold,
        () => turnLead, opts.catGait !== undefined ? catVariants(gltf.scene) : undefined, opts.catGait)
      : clipCrossfade(mixer, gltf.animations);
    // One overlay bone list for both the camera-pitch lift and the meow; any bone may be missing.
    const bones = opts.cat ? ["spine_02", "spine_03", "neck", "head", "ear_L", "ear_R", "foreleg_upper_L", "foreleg_lower_L",
      "tail_01", "tail_02", "tail_03", "tail_04", "hindpaw_L", "hindpaw_R"].map((name) => ({
      name, bone: gltf.scene.getObjectByName(name), saved: new THREE.Quaternion(),
    })) : [];
    const head = opts.cat ? gltf.scene.getObjectByName("head") : undefined;
    const skin = opts.cat ? gltf.scene.getObjectByName("VIS_cat") as THREE.SkinnedMesh | undefined : undefined;
    const upper = opts.cat ? gltf.scene.getObjectByName("foreleg_upper_L") : undefined;
    const lower = opts.cat ? gltf.scene.getObjectByName("foreleg_lower_L") : undefined;
    const paw = opts.cat ? gltf.scene.getObjectByName("forepaw_L") : undefined;
    const hindLeft = opts.cat ? gltf.scene.getObjectByName("hindpaw_L") : undefined;
    const hindRight = opts.cat ? gltf.scene.getObjectByName("hindpaw_R") : undefined;
    const standingOffset = normalized.position.clone();
    const hindPivot = new THREE.Vector3();
    const otherHind = new THREE.Vector3();
    const muzzle = head && skin ? catMuzzle(head, skin) : undefined;
    if (muzzle) {
      geometries.add(muzzle.aperture.geometry);
      materials.add(muzzle.aperture.material);
    }
    const lateral = new THREE.Vector3(1, 0, 0);
    const up = new THREE.Vector3(0, 1, 0);
    const forward = new THREE.Vector3(0, 0, -1);
    const axis = new THREE.Vector3();
    const world = new THREE.Quaternion();
    let targetLift = 0;
    let lift = 0;
    let targetTurn = 0;
    let turn = 0;
    /** Seconds into the meow overlay; negative when it is not playing. */
    let meowClock = -1;
    /** Whether last frame's update left an overlay on the bones, so this one must undo it first. */
    let overlaid = false;
    /** Rotate `bone` about a rig-space axis, compensating for its world orientation (the look code's maths). */
    const rotateAbout = (bone: THREE.Object3D, rigAxis: THREE.Vector3, angle: number): void => {
      if (angle === 0) return;
      root.getWorldQuaternion(world);
      axis.copy(rigAxis).applyQuaternion(world);
      bone.getWorldQuaternion(world).invert();
      axis.applyQuaternion(world).normalize();
      bone.rotateOnAxis(axis, angle);
    };
    return {
      root,
      ...(opts.cat ? {
        setLookPitch(pitch: number) { targetLift = Number.isFinite(pitch) ? Math.max(0, Math.min(0.5, pitch)) : 0; },
        meow() {
          if (meowClock >= 0) return false;
          meowClock = 0;
          return true;
        },
        setCatPose(pose: CatPose | null, seconds: number, side = 1, target?: THREE.Vector3, weight = 0) {
          catPose = pose; poseSeconds = seconds; rubSide = side; pawTarget = target; pawWeight = weight;
        },
        setTurnLead(radians: number) {
          turnLead = Number.isFinite(radians) ? radians : 0;
          targetTurn = Math.max(-0.7, Math.min(0.7, turnLead));
        },
      } : {}),
      update(dt, speedMps) {
        if (disposed) return;
        const step = Number.isFinite(dt) ? Math.max(0, dt) : 0;
        // The mixer writes over last frame's overlay, so restore the clip's own pose first.
        if (overlaid) {
          for (const { bone, saved } of bones) bone?.quaternion.copy(saved);
          normalized.rotation.x = 0;
          normalized.position.copy(standingOffset);
          overlaid = false;
        }
        animate(speedMps, step);
        mixer!.update(step);
        lift += (targetLift - lift) * (1 - Math.exp(-step / 0.2));
        if (lift < 0.001 && targetLift < 0.001) lift = 0;
        turn += (targetTurn - turn) * (1 - Math.exp(-step / 0.12));
        if (targetTurn === 0 && Math.abs(turn) < 0.001) turn = 0;
        if (meowClock >= 0) {
          meowClock += step;
          if (meowClock >= MEOW_SECONDS) meowClock = -1;
        }
        const pose = meowClock >= 0 ? meowPose(meowClock) : null;
        const t = poseSeconds;
        const idle = catPose === "idle";
        const smooth = THREE.MathUtils.smoothstep;
        const meow = catPose === "meow" ? smooth(t, 0.14, 0.44) * (1 - smooth(t, 2.12, 2.45)) : 0;
        const groom = catPose === "sit" ? smooth(t, 1.80, 2.08) * (1 - smooth(t, 2.66, 2.95)) : 0;
        const sniff = catPose === "sniff" ? smooth(t, 0, 0.28) * (1 - smooth(t, 1.6, 2.25)) : 0;
        const dip = (-0.72 + 0.08 * Math.sin(t * 28)) * sniff - 0.5 * groom;
        const glance = idle ? 0.65 * Math.sin(t * 2.6) * Math.min(1, t / 0.25) : 0.27 * groom;
        const rub = catPose === "rub" ? smooth(t, 0.12, 0.42) * (1 - smooth(t, 2.24, 2.65)) : 0;
        const cheek = rub * (1 - smooth(t, 0.82, 1.53));
        const flank = rub - cheek;
        muzzle?.open(meow);
        // Nothing to overlay: leave the bones untouched, so an idle cat costs nothing per frame.
        if (lift < 0.001 && !pose && turn === 0 && !catPose) return;
        for (const { bone, saved } of bones) if (bone) saved.copy(bone.quaternion);
        overlaid = true;
        const rear = catPose === "swat" ? 0.87 * pawWeight : 0;
        if (rear && hindLeft && hindRight) {
          // Pitch about the line between the hind paws, leaving their soles level.
          hindLeft.getWorldPosition(hindPivot).lerp(hindRight.getWorldPosition(otherHind), 0.5);
          root.worldToLocal(hindPivot).sub(standingOffset);
          normalized.rotation.x = rear;
          normalized.position.add(hindPivot).sub(hindPivot.applyAxisAngle(lateral, rear));
          rotateAbout(hindLeft, lateral, -rear);
          rotateAbout(hindRight, lateral, -rear);
        }
        for (const { name, bone } of bones) {
          if (!bone) continue;
          if (name === "head") {
            rotateAbout(bone, lateral, lift * 0.7 + (pose?.head ?? 0) + 0.64 * meow + dip * 0.6 - 0.24 * cheek);
            rotateAbout(bone, up, turn * 0.65 + glance - 0.46 * cheek * rubSide);
            rotateAbout(bone, forward, 0.56 * cheek * rubSide);
          } else if (name === "neck") {
            rotateAbout(bone, lateral, lift * 0.3 + dip * 0.4 + 0.22 * meow);
            rotateAbout(bone, up, turn * 0.35 + glance * 0.35 - 0.3 * cheek * rubSide);
          } else if (name === "spine_02") {
            rotateAbout(bone, lateral, 0.26 * meow);
            rotateAbout(bone, forward, (0.20 * cheek + 0.30 * flank) * rubSide);
            rotateAbout(bone, up, -0.32 * flank * rubSide);
          } else if (name === "spine_03") {
            rotateAbout(bone, up, -0.34 * flank * rubSide);
          } else if (name === "ear_L" || name === "ear_R") rotateAbout(bone, lateral, (pose?.ears ?? 0) + 0.74 * meow);
          else if (name.startsWith("tail_")) {
            rotateAbout(bone, lateral, -((pose?.tailLift ?? 0) + 2.25 * meow + 1.8 * rub) * TAIL_WEIGHTS[name]! - (name === "tail_01" ? rear : 0));
            if (name === "tail_01") rotateAbout(bone, up, (pose?.tailSway ?? 0) - turn * 0.25 + (idle ? 0.35 * Math.min(1, t / 0.25) * Math.sin(t * 7) : 0));
            else if (name === "tail_02") rotateAbout(bone, up, (pose?.tailSway ?? 0) - turn * 0.15);
            rotateAbout(bone, up, (name === "tail_01" ? 0.32 : 0.58) * flank * rubSide);
            if (name === "tail_03" || name === "tail_04") rotateAbout(bone, forward, -0.48 * flank * rubSide);
          }
        }
        if (pawTarget && upper && lower && paw) {
          groomPaw(upper, lower, paw, pawTarget, pawWeight);
        } else if (groom > 0 && muzzle && upper && lower && paw) {
          const chin = muzzle.aperture.getWorldPosition(new THREE.Vector3());
          chin.y -= 0.025;
          groomPaw(upper, lower, paw, chin, groom);
        }
      },
      setHold(pose) { hold = pose; },
      setFade(opacity) { fade.value = sanitizeAvatarFade(opacity); },
      setEnvMap(env, intensity = 0.6) {
        for (const material of clones.values()) {
          // `"envMap" in material` also matches unlit materials (MeshBasicMaterial, KHR_materials_unlit):
          // only the PBR classes may take the station's probe. MeshPhysicalMaterial extends MeshStandardMaterial.
          if (material instanceof THREE.MeshStandardMaterial) {
            if (material.envMap !== env) { material.envMap = env; material.needsUpdate = true; }
            material.envMapIntensity = intensity;
          }
        }
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

/** The shipped skin has a closed muzzle and no jaw joint. Flex its lower lip around a dark mouth interior. */
function catMuzzle(head: THREE.Object3D, skin: THREE.SkinnedMesh) {
  const positions = skin.geometry.getAttribute("position");
  const jaw = new Float32Array(positions.count * 3);
  for (let i = 0; i < positions.count; i++) {
    const belowLip = 1 - THREE.MathUtils.smoothstep(positions.getY(i), 0.249, 0.259);
    const muzzle = 1 - THREE.MathUtils.smoothstep(positions.getZ(i), -0.286, -0.235);
    jaw[i * 3 + 1] = -0.057 * belowLip * muzzle;
  }
  const morphs = skin.geometry.morphAttributes.position ?? [];
  const jawIndex = morphs.length;
  skin.geometry.morphAttributes.position = [...morphs, new THREE.BufferAttribute(jaw, 3)];
  skin.geometry.morphTargetsRelative = true;
  skin.updateMorphTargets();
  const aperture = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: 0x27151a }));
  const closed = head.worldToLocal(skin.localToWorld(new THREE.Vector3(0, 0.252, -0.286)));
  const open = head.worldToLocal(skin.localToWorld(new THREE.Vector3(0, 0.226, -0.286)));
  aperture.quaternion.copy(head.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(skin.getWorldQuaternion(new THREE.Quaternion())));
  aperture.position.copy(closed);
  aperture.visible = false;
  aperture.renderOrder = 31;
  head.add(aperture);
  return { aperture, open(weight: number) {
    skin.morphTargetInfluences![jawIndex] = weight;
    aperture.visible = weight > 0;
    aperture.position.lerpVectors(closed, open, weight);
    aperture.scale.set(0.029, 0.031 * weight, 0.014);
  } };
}

/** Keep the shoulder planted and bend the two-joint foreleg toward the chin. */
function groomPaw(upper: THREE.Object3D, lower: THREE.Object3D, paw: THREE.Object3D, chin: THREE.Vector3, weight: number): void {
  const shoulder = upper.getWorldPosition(new THREE.Vector3());
  const elbow = lower.getWorldPosition(new THREE.Vector3());
  const wrist = paw.getWorldPosition(new THREE.Vector3());
  const upperLength = shoulder.distanceTo(elbow), lowerLength = elbow.distanceTo(wrist);
  const reach = wrist.clone().lerp(chin, weight).sub(shoulder);
  const length = Math.min(reach.length(), upperLength + lowerLength - 0.001);
  const direction = reach.normalize();
  const along = (upperLength ** 2 + length ** 2 - lowerLength ** 2) / (2 * length);
  const bend = elbow.sub(shoulder);
  bend.addScaledVector(direction, -bend.dot(direction)).normalize();
  const elbowGoal = shoulder.clone().addScaledVector(direction, along)
    .addScaledVector(bend, Math.sqrt(Math.max(0, upperLength ** 2 - along ** 2)));
  const aim = (bone: THREE.Object3D, child: THREE.Object3D, goal: THREE.Vector3) => {
    const parent = bone.parent!;
    const from = parent.worldToLocal(child.getWorldPosition(new THREE.Vector3())).sub(bone.position).normalize();
    const to = parent.worldToLocal(goal).sub(bone.position).normalize();
    bone.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(from, to));
  };
  aim(upper, lower, elbowGoal);
  aim(lower, paw, shoulder.addScaledVector(direction, length));
}

const TOON_FILL = 0.55;

/** One shared 3-tone ramp for toon-flagged avatar materials: nearest-sampled, no mipmaps. */
let toonRamp: THREE.DataTexture | undefined;
function toonGradient(): THREE.DataTexture {
  if (!toonRamp) {
    toonRamp = new THREE.DataTexture(new Uint8Array([150, 205, 255]), 3, 1, THREE.RedFormat, THREE.UnsignedByteType);
    toonRamp.minFilter = THREE.NearestFilter;
    toonRamp.magFilter = THREE.NearestFilter;
    toonRamp.generateMipmaps = false;
    toonRamp.needsUpdate = true;
  }
  return toonRamp;
}

/** Matte toon clone of a glTF material flagged `gteki_toon` (base colour texture only, no specular). */
function toonClone(source: THREE.Material): THREE.MeshToonMaterial {
  const standard = source as THREE.MeshStandardMaterial;
  const material = new THREE.MeshToonMaterial({
    map: standard.map ?? null,
    color: standard.color ? standard.color.clone() : new THREE.Color(0xffffff),
    gradientMap: toonGradient(),
    // Scene-lit stations switch the core lights off and light PBR by IBL alone, which toon shading ignores:
    // the base colour doubles as a fill so the avatar never goes black; any real light adds the 3-tone ramp.
    emissive: new THREE.Color().setScalar(TOON_FILL),
    emissiveMap: standard.map ?? null,
    side: source.side,
  });
  material.name = source.name;
  return material;
}

/** The cat GLB carries its stride speeds in `extras.gteki_cat.calib` on a node. */
function catCalibration(scene: THREE.Object3D): CatCalibration | undefined {
  let calib: CatCalibration | undefined;
  scene.traverse((object) => {
    const value = (object.userData as { gteki_cat?: { calib?: CatCalibration } }).gteki_cat?.calib;
    if (!calib && value && (["walk", "trot", "run"] as const).every((key) => Number.isFinite(value[key]))) calib = value;
  });
  return calib;
}

function catVariants(scene: THREE.Object3D): Record<string, { calib_mps: number }> | undefined {
  let variants: Record<string, { calib_mps: number }> | undefined;
  scene.traverse((object) => {
    variants ??= (object.userData as { gteki_cat?: { variants?: Record<string, { calib_mps: number }> } }).gteki_cat?.variants;
  });
  return variants;
}

/**
 * Cat gait policy (#854): below 0.05 m/s the cat idles and sits after 4 s, then walk below 0.7,
 * trot below 1.9, run above. Each locomotion clip plays at `speed / calib` so the paws stay planted.
 */
export function catClips(
  mixer: THREE.AnimationMixer,
  clips: THREE.AnimationClip[],
  calib: CatCalibration | undefined,
  hold: () => "sit" | "idle" | null = () => null,
  turnLead: () => number = () => 0,
  variants?: Record<string, { calib_mps: number }>,
  variant?: CatGaitChoice,
): (speed: number, dt: number) => void {
  const action = (name: string): THREE.AnimationAction | undefined => {
    const clip = clips.find((candidate) => candidate.name.toLowerCase() === name);
    return clip ? mixer.clipAction(clip) : undefined;
  };
  const variantAction = (name: "trot" | "run") => {
    const letter = variant?.[name];
    const key = letter ? `${name}_${letter}` : name;
    const stride = variants?.[key]?.calib_mps;
    const clip = letter && Number.isFinite(stride) && stride! > 0 ? action(key) : undefined;
    return { clip: clip ?? action(name), stride: clip ? stride : calib?.[name] };
  };
  const trotVariant = variantAction("trot"), runVariant = variantAction("run");
  const idle = action("idle"), sit = action("sit"), walk = action("walk"), trot = trotVariant.clip, run = runVariant.clip;
  const start = action("start"), stop = action("stop"), turnL = action("turn_l"), turnR = action("turn_r");
  for (const once of [start, stop]) if (once) {
    once.setLoop(THREE.LoopOnce, 1);
    once.clampWhenFinished = true;
  }
  let active = idle ?? sit ?? walk ?? trot ?? run;
  active?.play();
  let restSeconds = 0;
  let moving = false;
  let turning = false;
  return (speed, dt) => {
    const wasMoving = moving;
    moving = speed > 0.05;
    const lead = turnLead();
    turning = speed < 0.7 && (Math.abs(lead) > 0.5 || (turning && Math.abs(lead) >= 0.2));
    const forced = hold();
    let next: THREE.AnimationAction | undefined;
    if (forced) {
      next = forced === "sit" ? sit ?? idle : idle;
    } else if (!(speed > 0.05)) {
      restSeconds += Number.isFinite(dt) ? Math.max(0, dt) : 0;
      next = restSeconds >= 4 ? sit ?? idle : idle;
    } else {
      restSeconds = 0;
      next = speed < 0.7 ? walk ?? trot ?? run ?? idle
        : speed < 1.9 ? trot ?? walk ?? run ?? idle
        : run ?? trot ?? walk ?? idle;
    }
    if (!forced) {
      if (!wasMoving && moving && speed < 0.7 && start) next = start;
      else if (wasMoving && !moving && stop) next = stop;
      else if (start && active === start && moving && speed < 0.7 && !start.paused) next = start;
      else if (stop && active === stop && !moving && !stop.paused) next = stop;
      else if (turning) next = (lead > 0 ? turnL : turnR) ?? next;
    }
    next ??= active;
    if (!next) return;
    if (next !== active) {
      next.reset().play();
      active?.crossFadeTo(next, 0.2, false);
      active = next;
    }
    if (!active) return;
    const gait = next === walk ? "walk" : next === trot ? "trot" : next === run ? "run" : undefined;
    const stride = gait === "trot" ? trotVariant.stride : gait === "run" ? runVariant.stride : gait && calib ? calib[gait] : 0;
    active.timeScale = stride && Number.isFinite(stride) && stride > 0 ? speed / stride : 1;
  };
}

/** Temporary X1 policy: named clips only, no phase/stride correction or terrain logic. */
function clipCrossfade(mixer: THREE.AnimationMixer, clips: THREE.AnimationClip[]): (speed: number, dt: number) => void {
  const action = (name: string): THREE.AnimationAction | undefined => {
    const clip = clips.find((clip) => clip.name.toLowerCase() === name);
    return clip ? mixer.clipAction(clip) : undefined;
  };
  const idle = action("idle"), walk = action("walk"), run = action("run");
  let active = idle ?? walk ?? run;
  active?.play();
  return (speed) => {
    const next = speed > 2.4 ? run ?? walk ?? idle : speed > 0.1 ? walk ?? idle ?? run : idle ?? walk ?? run;
    if (!next || next === active) return;
    next.reset().play();
    active?.crossFadeTo(next, 0.2, false);
    active = next;
  };
}
