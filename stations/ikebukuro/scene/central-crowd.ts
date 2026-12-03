// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import type * as Three from "three";
import { buildCrowd, LOW_QUALITY_MAX_COUNT, type Lane } from "./crowd.ts";
import { buildCommuterCrowd } from "../../../packages/scene-api/src/commuterCrowd.ts";
import { contactShadow } from "../../../apps/web/src/explorer/contactShadow.ts";
import { fetchGlb } from "../../../apps/web/src/explorer/fetchGlb.ts";
import type { SignLayout } from "./signs.ts";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { variants } from "../../../tools/blender/character/commuter-variants.provenance.json";

const spine = ["c_w__w_c", "c_w__c_mid", "c_mid__c_g2", "c_g2__c_c", "c_c__c_e1", "c_e1__c_n", "c_n__c_e2"];
const bays = ["c_mid__g_jr_c1", "g_jr_c2__c_g2"];
const central = new Set([...spine, ...bays]);

type CrowdArgs = Parameters<typeof buildCrowd>;

function centralLanes(THREE: typeof Three, edges: CrowdArgs[1], toRenderer: CrowdArgs[2], lanes: Record<string, Lane>) {
  function lane(id: string, reverse = false) {
    const edge = edges.find(edge => edge.id === id)!;
    const extent = lanes[id]!;
    const points: { center: Three.Vector3; left: number; right: number }[] = [];
    let distance = 0;
    for (let i = 1; i < edge.geometry.length; i++) {
      const a = edge.geometry[i - 1]!, b = edge.geometry[i]!;
      const start = toRenderer(a.x, a.y, a.z!), end = toRenderer(b.x, b.y, b.z!);
      const length = Math.hypot(end.x - start.x, end.z - start.z);
      const steps = Math.ceil(length * 5);
      for (let j = 0; j < steps + Number(i === edge.geometry.length - 1); j++) {
        const t = j / steps;
        const k = Math.min(extent.left.length - 1, Math.floor((distance + t * length) / extent.stepM));
        // Use the narrower adjacent limits near a change in width to begin yielding before it.
        const width = (side: number[], inset: number) => Math.max(0, Math.min(side[k]!, side[Math.max(0, k - 1)]!, side[Math.min(side.length - 1, k + 1)]!) - inset);
        // Keep the open shoulder usable where the opposite side faces the c_g2 sign.
        const left = width(extent.left, .16), right = width(extent.right, id === "c_mid__c_g2" ? .08 : .16);
        points.push({ center: new THREE.Vector3().lerpVectors(start, end, t), left: reverse ? right : left, right: reverse ? left : right });
      }
      distance += length;
    }
    return reverse ? points.reverse() : points;
  }

  const route = spine.map((id, i) => lane(id, i === 0));
  const cMid = route[0]!.length + route[1]!.length - 2;
  // Seed the busy central sightline while keeping the journeys through the full hall.
  const centralM = [-4, -8, -12, -16, -20, -24, -28, -33, 4, 10];
  // The open side of the column row carries a second stream through Central B1.
  // The preview walk probe verified the floor and collider clearance at the centre and both shoulders.
  const passing = [[-59, 86], [-51, 83], [-44, 81.5], [-36, 77.8], [-28, 74.1], [-22, 72.2], [-17, 72.4]]
    .map(([x, y]) => toRenderer(x!, y!, 27.91));
  const passingPoints = passing.slice(1).flatMap((end, i) => {
    const start = passing[i]!;
    const steps = Math.ceil(start.distanceTo(end) * 5);
    return Array.from({ length: steps + Number(i === passing.length - 2) }, (_, j) => ({
      center: start.clone().lerp(end, j / steps), left: .5, right: .5,
    }));
  });
  return [
    { points: route.flatMap((points, i) => points.slice(i === 0 ? 0 : 1)),
      count: { low: 15, high: 20 }, starts: centralM.map(m => cMid + m * 5) },
    { points: passingPoints, count: { low: 6, high: 6 }, starts: [122, 95, 81, 55, 41, 15] },
    ...bays.map((id, i) => {
      const points = lane(id, i === 1);
      return { points: points.slice(Math.floor(points.length * .3), Math.floor(points.length * .6)), count: { low: 1, high: 1 }, waiting: true };
    }),
  ];
}

