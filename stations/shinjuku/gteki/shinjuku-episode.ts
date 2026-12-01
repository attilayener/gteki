import type * as THREE from "three";
import type { SceneContext } from "@gteki/scene-api";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { buildCrowd } from "../../ikebukuro/scene/crowd.ts";

type CommuterParts = ReturnType<typeof buildCrowd>["commuterParts"];

function buildCommuter(T: typeof THREE, parts: CommuterParts, envMap: THREE.Texture, jacket: number, trousers: number, deep = false) {
  const { geo, THIGH_X, THIGH_DY, L_THIGH, L_SHIN, ANKLE_H, CHEST_DY, SHOULDER_X, SHOULDER_DY,
    L_UPPER_ARM, L_FOREARM, HEAD_PIVOT_DY, HEAD_SCALE } = parts;
  const material = (color: number) => new T.MeshStandardMaterial({ color, envMap, envMapIntensity: 0.7, roughness: 0.88, vertexColors: true });
  const coat = material(jacket), legs = material(trousers), skin = material(0xc69374), hair = material(0x282425), shoes = material(0x393833);
  const root = new T.Group();
  const pivot = (parent: THREE.Group, name: string, x: number, y: number, z = 0) => {
    const joint = new T.Group();
    joint.name = name;
    joint.position.set(x, y, z);
    parent.add(joint);
    return joint;
  };
  const part = (joint: THREE.Group, geometry: THREE.BufferGeometry, mat: THREE.Material) => joint.add(new T.Mesh(geometry, mat));

  const thighPitch = deep ? -1.21 : -0.72, shinPitch = deep ? 0.94 : 0.62;
  const hips = pivot(root, "hips", 0, ANKLE_H - THIGH_DY + L_THIGH * Math.cos(thighPitch) + L_SHIN * Math.cos(shinPitch), -0.08);
  const chest = pivot(hips, "chest", 0, CHEST_DY);
  chest.rotation.x = deep ? 0.28 : 0.10;
  part(chest, geo.torso, coat);
  const head = pivot(chest, "head", 0, HEAD_PIVOT_DY);
  head.rotation.x = 0.15;
  head.scale.setScalar(HEAD_SCALE);
  part(head, geo.head, skin);
  part(head, geo.hair0, hair);
  const limbs = ([-1, 1] as const).map(side => {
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
    shoulder.rotation.x = deep ? -0.06 : -0.28;
    part(shoulder, geo.upperArm, coat);
    const elbow = pivot(shoulder, "elbow", 0, -L_UPPER_ARM);
    elbow.rotation.x = deep ? -0.10 : -0.50;
    part(elbow, geo.foreArm, coat);
    const hand = pivot(elbow, "hand", 0, -L_FOREARM);
    part(hand, geo.hand, skin);
    return { hand, knee, ankle };
  });
  return { root, head, limbs, dispose: () => [coat, legs, skin, hair, shoes].forEach(mat => mat.dispose()) };
}

export default function buildEpisode(T: typeof THREE, parts: CommuterParts, envMap: THREE.Texture, feet: THREE.Vector3, yaw: number, hallY: number) {
  const commuter = buildCommuter(T, parts, envMap, 0x66533d, 0x333d43);
  commuter.root.name = "episode-commuter";
  const { hand: left } = commuter.limbs[0]!, { hand: right } = commuter.limbs[1]!;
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
  const fruit = buildFruitScene(T, parts, envMap, hallY);
  const root = new T.Group();
  root.add(commuter.root, fruit.root);

  return {
    root,
    swatTarget: fruit.swatTarget,
    startSwat: fruit.startSwat,
    update: fruit.update,
    dispose() {
      root.removeFromParent();
      fruit.dispose();
      commuter.dispose();
      layer.dispose();
      stitch.dispose();
      navy.dispose();
      white.dispose();
    },
  };
}

