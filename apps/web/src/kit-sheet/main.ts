import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { loadGlbAvatar } from "../explorer/avatarGlb.ts";
import { CAT_AVATAR_GLB_URL, CAT_AVATAR_HEIGHT_M } from "../explorer/avatarSelection.ts";
import { contactShadow } from "../explorer/contactShadow.ts";
import { resolveLighting } from "../explorer/lighting.ts";
import { POSTFX_HIGH, PostFx } from "../explorer/postfx.ts";
import { lightboxFaces, pieceUrl, washMaterial } from "./pieces.ts";
import "./style.css";

const requested = new URLSearchParams(location.search).get("tier");
const phone = matchMedia("(pointer: coarse)").matches || Math.min(screen.width, screen.height) < 700;
const tier = requested === "high" || requested === "low" ? requested : phone ? "low" : "high";
const lighting = resolveLighting({ lighting: "scene", exposure: 1 }, tier);
const loader = new GLTFLoader();

async function loadPiece(name: string, x: number, z = 0, yaw = 0) {
  const { scene } = await loader.loadAsync(pieceUrl(tier, name));
  scene.position.set(x, 0, z);
  scene.rotation.y = yaw;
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

  scene.add(new THREE.HemisphereLight(0xfff4e6, 0x918678, 1.65));
  const overhead = new THREE.DirectionalLight(0xfff6e9, 1.35);
  overhead.position.set(0, 5.1, .6);
  const fill = new THREE.DirectionalLight(0xe7efff, .75);
  fill.position.set(0, 2.6, 4);
  scene.add(overhead, fill);
  return scene;
}

function render(canvas: HTMLCanvasElement, scene: THREE.Scene) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: tier === "low" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = lighting.toneMappingExposure;

  const camera = new THREE.PerspectiveCamera(31.5, 1, .5, 20);
  camera.position.set(1.06, 1.25, 7.43);
  camera.lookAt(0, 1.40, 0);
  renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  const post = tier === "high" ? new PostFx(renderer, scene, camera, {
    ...POSTFX_HIGH, reflections: false, grade: { ...POSTFX_HIGH.grade, vignette: .05 },
  }) : null;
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
  const [cove, lightbox, shop, tactile, cat, faces] = await Promise.all([
    loadPiece("cove", -.72), loadPiece("lightbox", 1.05), loadPiece("shopfront", -.73, .08),
    loadPiece("tactile", .72, .67, -.58),
    loadGlbAvatar(CAT_AVATAR_GLB_URL, { quality: tier, cat: true, heightM: CAT_AVATAR_HEIGHT_M }),
    lightboxFaces(THREE, [true, false].map(westOnLeft => ({ westOnLeft, back: !westOnLeft,
      blocks: [{ exits: ["37", "36", "27", "22", "34"].map(label => ({ label })),
      gates: [{ id: "jr-central-gate-1", ja: "JR 中央1改札", en: "Central 1 Gate" },
        { id: "jr-central-gate-2", ja: "JR 中央2改札", en: "Central 2 Gate" }] }] }))),
  ]);

  const concourse = stage(ceiling);
  // Four slab edges leave the cove open at the very same ceiling datum as the rod mounts.
  for (const [left, right, rear, front] of [
    [-2.88, -1.44, -1.3, .52], [0, 2.88, -1.3, .52],
    [-1.44, 0, -1.3, -.27], [-1.44, 0, .27, .52],
  ] as const) {
    box(concourse, [right - left, .11, front - rear],
      [(left + right) / 2, ceiling + .055, (rear + front) / 2], 0xc5bdab);
  }
  lightbox.scale.x = 1.7;
  lightbox.add(faces.face(0), faces.face(1));
  const columnContact = contactShadow(1.35, 1.25);
  columnContact.position.set(-2.16, .007, .01);
  const ceilingWash = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 1.66), washMaterial(THREE, 0xffe9c3, .23));
  ceilingWash.rotateX(Math.PI / 2);
  ceilingWash.position.set(-.72, ceiling - .007, -.24);
  concourse.add(columnContact, ceilingWash);
  concourse.add(column, cove, lightbox);

  const retail = stage(ceiling);
  const spill = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2.05), washMaterial(THREE, 0xffd29a, .68));
  spill.rotateX(-Math.PI / 2);
  spill.position.set(-.73, .014, .55);
  cat.root.position.set(1.52, 0, .49);
  cat.root.rotation.y = 2.18;
  cat.update(0, 0);
  const shadow = contactShadow(.28, .48);
  shadow.position.set(1.52, .007, .49);
  retail.add(shop, tactile, cat.root, shadow, spill);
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