async function buildCentralCrowd(THREE: typeof Three, edges: CrowdArgs[1], toRenderer: CrowdArgs[2],
  maxCount: number, envMap: Three.Texture, lanes: Record<string, Lane>, band: CrowdArgs[6], gates: CrowdArgs[7],
  signs: readonly SignLayout[],
) {
  const tier = maxCount <= LOW_QUALITY_MAX_COUNT ? "low" : "high";
  const loader = new GLTFLoader();
  const ext = import.meta.env.PROD ? ".glb.gz" : ".glb";
  const models = await Promise.all(variants.map(async ({ id, palette }) => {
    const { scene } = await fetchGlb(loader, `${import.meta.env.BASE_URL}commuter-variants/${tier}/${id}${ext}`);
    scene.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const material = object.material as Three.MeshStandardMaterial;
      material.color.set(palette[material.name.slice("gteki_commuter_".length) as keyof typeof palette]);
    });
    return scene;
  }));
  const segments = centralLanes(THREE, edges, toRenderer, lanes);
  const modern = buildCommuterCrowd(THREE, segments, models, tier, envMap, contactShadow(.37, .53));
  const replaced = segments.reduce((sum, lane) => sum + lane.count[tier], 0);
  const legacy = buildCrowd(THREE, edges.filter(edge => !central.has(edge.id)), toRenderer, maxCount - replaced, envMap, lanes, band, gates);
  const group = new THREE.Group();
  group.name = "ikebukuro-preview-crowd";
  group.add(legacy.group, modern.group);
  group.visible = legacy.group.visible;
  const eye = new THREE.Vector3(1e8, 1e8, 1e8);
  const frustum = new THREE.Frustum(), matrix = new THREE.Matrix4();
  const bounds = new THREE.Sphere(new THREE.Vector3(), 1.5);
  const sign = new THREE.Vector3();
  const banners = signs.filter(({ id }) => id.startsWith("sign-c_"))
    .map(({ position: p }) => toRenderer(p.x, p.y, p.z));
  const direction = new THREE.Vector3(), delta = new THREE.Vector3();
  let walkSign: Three.Vector3 | null = null, guideSign: Three.Vector3 | null = null;
  const view = { eye, cat: null as Three.Vector3 | null, sign: null as Three.Vector3 | null,
    visible: (point: Three.Vector3) => point.distanceTo(eye) < 5 ||
      frustum.intersectsSphere(bounds.set(bounds.center.copy(point).addScaledVector(up, .85), 1.5)) };
  const up = new THREE.Vector3(0, 1, 0);
  const setView = (camera: Three.Camera) => {
    camera.getWorldDirection(direction);
    eye.setFromMatrixPosition(camera.matrixWorld);
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    walkSign = null;
    let nearest = 18;
    for (const banner of banners) {
      delta.subVectors(banner, eye);
      const distance = delta.length();
      if (distance >= nearest || delta.dot(direction) < distance * .77 || !frustum.containsPoint(banner)) continue;
      nearest = distance;
      walkSign = banner;
    }
  };
  modern.group.visible = false;
  return {
    ...legacy, group,
    blocksCatMove: (...args: Parameters<typeof modern.blocksCatMove>) => group.visible && modern.blocksCatMove(...args),
    setCameraFocus(...args: Parameters<typeof legacy.setCameraFocus>) {
      legacy.setCameraFocus(...args);
      guideSign = args[3] ? sign.copy(args[3]) : null;
      if (args[4]) setView(args[4].camera);
    },
    update(dt: number, elapsed: number, camera?: Three.Camera, catFeet?: Three.Vector3) {
      legacy.update(dt, elapsed);
      if (!group.visible) return;
      if (camera) setView(camera);
      view.sign = guideSign ?? walkSign;
      view.cat = catFeet ?? null;
      modern.update(dt, elapsed, view);
      modern.group.visible = true;
    },
    nearby: () => legacy.nearby() + modern.people.filter(person => person.position.distanceToSquared(eye) < 64).length,
    dispose() { legacy.dispose(); modern.dispose(); },
  };
}

export { buildCentralCrowd, centralLanes };