function buildFruitScene(T: typeof THREE, parts: CommuterParts, envMap: THREE.Texture, floorY: number) {
  const owner = buildCommuter(T, parts, envMap, 0x38756c, 0x40394c, true);
  owner.root.name = "episode-fruit-owner";
  // Along the south shoulder of the eastbound hall, just past the B1 junction.
  owner.root.position.set(-41.19, floorY, -195.22);
  owner.root.rotation.y = -2.16;
  owner.head.rotation.set(0.22, 0.95, 0, "YXZ");
  const { hand } = owner.limbs[0]!;
  const { ankle, knee } = owner.limbs[1]!;
  const bag = new T.Group();
  bag.name = "episode-bag";
  const bagMat = new T.MeshStandardMaterial({ color: 0xc8a679, roughness: 1, envMap, envMapIntensity: 0.65 });
  const peel = new T.MeshStandardMaterial({ color: 0xff8418, roughness: 0.8, envMap, envMapIntensity: 0.65 });
  const bagParts: THREE.BufferGeometry[] = [];
  const panel = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const geometry = new RoundedBoxGeometry(w, h, d, 1, 0.008);
    bagParts.push(geometry);
    const mesh = new T.Mesh(geometry, bagMat);
    mesh.position.set(x, y, z);
    bag.add(mesh);
  };
  panel(0.24, 0.023, 0.15, 0, -0.098, 0);
  panel(0.24, 0.18, 0.018, 0, -0.015, -0.075);
  panel(0.24, 0.12, 0.018, 0, -0.045, 0.075);
  for (const side of [-1, 1]) panel(0.02, 0.17, 0.15, side * 0.113, -0.019, 0);
  owner.root.worldToLocal(hand.getWorldPosition(bag.position));
  bag.position.add(new T.Vector3(0.08, -0.12, 0.10));
  bag.rotation.x = 0.32;
  owner.root.add(bag);
  hand.attach(bag);

  const radius = 0.047;
  const orangeGeometry = new T.SphereGeometry(radius, 18, 12);
  const orange = new T.Mesh(orangeGeometry, peel);
  orange.name = "episode-tangerine";
  orange.position.set(0, 0.028, 0.025);
  orange.scale.y = 0.91;
  bag.add(orange);

  const lip = bag.localToWorld(new T.Vector3(0, 0.03, 0.085));
  const start = orange.getWorldPosition(new T.Vector3());
  const impact = bag.localToWorld(new T.Vector3(0, 0, 0.29)).setY(floorY + radius);
  const shoe = ankle.localToWorld(new T.Vector3(0, 0, 0.18));
  const end = shoe.clone().setY(floorY + radius);
  end.addScaledVector(impact.clone().sub(end).normalize(), radius + 0.015);
  const rollAxis = new T.Vector3().crossVectors(new T.Vector3(0, 1, 0), end.clone().sub(impact)).normalize()
    .applyAxisAngle(new T.Vector3(0, 1, 0), -owner.root.rotation.y);
  const initialKnee = knee.rotation.x, initialAnkle = ankle.rotation.x;
  const smooth = T.MathUtils.smoothstep;
  let elapsed: number | undefined;
  let turn = 0;
  let audio: SceneContext["audio"];
  return {
    root: owner.root,
    swatTarget(position: THREE.Vector3) {
      return elapsed === undefined && position.distanceTo(lip) <= 0.52 ? lip : null;
    },
    startSwat(position: THREE.Vector3, output?: SceneContext["audio"]) {
      elapsed = 0;
      const local = owner.root.worldToLocal(position.clone());
      turn = Math.atan2(local.x, local.z);
      audio = output;
      return (avatar: THREE.Object3D, position: THREE.Vector3, seconds: number) => {
        if (seconds >= 0.65) return 0;
        const heading = Math.atan2(position.x - lip.x, position.z - lip.z) - avatar.rotation.y;
        const reach = smooth(seconds, 0, 0.17) * (1 - smooth(seconds, 0.50, 0.65));
        avatar.rotation.y += Math.atan2(Math.sin(heading), Math.cos(heading)) * reach;
        const spring = smooth(seconds, 0.08, 0.24) * (1 - smooth(seconds, 0.24, 0.52));
        const step = lip.clone().sub(position).setY(0).multiplyScalar(0.73);
        avatar.position.addScaledVector(step, spring);
        avatar.position.y += 0.235 * spring;
        return smooth(seconds, 0, 0.24) * (1 - smooth(seconds, 0.24, 0.53));
      };
    },
    update(dt: number) {
      if (elapsed === undefined || elapsed >= 3) return;
      const previous = elapsed;
      elapsed = Math.min(3, elapsed + dt);
      if (elapsed >= 0.24) {
        if (orange.parent === bag) owner.root.attach(orange);
        const fall = T.MathUtils.clamp((elapsed - 0.24) / 0.29, 0, 1);
        const travel = 1 - (1 - smooth(elapsed, 0.53, 1.36)) ** 1.5;
        const p = start.clone().lerp(impact, fall).lerp(end, travel);
        p.y = T.MathUtils.lerp(start.y, impact.y, fall ** 2);
        orange.position.copy(owner.root.worldToLocal(p));
        orange.quaternion.setFromAxisAngle(rollAxis, travel * impact.distanceTo(end) / radius);
      }
      if (previous < 0.53 && elapsed >= 0.53 && audio) playTileThump(audio);
      const foot = smooth(elapsed, 1.12, 1.28) * (1 - smooth(elapsed, 1.28, 1.36));
      knee.rotation.x = initialKnee - 0.18 * foot;
      ankle.rotation.x = initialAnkle + 0.18 * foot;
      owner.head.rotation.y = T.MathUtils.lerp(0.95, turn, smooth(elapsed, 1.48, 2.8));
      owner.head.rotation.x = T.MathUtils.lerp(0.22, 0.62, smooth(elapsed, 1.48, 2.8));
    },
    dispose() {
      owner.dispose();
      for (const geometry of bagParts) geometry.dispose();
      orangeGeometry.dispose();
      bagMat.dispose();
      peel.dispose();
    },
  };
}

function playTileThump({ context, destination }: NonNullable<SceneContext["audio"]>): void {
  const time = context.currentTime;
  const tap = context.createOscillator(), gain = context.createGain();
  tap.type = "triangle";
  tap.frequency.setValueAtTime(240, time);
  tap.frequency.exponentialRampToValueAtTime(72, time + 0.045);
  gain.gain.setValueAtTime(0.19, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.085);
  tap.connect(gain).connect(destination);
  tap.start(time);
  tap.stop(time + 0.09);
}
