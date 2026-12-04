import type * as THREE from "three";
import type { SceneContext, StationScene } from "@gteki/scene-api";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { buildCrowd } from "../../ikebukuro/scene/crowd.ts";

type CommuterParts = ReturnType<typeof buildCrowd>["commuterParts"];
type VisitUpperBody = Parameters<NonNullable<StationScene["forEachCommuterUpperBody"]>>[0];

function propCorners(T: typeof THREE, prop: THREE.Group) {
  const bounds = new T.Box3();
  for (const child of prop.children as THREE.Mesh[]) {
    child.geometry.computeBoundingBox();
    child.updateMatrix();
    bounds.union(child.geometry.boundingBox!.clone().applyMatrix4(child.matrix));
  }
  const { min, max } = bounds;
  return [min.x, max.x].flatMap(x => [min.y, max.y].flatMap(y => [min.z, max.z].map(z => new T.Vector3(x, y, z))));
}

function buildCommuter(T: typeof THREE, parts: CommuterParts, envMap: THREE.Texture, jacket: number, trousers: number, standing = false) {
  const { geo, THIGH_X, THIGH_DY, L_THIGH, L_SHIN, ANKLE_H, CHEST_DY, SHOULDER_X, SHOULDER_DY,
    L_UPPER_ARM, L_FOREARM, HEAD_PIVOT_DY, HEAD_SCALE } = parts;
  const material = (color: number) => new T.MeshStandardMaterial({ color, envMap, envMapIntensity: 0.7, roughness: 0.88, vertexColors: true });
  const coat = material(jacket), legs = material(trousers), skin = material(0xc69374), hair = material(0x282425), shoes = material(0x393833);
  const root = new T.Group();
  root.userData.gteki_role = "character";
  const pivot = (parent: THREE.Group, name: string, x: number, y: number, z = 0) => {
    const joint = new T.Group();
    joint.name = name;
    joint.position.set(x, y, z);
    parent.add(joint);
    return joint;
  };
  const part = (joint: THREE.Group, geometry: THREE.BufferGeometry, mat: THREE.Material) => joint.add(new T.Mesh(geometry, mat));

  const thighPitch = standing ? -0.32 : -1.22, shinPitch = standing ? 0.32 : 0.94;
  const hips = pivot(root, "hips", 0, ANKLE_H - THIGH_DY + L_THIGH * Math.cos(thighPitch) + L_SHIN * Math.cos(shinPitch), standing ? 0 : -0.08);
  const chest = pivot(hips, "chest", 0, CHEST_DY);
  chest.rotation.order = "YXZ";
  chest.rotation.x = standing ? 0 : 0.10;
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
    shoulder.rotation.x = standing ? (side < 0 ? -0.48 : -0.06) : -0.35;
    part(shoulder, geo.upperArm, coat);
    const elbow = pivot(shoulder, "elbow", 0, -L_UPPER_ARM);
    elbow.rotation.x = standing ? (side < 0 ? -0.07 : -0.19) : -1.75;
    part(elbow, geo.foreArm, coat);
    const hand = pivot(elbow, "hand", 0, -L_FOREARM);
    part(hand, geo.hand, skin);
    return { hand, ankle };
  });
  const vertices = (geometry: THREE.BufferGeometry) => {
    const position = geometry.getAttribute("position");
    return Array.from({ length: position.count }, (_, i) => new T.Vector3().fromBufferAttribute(position, i));
  };
  const torsoVertices = vertices(geo.torso);
  const headVertices = [...vertices(geo.head), ...vertices(geo.hair0)];
  return {
    root, chest, head, limbs,
    visitUpperBody(visit: VisitUpperBody, instance: number) {
      if (!root.visible) return;
      visit(torsoVertices, chest.matrixWorld, instance);
      visit(headVertices, head.matrixWorld, instance);
    },
    dispose: () => [coat, legs, skin, hair, shoes].forEach(mat => mat.dispose()),
  };
}

