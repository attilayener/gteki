import * as THREE from "three";
import type { SceneContext, StationLook } from "@gteki/scene-api";

export async function loadExitLook(ctx: SceneContext, look: StationLook) {
  const [{ scene: root }, lightMap] = await Promise.all([
    ctx.loadGlb("assets/look/gteki_shinjuku_exit1.glb"),
    ctx.loadTexture(`assets/look/exit1-${look}.jpg`, { flipY: false }),
  ]);
  lightMap.channel = 1;
  lightMap.flipY = false;
  lightMap.colorSpace = THREE.SRGBColorSpace;
  lightMap.anisotropy = 4;
  const dusk = look === "dusk";
  const resources = new Set<{ dispose(): void }>([lightMap]);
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
  return { look, root, dispose() { for (const resource of resources) resource.dispose(); } };
}
