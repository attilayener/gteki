import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { loadGlbAvatar } from "./explorer/avatarGlb.ts";
import { fetchGlb } from "./explorer/fetchGlb.ts";
import { CAT_AVATAR_HEIGHT_M } from "./explorer/avatarSelection.ts";
import { contactShadow } from "./explorer/contactShadow.ts";
import { resolveLighting } from "./explorer/lighting.ts";
import { PostFx, POSTFX_HIGH } from "./explorer/postfx.ts";
import { variants } from "../../../tools/blender/character/commuter-variants.provenance.json";

const stage = document.querySelector<HTMLElement>("#stage")!;
const status = document.querySelector<HTMLElement>("#status")!;
const motion = document.querySelector<HTMLButtonElement>("#motion")!;
const requestedTier = new URLSearchParams(location.search).get("tier");
const low = requestedTier === "low" || (requestedTier !== "high" && matchMedia("(max-width: 700px)").matches);

/** The same warm strips and floor bounce that light the current Ikebukuro ambient crowd. */
function centralEnvironment(renderer: THREE.WebGLRenderer) {
  const probe = new THREE.Scene();
  probe.background = new THREE.Color(0x2a2722);
  const strip = new THREE.BoxGeometry(.6, .05, 6);
  const light = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, .97, .92).multiplyScalar(6) });
  for (let i = -3; i <= 3; i++) {
    const panel = new THREE.Mesh(strip, light);
    panel.position.set(i * 2.2, 3, 0);
    probe.add(panel);
  }
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial({ color: 0x6b655c }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.6;
  probe.add(floor);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(probe, .02);
  pmrem.dispose();
  strip.dispose();
  light.dispose();
  floor.geometry.dispose();
  floor.material.dispose();
  return target;
}

async function start() {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.toneMapping = THREE.AgXToneMapping;
  const lighting = resolveLighting({ lighting: "scene", exposure: 1 }, low ? "low" : "high");
  renderer.toneMappingExposure = lighting.toneMappingExposure;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  stage.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x766e64);
  scene.add(new THREE.HemisphereLight(0xfff4e6, 0x5a544b, .06));
  const env = centralEnvironment(renderer);
  scene.environment = env.texture;
  scene.environmentIntensity = .7;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(70, 70), new THREE.MeshStandardMaterial({
    color: 0x9d9589, roughness: .70,
  }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  const loader = new GLTFLoader();
  const tier = low ? "low" : "high";
  const base = import.meta.env.BASE_URL;
  const ext = import.meta.env.PROD ? ".glb.gz" : ".glb";
  const [cat, ...models] = await Promise.all([
    loadGlbAvatar(`${base}avatars/cat${ext}`, { quality: tier, heightM: CAT_AVATAR_HEIGHT_M, cat: true }),
    ...variants.map(async ({ id, palette }) => {
      const { scene: model } = await fetchGlb(loader, `${base}commuter-variants/${tier}/${id}${ext}`);
      model.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        const material = object.material as THREE.MeshStandardMaterial;
        const slot = material.name.slice("gteki_commuter_".length) as keyof typeof palette;
        material.color.set(palette[slot]);
      });
      return model;
    }),
  ]);
  cat.setEnvMap(env.texture, .7);

  const lineup = [...models, cat.root].map((model, i) => {
    const stand = new THREE.Group();
    stand.position.x = (3 - i) * .89;
    const shadow = contactShadow(i < models.length ? .38 : .32, .56);
    shadow.scale.set(i < models.length ? 1 : .86, 1, i < models.length ? .76 : 1.24);
    stand.add(shadow, model);
    scene.add(stand);
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = variants[i]?.label ?? "Silver tabby";
    stage.append(label);
    return { stand, model, label };
  });

  const camera = new THREE.PerspectiveCamera(29, 1, .1, 80);
  const post = low ? null : new PostFx(renderer, scene, camera, POSTFX_HIGH);
  post?.setBloomThreshold(lighting.bloomThreshold);
  let width = 0, height = 0, portrait = false;
  function configureView(center: number, span: number, viewHeight: number) {
    camera.aspect = width / viewHeight;
    const visibleHeight = Math.max(2.24, span / camera.aspect);
    const distance = visibleHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
    camera.position.set(center, 1.25 + distance * .08, -distance);
    camera.lookAt(center, .92, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  function renderView(first: number, end: number, top: number, viewHeight: number) {
    const center = (lineup[first]!.stand.position.x + lineup[end - 1]!.stand.position.x) / 2;
    configureView(center, portrait ? 3.42 : 6.22, viewHeight);
    const below = height - top - viewHeight;
    renderer.setViewport(0, below, width, viewHeight);
    if (portrait) renderer.setScissor(0, below, width, viewHeight);
    for (const [i, { stand, label }] of lineup.entries()) {
      stand.visible = i >= first && i < end;
      if (!stand.visible) continue;
      const point = new THREE.Vector3(stand.position.x, -.15, -.09).project(camera);
      label.style.left = `${(point.x + 1) * width / 2}px`;
      label.style.top = `${top + (1 - point.y) * viewHeight / 2}px`;
    }
    if (post) post.render(0);
    else renderer.render(scene, camera);
  }

  function resize() {
    width = stage.clientWidth;
    height = stage.clientHeight;
    portrait = low && width < height;
    renderer.setSize(width, height, false);
    renderer.setScissorTest(portrait);
    post?.setSize(width, height);
  }
  resize();
  window.addEventListener("resize", resize);

  let paused = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let time = 0, previous = performance.now();
  motion.textContent = paused ? "Play" : "Pause";
  motion.disabled = false;
  motion.onclick = () => {
    paused = !paused;
    previous = performance.now();
    motion.textContent = paused ? "Play" : "Pause";
  };
  const draw = (now: number) => {
    const dt = Math.max(0, (now - previous) / 1000);
    previous = now;
    if (!paused) time += dt;
    for (const [i, { model }] of lineup.entries()) {
      model.rotation.y = i === models.length ? .30 : (i - 2.5) * .14 + time * Math.PI / 9;
    }
    cat.update(paused ? 0 : Math.min(dt, .08), 0);
    if (portrait) {
      const split = Math.floor(height / 2);
      renderView(0, 3, 0, split);
      renderView(3, lineup.length, split, height - split);
    } else {
      renderView(0, lineup.length, 0, height);
    }
    requestAnimationFrame(draw);
  };
  draw(previous);
  status.hidden = true;
  stage.dataset.ready = tier;
}

void start().catch((error: unknown) => {
  status.textContent = "Could not load the turntable.";
  throw error;
});
