import type * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { buildCrowd } from "../../ikebukuro/scene/crowd.ts";

type CommuterParts = ReturnType<typeof buildCrowd>["commuterParts"];

function buildCommuter(T: typeof THREE, parts: CommuterParts, envMap: THREE.Texture, jacket: number, trousers: number) {
  const { geo, THIGH_X, THIGH_DY, L_THIGH, L_SHIN, ANKLE_H, CHEST_DY, SHOULDER_X, SHOULDER_DY,
    L_UPPER_ARM, L_FOREARM, HEAD_PIVOT_DY, HEAD_SCALE } = parts;
  const material = (color: number) => new T.MeshStandardMaterial({ color, envMap, envMapIntensity: 0.7, roughness: 0.88, vertexColors: true });
  const coat = material(jacket), legs = material(trousers), skin = material(0xc69374), hair = material(0x282425), shoes = material(0x393833);
  const root = new T.Group();
  root.name = "episode-commuter";
  const pivot = (parent: THREE.Group, name: string, x: number, y: number, z = 0) => {
    const joint = new T.Group();
    joint.name = name;
    joint.position.set(x, y, z);
    parent.add(joint);
    return joint;
  };
  const part = (joint: THREE.Group, geometry: THREE.BufferGeometry, mat: THREE.Material) => joint.add(new T.Mesh(geometry, mat));

  // A planted, shallow squat keeps the mat low and lets the commuter keep their face up.
  const thighPitch = -0.72, shinPitch = 0.62;
  const hips = pivot(root, "hips", 0, ANKLE_H - THIGH_DY + L_THIGH * Math.cos(thighPitch) + L_SHIN * Math.cos(shinPitch), -0.08);
  const chest = pivot(hips, "chest", 0, CHEST_DY);
  chest.rotation.x = 0.10;
  part(chest, geo.torso, coat);
  const head = pivot(chest, "head", 0, HEAD_PIVOT_DY);
  head.rotation.x = 0.15;
  head.scale.setScalar(HEAD_SCALE);
  part(head, geo.head, skin);
  part(head, geo.hair0, hair);
  const hands = [-1, 1].map(side => {
    const hip = pivot(hips, "thigh", side * THIGH_X, THIGH_DY);
    hip.rotation.x = thighPitch;
    part(hip, geo.thigh, legs);
    const knee = pivot(hip, "knee", 0, -L_THIGH);
    knee.rotation.x = shinPitch - thighPitch;
    part(knee, geo.shin, legs);
    const ankle = pivot(knee, "shoe", 0, -L_SHIN);
    ankle.rotation.x = -shinPitch;
    part(ankle, geo.shoe, shoes);

    const shoulder = pivot(chest, "shoulder", side * SHOULDER_X, SHOULDER_DY);
    shoulder.rotation.x = -0.28;
    part(shoulder, geo.upperArm, coat);
    const elbow = pivot(shoulder, "elbow", 0, -L_UPPER_ARM);
    elbow.rotation.x = -0.50;
    part(elbow, geo.foreArm, coat);
    const hand = pivot(elbow, "hand", 0, -L_FOREARM);
    part(hand, geo.hand, skin);
    return hand;
  });
  return { root, hands, dispose: () => [coat, legs, skin, hair, shoes].forEach(mat => mat.dispose()) };
}

export default function buildEpisode(T: typeof THREE, parts: CommuterParts, envMap: THREE.Texture, feet: THREE.Vector3, yaw: number) {
  const commuter = buildCommuter(T, parts, envMap, 0x66533d, 0x333d43);
  const [left, right] = commuter.hands as [THREE.Group, THREE.Group];
  const mat = new T.Group();
  mat.name = "episode-navy-mat";
  const navy = new T.MeshStandardMaterial({ color: 0x172344, roughness: 1 });
  const white = new T.MeshBasicMaterial({ color: 0xf7f5ed });
  const layer = new RoundedBoxGeometry(0.37, 0.23, 0.032, 2, 0.015);
  const stitch = new RoundedBoxGeometry(0.021, 0.009, 0.006, 1, 0.003);
  const back = new T.Mesh(layer, navy), front = new T.Mesh(layer, navy);
  back.position.set(-0.004, 0.012, -0.026);
  mat.add(back, front);
  for (let i = 0; i < 3; i++) {
    const thread = new T.Mesh(stitch, white);
    thread.name = "mat-stitch";
    thread.position.set(0.094 + i * 0.027, 0.079, 0.018);
    thread.rotation.z = Math.PI / 3;
    mat.add(thread);
  }
  mat.position.copy(left.getWorldPosition(new T.Vector3())).lerp(right.getWorldPosition(new T.Vector3()), 0.5);
  mat.position.y -= 0.065;
  mat.position.z += 0.042;
  mat.rotation.x = -0.16;
  right.attach(mat);
  commuter.root.position.copy(feet);
  commuter.root.rotation.y = yaw;

  return {
    root: commuter.root,
    dispose() {
      commuter.root.removeFromParent();
      commuter.dispose();
      layer.dispose();
      stitch.dispose();
      navy.dispose();
      white.dispose();
    },
  };
}
