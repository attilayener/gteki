import * as THREE from "three";
import type { SceneContext, StationLook } from "@gteki/scene-api";
import { undergroundLook, type UndergroundEmitter } from "./underground-look.ts";
import type { Layout } from "./layout.ts";

async function loadKit(ctx: SceneContext, kit: "exit1" | "escalator" | "platform", look: StationLook) {
  const [{ scene: root }, lightMap] = await Promise.all([
    ctx.loadGlb(`assets/look/gteki_shinjuku_${kit}.glb`),
    ctx.loadTexture(`assets/look/${kit}-${look}.jpg`, { flipY: false }),
  ]);
  lightMap.channel = 1;
  lightMap.flipY = false;
  lightMap.colorSpace = THREE.SRGBColorSpace;
  lightMap.anisotropy = 4;
  return { root, lightMap };
}

export async function loadExitLook(ctx: SceneContext, look: StationLook) {
  const [{ root, lightMap }, shaft, platformKit] = await Promise.all([
    loadKit(ctx, "exit1", look),
    loadKit(ctx, "escalator", look),
    loadKit(ctx, "platform", look),
  ]);
  const dusk = look === "dusk";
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
        m.color.set(dusk ? "#597fa4" : "#79c9ce");
        m.opacity = dusk ? .075 : .12;
        m.depthWrite = false;
        m.side = THREE.DoubleSide;
        m.forceSinglePass = true;
      }
      if (m.name === "gteki_exit1_led" || m.name === "gteki_exit1_stair_led") {
        const stair = m.name.endsWith("stair_led");
        m.emissive.set(stair ? (dusk ? "#ffa6bd" : "#83edff") : (dusk ? "#ffdfab" : "#fff2d6"));
        m.emissiveIntensity = stair ? 2.1 : 2.6;
      }
      if (m.name === "gteki_exit1_steel") m.color.set(dusk ? "#465975" : "#4a5454");
      if (m.name === "gteki_exit1_trim") m.color.set(dusk ? "#6b8395" : "#657767");
      if (!object.geometry.hasAttribute("uv1")) continue;
      const tiled = m.name === "gteki_exit1_landing" || m.name === "gteki_exit1_tread";
      if (tiled) m.color.set(dusk ? "#515965" : "#89755d");
      if (m.name === "gteki_exit1_enamel") m.color.set(dusk ? "#566270" : "#78736c");
      if (m.name === "gteki_exit1_porcelain") m.color.set(dusk ? "#626574" : "#597a83");
      m.lightMap = lightMap;
      m.lightMapIntensity = dusk ? 3.15 : 2.25;
      m.customProgramCacheKey = () => `exit1-lightmap-${tiled}`;
      m.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_maps>", `
          irradiance *= .20;
          #include <lights_fragment_maps>
        `);
        if (!tiled) return;
        shader.vertexShader = `varying vec2 exitTile;\n${shader.vertexShader}`
          .replace("#include <begin_vertex>", "#include <begin_vertex>\n exitTile = uv;");
        shader.fragmentShader = `varying vec2 exitTile;\n${shader.fragmentShader}`.replace("#include <color_fragment>", `
          #include <color_fragment>
          vec2 cell = exitTile / vec2(.43, .47);
          vec2 joint = abs(fract(cell - .5) - .5);
          vec2 edge = smoothstep(vec2(.006), fwidth(cell) + .008, joint);
          float slab = fract(sin(dot(floor(cell), vec2(127.1, 311.7))) * 43758.5453);
          diffuseColor.rgb *= mix(.64, .94 + .10 * slab, min(edge.x, edge.y));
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
      m.envMapIntensity = .28;
      if (m.name === "gteki_escalator_glass") {
        m.color.set(dusk ? "#76949e" : "#7bb8d6");
        m.opacity = dusk ? .09 : .12;
        m.depthWrite = false;
        m.side = THREE.DoubleSide;
        m.forceSinglePass = true;
      }
      if (m.name === "gteki_escalator_rubber") m.color.set("#151922");
      if (m.name === "gteki_escalator_frame") m.color.set(dusk ? "#24363b" : "#243e58");
      if (m.name.endsWith("_led")) {
        m.emissive.set(m.name.endsWith("cool_led") ? (dusk ? "#8bb7da" : "#65ddff") : (dusk ? "#ffbd75" : "#ffda9f"));
        m.emissiveIntensity = .74;
      }
      if (object.geometry.hasAttribute("uv1")) {
        const newel = m.name.endsWith("_newel");
        m.color.set(newel ? (dusk ? "#343b43" : "#344c64") : (dusk ? "#68767a" : "#5b84a8"));
        m.roughness = newel ? .58 : .46;
        m.envMapIntensity = newel ? .12 : .22;
        m.lightMap = shaft.lightMap;
        m.lightMapIntensity = newel ? .72 : (dusk ? 1.52 : 1.95);
      }
    }
  });

  const platform = { fixed: [] as THREE.Mesh[], leaves: [] as THREE.Mesh[], plinth: [] as THREE.Mesh[] };
  platformKit.root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const m = object.material as THREE.MeshStandardMaterial;
    resources.add(object.geometry).add(m);
    m.envMapIntensity = .35;
    if (m.name.endsWith("_glass")) {
      m.side = THREE.DoubleSide;
      m.depthWrite = false;
      m.forceSinglePass = true;
    }
    if (object.geometry.hasAttribute("uv1")) {
      m.lightMap = platformKit.lightMap;
      m.lightMapIntensity = 2.6;
    }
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
  ink.fillStyle = "#f8ecce";
  ink.font = '600 89px "GTEki Sign JP", sans-serif';
  ink.fillText("1", 75, 117);
  ink.font = '600 51px "GTEki Sign JP", sans-serif';
  ink.fillText("出口 / Exit 1", 172, 102);
  ink.fillStyle = dusk ? "#c57991" : "#81c7d5";
  ink.fillRect(175, 118, 388, 5);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const material = new THREE.MeshBasicMaterial({ map, alphaTest: .25, fog: false });
  const geometry = new THREE.PlaneGeometry(1.43, .298);
  resources.add(map).add(material).add(geometry);
  const sign = new THREE.Mesh(geometry, material);
  sign.name = "exit1-illuminated-lettering";
  sign.position.set(0, 2.35, 2.793);
  sign.rotation.y = Math.PI;
  root.add(sign);
  return {
    look, root, escalator: shaft.root, platform,
    underground: (layout: Layout, emitters: UndergroundEmitter[]) => undergroundLook(layout, emitters, look),
    dispose() { for (const resource of resources) resource.dispose(); },
  };
}