export default function buildEpisode(T: typeof THREE, parts: CommuterParts, envMap: THREE.Texture, feet: THREE.Vector3, yaw: number, hallY: number) {
  const commuter = buildCommuter(T, parts, envMap, 0x66533d, 0x333d43);
  commuter.root.name = "episode-commuter";
  const seatGeometry = new RoundedBoxGeometry(0.54, 0.40, 0.40, 1, 0.024);
  const seatMaterial = new T.MeshStandardMaterial({ color: 0x686968, roughness: 0.85, envMap });
  const seat = new T.Mesh(seatGeometry, seatMaterial);
  seat.position.set(0, 0.20, -0.13);
  commuter.root.add(seat);
  const { hand: left } = commuter.limbs[0]!, { hand: right } = commuter.limbs[1]!;
  const mat = new T.Group();
  mat.name = "episode-navy-mat";
  const navy = new T.MeshStandardMaterial({ color: 0x283d74, roughness: 1, side: T.DoubleSide });
  const white = new T.MeshBasicMaterial({ color: 0xf7f5ed });
  const fold = [[0.07, -0.06], [0.015, -0.062], [-0.19, -0.044], [-0.215, -0.017],
    [-0.20, 0.02], [-0.10, 0.025], [0.02, 0.053], [0.047, 0.032]] as const;
  const layer = new T.PlaneGeometry(0.43, 1, 12, fold.length - 1);
  const cloth = layer.attributes.position!;
  for (let i = 0; i < cloth.count; i++) {
    const x = cloth.getX(i);
    const [y, z] = fold[Math.floor(i / 13)]!;
    cloth.setXYZ(i, x, y - 0.067 * (1 - (x / 0.215) ** 2) + 0.025 * x / 0.215,
      z + 0.015 * Math.cos(18 * x + y * 5));
  }
  layer.computeVertexNormals();
  const stitch = new RoundedBoxGeometry(0.025, 0.012, 0.009, 1, 0.004);
  mat.add(new T.Mesh(layer, navy));
  for (let i = 0; i < 3; i++) {
    const thread = new T.Mesh(stitch, white);
    thread.name = "mat-stitch";
    const x = 0.036 + i * 0.047;
    const y = -0.146;
    thread.position.set(x, y - 0.067 * (1 - (x / 0.215) ** 2) + 0.025 * x / 0.215,
      0.028 + 0.015 * Math.cos(18 * x + y * 5));
    thread.rotation.z = -Math.PI / 3;
    mat.add(thread);
  }
  mat.position.copy(left.getWorldPosition(new T.Vector3())).lerp(right.getWorldPosition(new T.Vector3()), 0.5);
  mat.position.z += 0.064;
  mat.rotation.x = -0.12;
  mat.scale.set(1.28, 1.04, 1);
  const matCorners = propCorners(T, mat);
  right.attach(mat);
  commuter.root.position.copy(feet);
  commuter.root.rotation.y = yaw;
  const fruit = buildFruitScene(T, parts, envMap, hallY);
  const root = new T.Group();
  root.add(commuter.root, fruit.root);

  return {
    root,
    forEachCommuterUpperBody(visit: VisitUpperBody) {
      commuter.visitUpperBody(visit, -2);
      visit(matCorners, mat.matrixWorld, -2);
      fruit.visitUpperBody(visit, -3);
    },
    swatTarget: fruit.swatTarget,
    startSwat: fruit.startSwat,
    update: fruit.update,
    dispose() {
      root.removeFromParent();
      fruit.dispose();
      commuter.dispose();
      seatGeometry.dispose();
      seatMaterial.dispose();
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
  // Along the shoulder of the eastbound hall, just past the B1 junction.
  owner.root.position.set(-40.82, floorY, -195.42);
  owner.root.rotation.y = -1.66;
  owner.chest.rotation.y = 0.26;
  owner.head.rotation.set(0.10, 0.68, 0, "YXZ");
  const { hand } = owner.limbs[0]!;
  const { ankle } = owner.limbs[1]!;
  const bag = new T.Group();
  bag.name = "episode-bag";
  const bagMat = new T.MeshStandardMaterial({ color: 0xc8a679, roughness: 1, envMap, envMapIntensity: 0.65 });
  const peel = new T.MeshStandardMaterial({ color: 0xff8418, roughness: 0.8, envMap, envMapIntensity: 0.65 });
  const leafMat = new T.MeshStandardMaterial({ color: 0x416724, roughness: 0.9 });
  const bagParts: THREE.BufferGeometry[] = [];
  const panel = (w: number, h: number, d: number, x: number, y: number, z: number) => {
    const geometry = new RoundedBoxGeometry(w, h, d, 1, 0.008);
    bagParts.push(geometry);
    const mesh = new T.Mesh(geometry, bagMat);
    mesh.position.set(x, y, z);
    bag.add(mesh);
  };
  panel(0.29, 0.023, 0.19, 0, -0.18, 0);
  panel(0.29, 0.25, 0.018, 0, -0.055, -0.095);
  panel(0.29, 0.14, 0.018, 0, -0.108, 0.095);
  for (const side of [-1, 1]) panel(0.02, 0.2, 0.19, side * 0.137, -0.083, 0);
  panel(0.255, 0.07, 0.158, 0, -0.069, 0);
  // Hang the basket under the grip, with its low rim facing the guide.
  const kneeY = owner.root.getObjectByName("knee")!.getWorldPosition(new T.Vector3()).y;
  owner.root.add(bag);
  const gripPosition = owner.root.worldToLocal(hand.getWorldPosition(new T.Vector3()));
  const drop = gripPosition.y - (kneeY - floorY - 0.008);
  bag.position.copy(gripPosition).y -= drop;
  bag.rotation.y = Math.PI - owner.root.rotation.y;
  const handlePath = new T.CurvePath<THREE.Vector3>();
  const leftShoulder = new T.Vector3(-0.132, drop - 0.09, 0);
  const rightShoulder = new T.Vector3(0.132, drop - 0.09, 0);
  handlePath.add(new T.LineCurve3(new T.Vector3(-0.132, -0.015, 0), leftShoulder));
  handlePath.add(new T.QuadraticBezierCurve3(leftShoulder, new T.Vector3(0, drop + 0.09, 0), rightShoulder));
  handlePath.add(new T.LineCurve3(rightShoulder, new T.Vector3(0.132, -0.015, 0)));
  const handle = new T.TubeGeometry(handlePath, 24, 0.010, 5);
  bagParts.push(handle);
  bag.add(new T.Mesh(handle, bagMat));
  const bagCorners = propCorners(T, bag);

  const radius = 0.047;
  const orangeGeometry = new T.SphereGeometry(radius, 18, 12);
  const leafGeometry = new T.SphereGeometry(1, 8, 5);
  const oranges = ([[-0.064, 0.012, 0.049], [0.045, 0.004, 0.046], [-0.026, 0.003, -0.044]] as const).map(([x, y, z], i) => {
    const fruit = new T.Mesh(orangeGeometry, peel);
    fruit.position.set(x, y, z);
    fruit.scale.y = 0.84;
    const leaf = new T.Mesh(leafGeometry, leafMat);
    leaf.position.set(0.013, radius * 0.94, 0);
    leaf.scale.set(0.028, 0.006, 0.011);
    leaf.rotation.z = i === 1 ? 0.35 : -0.48;
    fruit.add(leaf);
    bag.add(fruit);
    return fruit;
  });
  const orange = oranges[0]!;
  orange.name = "episode-tangerine";

  const lip = bag.localToWorld(new T.Vector3(0.107, -0.047, 0.118));
  const start = orange.getWorldPosition(new T.Vector3());
  const spill = bag.localToWorld(new T.Vector3(-0.20, 0.085, -0.015));
  const impact = bag.localToWorld(new T.Vector3(-0.29, 0, -0.14)).setY(floorY + radius);
  const shoe = ankle.localToWorld(new T.Vector3(0, 0, 0.18));
  const end = shoe.clone().setY(floorY + radius);
  end.addScaledVector(impact.clone().sub(end).normalize(), radius + 0.015);
  const rollAxis = new T.Vector3().crossVectors(new T.Vector3(0, 1, 0), end.clone().sub(impact)).normalize()
    .applyAxisAngle(new T.Vector3(0, 1, 0), -owner.root.rotation.y);
  const smooth = T.MathUtils.smoothstep;
  let elapsed: number | undefined;
  let turn = 0;
  let audio: SceneContext["audio"];
  return {
    root: owner.root,
    visitUpperBody(visit: VisitUpperBody, instance: number) {
      owner.visitUpperBody(visit, instance);
      visit(bagCorners, bag.matrixWorld, instance);
    },
    swatTarget(position: THREE.Vector3) {
      const ahead = lip.x - position.x;
      if (elapsed !== undefined || Math.abs(position.y - floorY) > 0.3 || ahead < -0.025 || ahead > 0.09 || Math.abs(position.z - lip.z) > 0.14) return null;
      return lip.clone();
    },
    startSwat(position: THREE.Vector3, output?: SceneContext["audio"]) {
      elapsed = 0;
      const local = owner.root.worldToLocal(position.clone());
      turn = Math.atan2(local.x, local.z);
      audio = output;
      const strikeYaw = Math.atan2(position.x - lip.x, position.z - lip.z);
      return (avatar: THREE.Object3D, _position: THREE.Vector3, seconds: number) => {
        const turnWeight = smooth(seconds, 0, 0.18) * (1 - smooth(seconds, 0.75, 0.94));
        const heading = strikeYaw - avatar.rotation.y;
        avatar.rotation.y += Math.atan2(Math.sin(heading), Math.cos(heading)) * turnWeight;
        return smooth(seconds, 0.14, 0.40) * (1 - smooth(seconds, 0.70, 0.94));
      };
    },
    update(dt: number) {
      if (elapsed === undefined || elapsed >= 3.5) return;
      const previous = elapsed;
      elapsed = Math.min(3.5, elapsed + dt);
      if (elapsed >= 0.52) {
        if (orange.parent === bag) owner.root.attach(orange);
        const fall = T.MathUtils.clamp((elapsed - 0.52) / 0.36, 0, 1);
        const travel = 1 - (1 - T.MathUtils.clamp((elapsed - 0.88) / 0.88, 0, 1)) ** 2;
        const p = fall < 0.42
          ? start.clone().lerp(spill, 1 - (1 - fall / 0.42) ** 2)
          : spill.clone().lerp(impact, (fall - 0.42) / 0.58);
        p.y = fall < 0.42 ? p.y : T.MathUtils.lerp(spill.y, impact.y, ((fall - 0.42) / 0.58) ** 2);
        p.lerp(end, travel);
        orange.position.copy(owner.root.worldToLocal(p));
        orange.quaternion.setFromAxisAngle(rollAxis, travel * impact.distanceTo(end) / radius);
      }
      if (previous < 0.88 && elapsed >= 0.88 && audio) playTileThump(audio);
      const foot = smooth(elapsed, 1.43, 1.67) * (1 - smooth(elapsed, 1.74, 1.86));
      ankle.rotation.x = -0.10 * foot;
      const look = smooth(elapsed, 1.76, 2.90);
      owner.chest.rotation.y = T.MathUtils.lerp(0.26, turn * 0.33, look);
      owner.chest.rotation.x = 0.24 * look;
      owner.head.rotation.y = T.MathUtils.lerp(0.68, turn * 0.67, look);
      owner.head.rotation.x = T.MathUtils.lerp(0.10, 0.55, look);
      bag.position.copy(owner.root.worldToLocal(hand.getWorldPosition(gripPosition))).y -= drop;
    },
    dispose() {
      owner.dispose();
      for (const geometry of bagParts) geometry.dispose();
      orangeGeometry.dispose();
      leafGeometry.dispose();
      bagMat.dispose();
      peel.dispose();
      leafMat.dispose();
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
