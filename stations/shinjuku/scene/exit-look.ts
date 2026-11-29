import * as THREE from "three";
import type { SceneContext, StationLook } from "@gteki/scene-api";
import { OEDO_MAGENTA } from "./palette.ts";
import { undergroundLook } from "./underground-look.ts";

async function loadKit(ctx: SceneContext, kit: "exit1" | "escalator" | "platform", bake: "anime" | "dusk") {
  const [{ scene: root }, lightMap] = await Promise.all([
    ctx.loadGlb(`assets/look/gteki_shinjuku_${kit}.glb`),
    ctx.loadTexture(`assets/look/${kit}-${bake}.webp`, { flipY: false }),
  ]);
  lightMap.channel = 1;
  lightMap.flipY = false;
  lightMap.colorSpace = THREE.SRGBColorSpace;
  lightMap.anisotropy = 4;
  return { root, lightMap };
}

function diffuser(m: THREE.MeshStandardMaterial, color: string, strength: number) {
  m.emissive.set(color);
  m.emissiveIntensity = strength;
  m.customProgramCacheKey = () => "shinjuku-soft-diffuser";
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>",
      "outgoingLight = totalEmissiveRadiance;\n#include <opaque_fragment>");
  };
}

function indoorBake(m: THREE.MeshStandardMaterial, lightMap: THREE.Texture, intensity: number) {
  m.lightMap = lightMap;
  m.lightMapIntensity = intensity;
  m.customProgramCacheKey = () => "shinjuku-indoor-kit";
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_maps>",
      THREE.ShaderChunk.lights_fragment_maps.replace("irradiance += lightMapIrradiance;",
        "irradiance += vec3(dot(lightMapIrradiance, vec3(.2126,.7152,.0722)));"))
      .replace("#include <opaque_fragment>", `
        outgoingLight = min(outgoingLight, vec3(1.)) * .63 + diffuseColor.rgb * .29;
        #include <opaque_fragment>
      `);
  };
}

