import * as THREE from "three";
import { markPostFxEmitter } from "@gteki/scene-api";
import type { SceneContext, StationLook } from "@gteki/scene-api";
import { OEDO_MAGENTA } from "./palette.ts";
import { undergroundLook } from "./underground-look.ts";
import { stableHypot } from "./stable-hypot.ts";
import { SIGN_FONT_STACK } from "./textures.ts";

/** Atlas slots match the UVs authored by build_shinjuku_interior.py. */
function interiorGraphics() {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 768;
  const ink = canvas.getContext("2d")!;
  const cream = "#eae7dc", dark = "#272e37", magenta = "#a03969";
  const rect = (x: number, y: number, w: number, h: number, fill: string) => {
    ink.fillStyle = fill;
    ink.fillRect(x, y, w, h);
  };
  const text = (value: string, x: number, y: number, size: number, fill: string, weight = 650) => {
    ink.fillStyle = fill;
    ink.font = `${weight} ${size}px ${SIGN_FONT_STACK}`;
    ink.fillText(value, x, y);
  };
  const tile = (slot: number, height: number, base: string, paint: () => void) => {
    const x = (slot % 4) * 256, y = Math.floor(slot / 4) * 256;
    rect(x, y, 256, 256, base);
    ink.save();
    ink.translate(x + 4, y + 4);
    ink.scale(1, 248 / height);
    paint();
    ink.restore();
  };
  rect(0, 0, 256, 256, "#ffffff"); // Neutral sample used by solid vertex-coloured geometry.
  for (const [slot, gate, exit] of [[1, "↑", "←"], [2, "↓", "↑"]] as const) tile(slot, 47, dark, () => {
    rect(0, 43, 146, 4, magenta);
    rect(146, 0, 102, 47, "#dbc16a");
    text(gate, 7, 32, 27, cream);
    text("大江戸線 改札", 34, 20, 16, cream);
    text("Oedo Line Gates", 34, 35, 10.5, cream);
    text(exit, 153, 31, 23, dark);
    text("1 出口", 182, 20, 17, dark);
    text("Exit 1", 182, 35, 11, dark);
  });
  tile(3, 128, "#e9e5da", () => {
    rect(0, 0, 248, 28, dark);
    rect(8, 8, 4, 13, "#bc6087");
    text("新宿  構内案内", 19, 20, 14, cream);
    text("SHINJUKU  /  STATION MAP", 132, 19, 7.5, cream);
    for (const y of [51, 94]) {
      rect(45, y-2, 184, 20, "#d6d4ca");
      rect(62, y+5, 143, 4, y === 51 ? "#a89052" : magenta);
    }
    rect(118, 61, 3, 36, magenta);
    rect(49, 47, 28, 17, "#cfb765");
    text("出口 1", 52, 59, 8, dark);
    text("B1", 13, 64, 15, dark);
    text("B7", 13, 106, 15, dark);
    text("改札", 144, 54, 8, dark);
    text("大江戸線", 147, 96, 8, dark);
    for (const [x,y] of [[111,56], [164,56], [222,56], [119,99], [201,99]]) {
      ink.fillStyle = magenta;
      ink.beginPath();
      ink.arc(x!, y!, 4, 0, Math.PI * 2);
      ink.fill();
    }
    text("現在地  YOU ARE HERE", 81, 121, 8, magenta);
    text("GTEki", 207, 121, 8, dark);
  });
  tile(4, 285, "#c5d5d1", () => {
    rect(0, 0, 248, 38, dark);
    text("GTEki  /  STATION GRAPHICS", 15, 24, 13, cream);
    ink.fillStyle = "#be6d59";
    ink.beginPath();
    ink.arc(176,119,51,0,Math.PI*2);
    ink.fill();
    for (const [x,y,w] of [[22,145,35], [68,98,43], [112,135,34], [159,177,52]])
      rect(x!,y!,w!,223-y!,x! % 2 ? "#475f66" : "#5f797b");
    rect(0, 223, 248, 62, dark);
    text("新宿  都市の輪郭", 14, 251, 23, cream);
    text("SHINJUKU  /  CITY OUTLINES", 14, 273, 12, "#dec589");
  });
  tile(5, 59, "#262b2b", () => {
    rect(0, 0, 248, 16, "#404949");
    text("列車案内", 9, 12, 10, cream);
    text("DEPARTURES", 59, 11, 8.5, cream);
    text("案内表示例", 194, 11, 8, "#d1cbbd");
    rect(7, 36, 234, 0.65, "#555954");
    text("先発   大門・六本木方面  2分", 10, 31, 13, "#e9be74");
    text("次発   都庁前方面       6分", 10, 52, 13, "#9fd2a7");
  });
  for (const [slot, arrow, car] of [[6, "↑", "3号車"], [7, "↑", "4号車"]] as const) tile(slot, 62, dark, () => {
    rect(0, 57, 248, 5, magenta);
    text(arrow, 9, 39, 30, cream);
    text("エスカレーター / 出口", 39, 26, 14, cream);
    text("Escalator / Exit", 39, 44, 11, cream);
    rect(187, 0, 61, 57, "#7b3c58");
    text(car, 194, 27, 16, cream);
    text("Car", 194, 43, 11, cream);
  });
  tile(8, 51, "#d7d0c0", () => {
    rect(0, 0, 248, 5, "#996078");
    text(">   乗車位置   BOARD HERE   <", 15, 34, 16, dark);
  });
  tile(9, 370, "#c6c4ba", () => {
    rect(9, 9, 230, 352, "#dedbd0");
    rect(18, 74, 212, 35, "#b8625b");
    text("消火栓", 67, 99, 23, cream);
    text("HYDRANT", 56, 129, 19, dark);
    rect(194, 207, 15, 47, "#8d9190");
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false; // GLTFLoader keeps the atlas UVs in glTF's top-left convention.
  texture.anisotropy = 4;
  return texture;
}

async function loadKit(ctx: SceneContext, kit: "exit1" | "escalator" | "platform", bake: "anime" | "dusk") {
  const model = ctx.previewNext && kit === "exit1" ? "exit1_preview" : kit;
  const [{ scene: root }, lightMap] = await Promise.all([
    ctx.loadGlb(`assets/look/gteki_shinjuku_${model}.glb`),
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

export async function loadExitOpening(ctx: SceneContext, look: StationLook) {
  const night = look === "night";
  const { root, lightMap } = await loadKit(ctx, "exit1", night ? "dusk" : "anime");
  const resources = new Set<{ dispose(): void }>([lightMap]);
  root.name = "exit1-baked-look";
  root.userData.gteki_street_surface = true;
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    resources.add(object.geometry);
    for (const m of [object.material].flat() as THREE.MeshStandardMaterial[]) {
      resources.add(m);
      m.fog = false;
      m.userData.exitLook = true;
      if (["gteki_exit1_landing", "gteki_exit1_tread", "gteki_exit1_nosing"].includes(m.name)) {
        object.userData.goldenRole = "stairs_ramps"; // Authored walking finishes already follow the opening.
      }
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
      const enamel = m.name === "gteki_exit1_enamel";
      if (enamel) { m.color.set(night ? "#b9bdc5" : "#d6d9db"); m.roughness = .69; }
      if (m.name === "gteki_exit1_porcelain") m.color.set(night ? "#626574" : "#597a83");
      m.lightMap = lightMap;
      m.lightMapIntensity = night ? 3.0 : 2.05;
      m.customProgramCacheKey = () => `exit1-lightmap-${tiled}-${enamel}`;
      m.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_maps>", `
          irradiance *= .20;
          #include <lights_fragment_maps>
        `);
        shader.vertexShader = `varying vec2 exitTile; varying float exitHeight; varying vec3 exitLocal;\n${shader.vertexShader}`
          .replace("#include <begin_vertex>", "#include <begin_vertex>\n exitTile = uv; exitHeight = (modelMatrix * vec4(position, 1.)).y; exitLocal = position;");
        shader.fragmentShader = `
          varying vec2 exitTile; varying float exitHeight; varying vec3 exitLocal;
          float stripPool(vec3 p, vec3 a, vec3 b) {
            vec3 span = (b - a) * vec3(1., .46, 1.);
            vec3 offset = (p - a) * vec3(1., .46, 1.);
            vec3 nearest = offset - span * clamp(dot(offset, span) / dot(span, span), 0., 1.);
            float d2 = dot(nearest, nearest);
            return .21 * exp(-7. * d2) + .16 * exp(-1.05 * d2);
          }
          ${shader.fragmentShader}
        `.replace("#include <opaque_fragment>", `
          float stairInterior = 1. - smoothstep(-2.45, -.15, exitHeight);
          float bakedLight = dot(texture2D(lightMap, vLightMapUv).rgb, vec3(.2126,.7152,.0722));
          vec3 stairFinish = vec3(.62,.595,.55) * (.85 + min(bakedLight, 1.) * .12) ${tiled ? "* tileFinish" : ""};
          outgoingLight = mix(outgoingLight, stairFinish, stairInterior);
          ${enamel ? "outgoingLight = max(outgoingLight, diffuseColor.rgb * .53);" : ""}
          float peak = max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b));
          float highlight = max(peak - .56, 0.);
          outgoingLight *= min(1., (.56 + .36 * highlight / (highlight + .36)) / max(peak, .001));
          ${enamel ? "outgoingLight *= .40;" : ""}
          // Local fill from each pair of wall strips, visible on the low tier without bloom.
          vec3 stripPoint = vec3(abs(exitLocal.x), exitLocal.yz);
          float spill = stripPool(stripPoint, vec3(1.58, 2.73, 2.775), vec3(1.28, 1.98, 2.775))
                      + stripPool(stripPoint, vec3(1.15, 1.84, 2.775), vec3(.68, .36, 2.775));
          outgoingLight += spill * vec3(1., .94, .85);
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

  const stripMaterial = new THREE.MeshBasicMaterial({
    color: night ? "#fff1df" : "#fffaf1", fog: false, toneMapped: false, side: THREE.DoubleSide,
  });
  stripMaterial.color.multiplyScalar(1.5);
  resources.add(stripMaterial);
  for (const [x0, y0, x1, y1] of [[1.58, 2.73, 1.28, 1.98], [1.15, 1.84, .68, .36]] as const) {
    const stripGeometry = new THREE.PlaneGeometry(.064, stableHypot(x1 - x0, y1 - y0));
    resources.add(stripGeometry);
    for (const side of [-1, 1]) {
      const strip = new THREE.Mesh(stripGeometry, stripMaterial);
      strip.name = "exit1-wall-strip";
      strip.position.set(side * (x0 + x1) / 2, (y0 + y1) / 2, 2.775);
      strip.rotation.z = Math.atan2(side * (x0 - x1), y1 - y0);
      root.add(strip);
    }
  }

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
  return { look, root, dispose() { for (const resource of resources) resource.dispose(); } };
}

export async function loadArrivalDoors(ctx: SceneContext) {
  const platformKit = await loadKit(ctx, "platform", "dusk");
  const resources = new Set<{ dispose(): void }>([platformKit.lightMap]);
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

  let departures: THREE.Mesh | undefined;
  if (ctx.previewNext) {
    // Match the core lightbox in build_shinjuku_interior.py.
    const graphics = interiorGraphics();
    const face = new THREE.PlaneGeometry(2.76, .66);
    const uv = face.attributes.uv!;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (260 + 248 * uv.getX(i)) / 1024, (508 - 248 * uv.getY(i)) / 768);
    }
    const material = new THREE.MeshBasicMaterial({ map: graphics, toneMapped: false });
    if (ctx.previewNext && ctx.quality === "high") markPostFxEmitter(material, "0.35");
    departures = new THREE.Mesh(face, material);
    departures.name = "B7-departures-board";
    departures.position.set(-15.96, -41.01, -107.35);
    departures.rotation.y = Math.PI + Math.atan2(.29, .957);
    departures.userData.gteki_role = "decoration";
    resources.add(graphics).add(face).add(material);
  }
  return { ...platform, departures, dispose() { for (const resource of resources) resource.dispose(); } };
}

export async function loadShaftLook(ctx: SceneContext) {
  const shaft = await loadKit(ctx, "escalator", "dusk");
  const resources = new Set<{ dispose(): void }>([shaft.lightMap]);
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
        const previewNewel = newel && ctx.previewNext;
        m.color.set(previewNewel ? "#767e80" : newel ? "#3a4143" : "#919a99");
        m.roughness = previewNewel ? .58 : newel ? .68 : .55;
        m.envMapIntensity = newel ? .12 : .22;
        indoorBake(m, shaft.lightMap, previewNewel ? 1.02 : newel ? .70 : 1.36);
      }
      if (ctx.previewNext && ctx.quality === "high" && m.name.endsWith("_led")) markPostFxEmitter(m);
    }
  });
  return { root: shaft.root, dispose() { for (const resource of resources) resource.dispose(); } };
}

export async function loadExitLook(ctx: SceneContext, look: StationLook) {
  const [opening, shaft, platform, { scene: architecture }] = await Promise.all([
    loadExitOpening(ctx, look),
    loadShaftLook(ctx),
    loadArrivalDoors(ctx),
    ctx.loadGlb("assets/look/gteki_shinjuku_interior.glb"),
  ]);
  const resources = new Set<{ dispose(): void }>([opening, shaft, platform]);
  const graphics = interiorGraphics();
  const dressing = new THREE.MeshBasicMaterial({ map: graphics, vertexColors: true, toneMapped: false });
  resources.add(graphics).add(dressing);
  architecture.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    resources.add(object.geometry);
    for (const m of [object.material].flat()) resources.add(m);
    object.material = dressing;
    object.userData.gteki_role = "decoration";
  });

  return {
    look, root: opening.root, escalator: shaft.root, platform, architecture,
    underground: undergroundLook,
    dispose() { for (const resource of resources) resource.dispose(); },
  };
}
