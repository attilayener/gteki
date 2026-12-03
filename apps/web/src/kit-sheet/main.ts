import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { loadGlbAvatar } from "../explorer/avatarGlb.ts";
import { CAT_AVATAR_GLB_URL, CAT_AVATAR_HEIGHT_M } from "../explorer/avatarSelection.ts";
import { contactShadow } from "../explorer/contactShadow.ts";
import { resolveLighting } from "../explorer/lighting.ts";
import { PostFx } from "../explorer/postfx.ts";
import "./style.css";

const urls = import.meta.glob<string>("./assets/*/*.glb", {
  eager: true, query: "?url&no-inline", import: "default",
});
const requested = new URLSearchParams(location.search).get("tier");
const phone = matchMedia("(pointer: coarse)").matches || Math.min(screen.width, screen.height) < 700;
const tier = requested === "high" || requested === "low" ? requested : phone ? "low" : "high";
const lighting = resolveLighting({ lighting: "scene", exposure: 1 }, tier);
const loader = new GLTFLoader();

async function loadPiece(name: string, x: number, z = 0, yaw = 0) {
  const { scene } = await loader.loadAsync(urls[`./assets/${tier}/${name}.glb`]!);
  scene.position.set(x, 0, z);
  scene.rotation.y = yaw;
  scene.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      object.castShadow = !(object.material as THREE.Material).transparent;
      object.receiveShadow = true;
    }
  });
  return scene;
}

function box(scene: THREE.Scene, size: [number, number, number], at: [number, number, number], color: number, roughness = .65) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshStandardMaterial({ color, roughness }));
  mesh.position.set(...at);
  mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}

function stage(ceiling: number) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x3c3933);
  box(scene, [5.76, .16, 2.8], [0, -.08, .10], 0xa6a298, .45);
  box(scene, [5.76, ceiling, .07], [0, ceiling / 2, -1.29], 0xb6b0a1);
  box(scene, [5.76, .11, .035], [0, .055, -1.236], 0x38332e);

  const joints: number[] = [];
  for (let x = -2.4; x <= 2.41; x += .6) joints.push(x, .001, -1.25, x, .001, 1.50);
  for (let z = -.9; z <= 1.5; z += .6) joints.push(-2.88, .001, z, 2.88, .001, z);
  const grid = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(joints, 3));
  scene.add(new THREE.LineSegments(grid, new THREE.LineBasicMaterial({ color: 0x514d44, transparent: true, opacity: .26 })));

  scene.add(new THREE.HemisphereLight(0xfff4e6, 0x5a544b, .68));
  const light = new THREE.DirectionalLight(0xfff1e2, 2.12);
  light.position.set(-2.8, 5.1, 4.7);
  light.castShadow = true;
  light.shadow.mapSize.setScalar(tier === "high" ? 1024 : 512);
  Object.assign(light.shadow.camera, { left: -4, right: 4, top: 3, bottom: -3, near: .5, far: 13 });
  light.shadow.normalBias = .012;
  scene.add(light);
  const fill = new THREE.DirectionalLight(0xd9e5f3, .55);
  fill.position.set(4, 2.6, 2.4);
  scene.add(fill);
  return scene;
}

function render(canvas: HTMLCanvasElement, scene: THREE.Scene) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: tier === "low" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = lighting.toneMappingExposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const camera = new THREE.PerspectiveCamera(31.5, 1, .5, 20);
  camera.position.set(1.06, 1.25, 7.43);
  camera.lookAt(0, 1.40, 0);
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  const post = tier === "high" ? new PostFx(renderer, scene, camera) : null;
  post?.setBloomThreshold(lighting.bloomThreshold);
  const transparent: THREE.Object3D[] = [];
  scene.traverse((object) => {
    if (object instanceof THREE.Mesh && (object.material as THREE.Material).transparent) transparent.push(object);
  });
  post?.setOcclusionExcluded(...transparent);

  const draw = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    if (post) {
      post.setSize(width, height);
      post.render(0);
    } else renderer.render(scene, camera);
  };
  draw();
  new ResizeObserver(draw).observe(canvas);
}

async function showSheet() {
  document.querySelector(`[data-tier="${tier}"]`)!.setAttribute("aria-current", "page");
  const column = await loadPiece("column", -2.16);
  const ceiling = new THREE.Box3().setFromObject(column).max.y;
  const [cove, lightbox, shop, tactile, cat] = await Promise.all([
    loadPiece("cove", -.72), loadPiece("lightbox", 1.36), loadPiece("shopfront", -1.21, .08),
    loadPiece("tactile", .72, .67, -.58),
    loadGlbAvatar(CAT_AVATAR_GLB_URL, { quality: tier, cat: true, heightM: CAT_AVATAR_HEIGHT_M }),
  ]);

  const concourse = stage(ceiling);
  box(concourse, [5.76, .11, 1.82], [0, ceiling + .055, -.39], 0xc5bdab);
  concourse.add(column, cove, lightbox);

  const retail = stage(ceiling);
  const shopLight = new THREE.PointLight(0xffc382, 2.2, 2);
  shopLight.position.set(-1.21, 1.93, -.12);
  cat.root.position.set(1.52, 0, .49);
  cat.root.rotation.y = 2.18;
  cat.update(0, 0);
  const shadow = contactShadow(.28, .48);
  shadow.position.set(1.52, .007, .49);
  retail.add(shop, tactile, cat.root, shadow, shopLight);
  box(retail, [.024, 1.70, .024], [2.24, .85, .55], 0xeee5ce);
  for (const y of [.012, 1.688]) box(retail, [.23, .024, .035], [2.24, y, .55], 0xeee5ce);

  render(document.querySelector<HTMLCanvasElement>("#concourse")!, concourse);
  render(document.querySelector<HTMLCanvasElement>("#retail")!, retail);
  document.querySelector("#status")!.remove();
  document.body.dataset.rendered = tier;
}

void showSheet().catch((error: unknown) => {
  document.querySelector("#status")!.textContent = `Could not load the kit. ${String(error)}`;
  throw error;
});