export async function loadExitLook(ctx: SceneContext, look: StationLook) {
  const night = look === "night";
  const [{ root, lightMap }, shaft, platformKit] = await Promise.all([
    loadKit(ctx, "exit1", night ? "dusk" : "anime"),
    loadKit(ctx, "escalator", "dusk"),
    loadKit(ctx, "platform", "dusk"),
  ]);
  const resources = new Set<{ dispose(): void }>([lightMap, shaft.lightMap, platformKit.lightMap]);
  root.name = "exit1-baked-look";
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    resources.add(object.geometry);
    for (const m of [object.material].flat() as THREE.MeshStandardMaterial[]) {
      resources.add(m);
      m.fog = false;
      m.userData.exitLook = true;
      if (["gteki_exit1_landing", "gteki_exit1_tread", "gteki_exit1_nosing"].includes(m.name))
        object.userData.goldenRole = "stairs_ramps"; // Authored walking finishes already follow the opening.
      if (m.name === "gteki_exit1_glass") {
        m.color.set(night ? "#597fa4" : "#79c9ce");
        m.opacity = night ? .075 : .12;
        m.depthWrite = false;
        m.side = THREE.DoubleSide;
        m.forceSinglePass = true;
      }
      if (m.name === "gteki_exit1_led") diffuser(m, night ? "#ffe3ba" : "#fff0d9", 1.03);
      if (m.name === "gteki_exit1_stair_led") diffuser(m, "#f4e8d5", .86);
      if (m.name === "gteki_exit1_steel") m.color.set(night ? "#465975" : "#4a5454");
      if (m.name === "gteki_exit1_trim") m.color.set(night ? "#6b8395" : "#657767");
      if (!object.geometry.hasAttribute("uv1")) continue;
      const tiled = m.name === "gteki_exit1_landing" || m.name === "gteki_exit1_tread";
      if (tiled) { m.color.set(night ? "#515965" : "#89755d"); m.roughness = .76; }
      if (m.name === "gteki_exit1_enamel") m.color.set(night ? "#665e56" : "#78736c");
      if (m.name === "gteki_exit1_porcelain") m.color.set(night ? "#626574" : "#597a83");
      m.lightMap = lightMap;
      m.lightMapIntensity = night ? 3.0 : 2.05;
      m.customProgramCacheKey = () => `exit1-lightmap-${tiled}`;
      m.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_maps>", `
          irradiance *= .20;
          #include <lights_fragment_maps>
        `);
        shader.vertexShader = `varying vec2 exitTile; varying float exitHeight;\n${shader.vertexShader}`
          .replace("#include <begin_vertex>", "#include <begin_vertex>\n exitTile = uv; exitHeight = (modelMatrix * vec4(position, 1.)).y;");
        shader.fragmentShader = `varying vec2 exitTile; varying float exitHeight;\n${shader.fragmentShader}`.replace("#include <opaque_fragment>", `
          float stairInterior = 1. - smoothstep(-2.45, -.15, exitHeight);
          float bakedLight = dot(texture2D(lightMap, vLightMapUv).rgb, vec3(.2126,.7152,.0722));
          vec3 stairFinish = vec3(.62,.595,.55) * (.85 + min(bakedLight, 1.) * .12) ${tiled ? "* tileFinish" : ""};
          outgoingLight = mix(outgoingLight, stairFinish, stairInterior);
          float peak = max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b));
          float highlight = max(peak - .56, 0.);
          outgoingLight *= min(1., (.56 + .36 * highlight / (highlight + .36)) / max(peak, .001));
          #include <opaque_fragment>
        `);
        if (!tiled) return;
        shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", `
          #include <color_fragment>
          vec2 cell = exitTile / vec2(.43, .47);
          vec2 joint = abs(fract(cell - .5) - .5);
          vec2 edge = smoothstep(vec2(.006), fwidth(cell) + .008, joint);
          float slab = fract(sin(dot(floor(cell), vec2(127.1, 311.7))) * 43758.5453);
          float tileFinish = mix(.78, .96 + .07 * slab, min(edge.x, edge.y));
          diffuseColor.rgb *= tileFinish;
        `);
      };
    }
  });

  shaft.root.name = "escalator-baked-look";
  shaft.root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.userData.goldenRole = "stairs_ramps";
    resources.add(object.geometry);
    for (const m of [object.material].flat() as THREE.MeshStandardMaterial[]) {
      resources.add(m);
      m.userData.exitLook = true;
      m.envMapIntensity = .28;
      if (m.name === "gteki_escalator_glass") {
        m.color.set("#91a3a5");
        m.opacity = .09;
        m.depthWrite = false;
        m.side = THREE.DoubleSide;
        m.forceSinglePass = true;
      }
      if (m.name === "gteki_escalator_rubber") m.color.set("#151922");
      if (m.name === "gteki_escalator_frame") m.color.set("#313e41");
      if (m.name.endsWith("_led")) diffuser(m, "#f1e6d3", .70);
      if (object.geometry.hasAttribute("uv1")) {
        const newel = m.name.endsWith("_newel");
        m.color.set(newel ? "#3a4143" : "#919a99");
        m.roughness = newel ? .68 : .55;
        m.envMapIntensity = newel ? .12 : .22;
        indoorBake(m, shaft.lightMap, newel ? .70 : 1.36);
      }
    }
  });

  const platform = { fixed: [] as THREE.Mesh[], leaves: [] as THREE.Mesh[], plinth: [] as THREE.Mesh[] };
  platformKit.root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const m = object.material as THREE.MeshStandardMaterial;
    resources.add(object.geometry).add(m);
    m.userData.exitLook = true;
    m.envMapIntensity = .35;
    if (m.name.endsWith("_glass")) {
      m.side = THREE.DoubleSide;
      m.depthWrite = false;
      m.forceSinglePass = true;
    }
    if (m.name.endsWith("_enamel")) m.color.set("#d4d8d5");
    if (object.geometry.hasAttribute("uv1")) indoorBake(m, platformKit.lightMap, 1.55);
    if (m.name === "gteki_platform_plinth") {
      object.geometry.translate(-6, 0, 0);
      platform.plinth.push(object);
    } else if (m.name.startsWith("gteki_platform_leaf_")) {
      object.geometry.translate(-3, 0, 0);
      platform.leaves.push(object);
    } else {
      platform.fixed.push(object);
    }
  });

  const canvas = document.createElement("canvas");
  canvas.width = 768;
  canvas.height = 160;
  const ink = canvas.getContext("2d")!;
  ink.fillStyle = OEDO_MAGENTA;
  ink.fillRect(24, 27, 106, 106);
  ink.fillStyle = "#f8ecce";
  ink.font = '600 46px "GTEki Sign JP", sans-serif';
  ink.fillText("E27", 31, 97);
  ink.font = '600 49px "GTEki Sign JP", sans-serif';
  ink.fillText("大江戸線 新宿駅", 152, 73);
  ink.fillText("1 出口", 563, 73);
  ink.font = '600 35px "GTEki Sign JP", sans-serif';
  ink.fillText("Oedo Line Shinjuku", 152, 120);
  ink.fillText("Exit 1", 563, 120);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const material = new THREE.MeshBasicMaterial({ map, alphaTest: .25, fog: false });
  const geometry = new THREE.PlaneGeometry(1.81, .377);
  resources.add(map).add(material).add(geometry);
  const sign = new THREE.Mesh(geometry, material);
  sign.name = "exit1-illuminated-lettering";
  sign.position.set(0, 2.23, 2.793);
  sign.rotation.y = Math.PI;
  root.add(sign);
  return {
    look, root, escalator: shaft.root, platform,
    underground: undergroundLook,
    dispose() { for (const resource of resources) resource.dispose(); },
  };
}
