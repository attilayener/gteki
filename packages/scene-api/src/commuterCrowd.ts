// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import type * as Three from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

interface CrowdLane {
  points: readonly { center: Three.Vector3; left: number; right: number }[];
  count: Record<"high" | "low", number>;
  waiting?: boolean;
  starts?: readonly number[];
}

interface CrowdView {
  eye: Three.Vector3;
  cat: Three.Vector3 | null;
  sign: Three.Vector3 | null;
  visible: (point: Three.Vector3) => boolean;
}

const spacing = .65;
const catClearance = .76;
const stance = .60;
const repeatCoats = [0x365f57, 0xa56f38, 0x5c467e, 0x858f9a];
const joints = ["body", "head", "upper_arm_l", "forearm_l", "thigh_l", "shin_l", "foot_l",
  "upper_arm_r", "forearm_r", "thigh_r", "shin_r", "foot_r"];
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
const smooth = (t: number) => t * t * (3 - 2 * t);

function clearance(point: Three.Vector3, a: Three.Vector3, b: Three.Vector3, radius: number) {
  const x = b.x - a.x, z = b.z - a.z;
  const dx = point.x - a.x, dz = point.z - a.z;
  const lengthSq = x * x + z * z;
  const t = lengthSq ? clamp((dx * x + dz * z) / lengthSq, 0, 1) : 0;
  const height = a.y + (b.y - a.y) * t - point.y;
  return height < -.45 || height > 2.1 ? Infinity : Math.hypot(dx - x * t, dz - z * t) - radius;
}

function buildCommuterCrowd(
  THREE: typeof Three, lanes: readonly CrowdLane[], variants: readonly Three.Object3D[],
  tier: "high" | "low", envMap: Three.Texture, shadow: Three.Mesh<Three.PlaneGeometry, Three.MeshBasicMaterial>,
) {
  const group = new THREE.Group();
  group.name = "commuter-crowd";
  const parts: Three.BufferGeometry[] = [];
  const pose = new THREE.Matrix4();
  const rotation = new THREE.Quaternion();
  const unit = new THREE.Vector3(1, 1, 1);
  const pivots = variants.map(model => joints.map(name => model.getObjectByName(`VIS_${name}`)!.position));
  const bounds = new THREE.Box3();
  const points = lanes.map(({ points }) => {
    for (const { center } of points) bounds.expandByPoint(center);
    return points.map((p, i) => {
      const a = points[Math.max(0, i - 1)]!.center, b = points[Math.min(points.length - 1, i + 1)]!.center;
      const side = new THREE.Vector3(a.z - b.z, 0, b.x - a.x).normalize();
      return { ...p, side, s: i === 0 ? 0 : p.center.distanceTo(points[i - 1]!.center) };
    });
  });
  for (const lane of points) for (let i = 1; i < lane.length; i++) lane[i]!.s += lane[i - 1]!.s;

  const side = new THREE.Vector3();
  function sample(lane: typeof points[number], s: number, off: number, out: Three.Vector3) {
    let lo = 0, hi = lane.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (lane[mid]!.s < s) lo = mid;
      else hi = mid;
    }
    const a = lane[lo]!, b = lane[hi]!;
    const t = clamp((s - a.s) / (b.s - a.s), 0, 1);
    const left = a.left + (b.left - a.left) * t, right = a.right + (b.right - a.right) * t;
    const offset = clamp(off, -left, right);
    out.lerpVectors(a.center, b.center, t).addScaledVector(side.lerpVectors(a.side, b.side, t).normalize(), offset);
    return offset;
  }

  const makeFoot = () => ({ point: new THREE.Vector3(), start: new THREE.Vector3(), planted: true, yaw: 0 });
  const people = lanes.flatMap((lane, laneIndex) => Array.from({ length: lane.count[tier] }, (_, i) => {
    const path = points[laneIndex]!, end = path.at(-1)!.s;
    const starts = lane.starts ?? [];
    const dispersed = lane.count[tier] - starts.length;
    const s = lane.waiting ? end : path[starts[i] ?? -1]?.s ?? end * (lane.count[tier] - i - .56) / dispersed;
    const flow = i % 2 === 0 ? -1 : 1;
    const position = new THREE.Vector3();
    const preferred = lane.waiting ? 0 : flow * .24;
    const off = sample(path, s, preferred, position);
    const ahead = new THREE.Vector3();
    sample(path, s + (lane.waiting ? -.3 : flow * .3), off, ahead);
    return { path, end, s, off, preferred, position, flow, yieldOffset: null as number | null,
      yaw: Math.atan2(position.x - ahead.x, position.z - ahead.z),
      stride: 1.08 + .20 * ((i * 7) % 13) / 12, pace: .94 + .26 * ((i * 5) % 11) / 10,
      waiting: !!lane.waiting, retreating: false, stalled: 0, phase: (i * .381966) % 1,
      feet: [makeFoot(), makeFoot()], gait: 0, initialized: false };
  })).map((person, i) => ({
    ...person,
    // Each model supplies a different haircut. Give every repeat a distinct coat
    // so moving pedestrians keep a unique pairing even when their routes meet.
    variant: i % variants.length,
    coat: i < variants.length ? null : repeatCoats[Math.floor(i / variants.length) - 1]!,
  }));

  const data = new Float32Array(people.length * joints.length * 16);
  const palette = new THREE.DataTexture(data, 4, people.length * joints.length, THREE.RGBAFormat, THREE.FloatType);
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, envMap, envMapIntensity: .7, roughness: .88 });
  const animate: Three.Material["onBeforeCompile"] = shader => {
    shader.uniforms.commuterPoses = { value: palette };
    shader.vertexShader = `uniform sampler2D commuterPoses;
      attribute float commuterJoint;
      ${shader.vertexShader}`.replace("#include <beginnormal_vertex>", `
        int row = int(commuterJoint);
        mat4 joint = mat4(texelFetch(commuterPoses, ivec2(0, row), 0), texelFetch(commuterPoses, ivec2(1, row), 0),
          texelFetch(commuterPoses, ivec2(2, row), 0), texelFetch(commuterPoses, ivec2(3, row), 0));
        #include <beginnormal_vertex>
        objectNormal = mat3(joint) * objectNormal;
      `).replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed = (joint * vec4(transformed, 1.0)).xyz;");
  };

  material.onBeforeCompile = animate;

  // Static, indexed meshes share one material and pose texture. No per-limb draws on either tier.
  people.forEach(({ variant, coat }, i) => {
    const model = variants[variant]!;
    joints.forEach((name, joint) => model.getObjectByName(`VIS_${name}`)!.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const geometry = new THREE.BufferGeometry();
      const position = object.geometry.getAttribute("position");
      geometry.setAttribute("position", position);
      geometry.setAttribute("normal", object.geometry.getAttribute("normal"));
      geometry.setIndex(object.geometry.index);
      const color = (object.material as Three.MeshStandardMaterial).color.clone();
      if (coat !== null && (object.material as Three.Material).name === "gteki_commuter_outer") color.setHex(coat);
      const rgb = new Float32Array(position.count * 3);
      for (let vertex = 0; vertex < position.count; vertex++) color.toArray(rgb, vertex * 3);
      geometry.setAttribute("color", new THREE.BufferAttribute(rgb, 3));
      geometry.setAttribute("commuterJoint", new THREE.BufferAttribute(new Float32Array(position.count).fill(i * joints.length + joint), 1));
      parts.push(geometry);
    }));
  });
  const geometry = mergeGeometries(parts)!;
  geometry.boundingSphere = bounds.expandByScalar(2).getBoundingSphere(new THREE.Sphere());
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData.gteki_role = "ambient_crowd";
  const normals = tier === "high" ? new THREE.MeshNormalMaterial() : null;
  if (normals) {
    normals.blending = THREE.NoBlending;
    normals.allowOverride = false;
    normals.onBeforeCompile = animate;
    mesh.userData.gteki_gtao_twin = normals;
  }
  const shadows = new THREE.InstancedMesh(shadow.geometry, shadow.material, people.length);
  shadows.boundingSphere = geometry.boundingSphere;
  shadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shadows.renderOrder = shadow.renderOrder;
  shadows.name = "commuter-contact-shadows";
  group.add(mesh, shadows);
  const next = new THREE.Vector3(), probe = new THREE.Vector3(), origin = new THREE.Vector3();
  const forward = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const localFoot = new THREE.Vector3();
  const xAxis = new THREE.Vector3(1, 0, 0);
  const heading = new THREE.Quaternion(), inverseHeading = new THREE.Quaternion();
  const direction = new THREE.Vector3(), perpendicular = new THREE.Vector3();
  const hip = new THREE.Vector3(), knee = new THREE.Vector3(), ankle = new THREE.Vector3(), rest = new THREE.Vector3();
  const angle = new THREE.Quaternion();
  const transform = new THREE.Vector3();
  const shadowScale = new THREE.Vector3(1, 1, .75);
  let initialized = false;
  const previousEye = new THREE.Vector3(), motion = new THREE.Vector3();
  const futureEye = new THREE.Vector3(), futureCat = new THREE.Vector3(), previousCat = new THREE.Vector3();
  const aim = new THREE.Vector3();
  let hadCat = false;

  function update(dt: number, elapsed: number, view: CrowdView) {
    const cat = view.cat;
    if (cat) {
      motion.subVectors(cat, previousCat);
      if (!hadCat || motion.lengthSq() > .35 ** 2 || dt <= 0) motion.set(0, 0, 0);
      else motion.multiplyScalar(.85 / dt).clampLength(0, 1.15);
      futureCat.copy(cat).add(motion);
      previousCat.copy(cat);
    }
    hadCat = cat !== null;
    const catMargin = (p: Three.Vector3) => cat ? clearance(p, cat, cat, catClearance) : Infinity;
    const catPathMargin = (p: Three.Vector3) => cat ? clearance(p, cat, futureCat, catClearance) : Infinity;
    const cameraMargin = (p: Three.Vector3) => Math.min(
      clearance(p, view.eye, cat ?? view.eye, .76),
      view.sign ? clearance(p, view.eye, view.sign, .52) : Infinity);
    motion.subVectors(view.eye, previousEye);
    if (!initialized || motion.lengthSq() > .3 ** 2 || dt <= 0) motion.set(0, 0, 0);
    else motion.multiplyScalar(.36 / dt).clampLength(0, .8);
    previousEye.copy(view.eye);
    futureEye.copy(view.eye).add(motion);
    const nextCameraMargin = (p: Three.Vector3) => clearance(p, futureEye, cat ?? futureEye, .76);
    const neighbourMargin = (p: Three.Vector3, i: number) => {
      let nearest = Infinity;
      for (let j = 0; j < people.length; j++) if (j !== i) {
        const other = people[j]!.position;
        if (Math.abs(other.y - p.y) < .7) nearest = Math.min(nearest, Math.hypot(other.x - p.x, other.z - p.z) - spacing);
      }
      return nearest;
    };
    if (!initialized) {
      people.forEach((a, i) => {
        // Give the initial camera the same clear corridor that live steering reserves.
        while (Math.min(cameraMargin(a.position), neighbourMargin(a.position, i)) < 0 && a.s > 0) {
          a.s = Math.max(0, a.s - .3);
          a.off = sample(a.path, a.s, a.preferred, a.position);
        }
      });
      initialized = true;
    }
    people.forEach((a, i) => {
      const { path, position } = a;
      const before = cameraMargin(position);
      const walk = a.waiting && before > .65 && catMargin(position) > 1.4 ? 0 : dt * a.pace;
      let distance = 0;
      const exit = a.flow > 0 ? a.end : 0, entrance = a.end - exit;
      if (!a.waiting && a.s === exit && !view.visible(position)) {
        sample(path, entrance, a.preferred, next);
        if (!view.visible(next) && cameraMargin(next) >= 0 && neighbourMargin(next, i) >= 0) {
          a.s = entrance;
          a.off = sample(path, a.s, a.preferred, position);
          a.initialized = false;
          a.yieldOffset = null;
        }
      }
      if (a.retreating && before > .85) a.retreating = false;
      if (walk > 0) {
        const sign = a.waiting ? -1 : a.retreating ? -a.flow : a.flow;
        const ahead = a.s + sign * 1.15;
        const catBefore = catMargin(position);
        const catAhead = catPathMargin(position);
        const startS = a.s;
        sample(path, ahead, a.preferred, probe);
        if (catBefore > 1.5) a.yieldOffset = null;
        if (a.yieldOffset === null && catBefore < 1.45 && Math.min(catPathMargin(probe), catAhead) < .48) {
          // Commit to the available side until the cat has passed.
          let best = -Infinity;
          for (const offset of [sign * .84, -sign * .84]) {
            sample(path, ahead, offset, probe);
            sample(path, a.s, offset, aim);
            // Use the same corridors as the step checks. A side open around the
            // cat can still run into the reserved camera-to-sign sightline.
            const score = Math.min(catPathMargin(probe), catPathMargin(aim),
              cameraMargin(probe), cameraMargin(aim), nextCameraMargin(probe), neighbourMargin(probe, i) + .4);
            if (score > best) { best = score; a.yieldOffset = offset; }
          }
        }
        let preferred = a.preferred, score = -Infinity;
        if (a.yieldOffset !== null) preferred = a.yieldOffset;
        else for (const target of [a.preferred, sign * .84, -sign * .84]) {
          const offset = sample(path, ahead, target, probe);
          const value = Math.min(.8, cameraMargin(probe), nextCameraMargin(probe), neighbourMargin(probe, i))
            - .27 * Math.abs(offset - a.off) - .15 * Math.abs(target - a.preferred);
          if (value > score) { preferred = target; score = value; }
        }
        const retreat = !a.waiting && !a.retreating && before < .55 && nextCameraMargin(position) < before - .1;
        const yielding = a.yieldOffset !== null;
        const steps = yielding ? [sign * walk, sign * walk * .45, 0, -sign * walk]
          : retreat ? [-sign * walk, sign * walk, sign * walk * .45, 0] : [sign * walk, sign * walk * .45, 0];
        for (const step of steps) {
          const s = clamp(a.s + step, 0, a.end);
          const lateral = (yielding ? 1.20 : .68) * dt;
          const off = sample(path, s, clamp(preferred, a.off - lateral, a.off + lateral), next);
          if (s === a.s && off === a.off) continue;
          const after = cameraMargin(next);
          const catAfter = catMargin(next);
          if ((catAfter < 0 && catAfter <= catBefore) || neighbourMargin(next, i) < 0) continue;
          const projected = catPathMargin(next);
          if (yielding && projected < 0 && projected <= catAhead) continue;
          if (after < 0 && after <= before && !(yielding && catAfter > catBefore && catBefore < .5)) continue;
          if ((retreat || yielding) && step * sign < 0 && !a.waiting) a.retreating = !a.retreating;
          distance = position.distanceTo(next);
          // Keep facing along the route during the side step.
          sample(path, s - sign * .2, off, probe);
          sample(path, s + sign * .2, off, aim);
          const yaw = Math.atan2(probe.x - aim.x, probe.z - aim.z);
          a.yaw += clamp(Math.atan2(Math.sin(yaw - a.yaw), Math.cos(yaw - a.yaw)), -5 * dt, 5 * dt);
          a.off = off;
          a.s = s;
          position.copy(next);
          break;
        }
        a.stalled = Math.abs(a.s - startS) < dt * .15 ? a.stalled + dt : 0;
        if (!a.waiting && a.stalled > .35 && people.some((other, j) => j < i && !other.waiting &&
          other.path === path && other.flow === -a.flow && (other.s - a.s) * sign > 0 &&
          position.distanceToSquared(other.position) < 1.35 ** 2)) {
          // At a single-file pinch, one stream turns back so the other can clear it.
          a.flow = -a.flow;
          a.preferred = -a.preferred;
          a.retreating = false;
          a.stalled = 0;
        }
      }
      const stride = a.stride, idle = Math.sin(elapsed * 2 + i * 2.39);
      const walking = dt > 0 && distance > .06 * dt;
      if (walking) a.phase += distance / stride;
      a.gait = clamp(a.gait + dt * (walking ? 6 : -5), 0, 1);
      heading.setFromAxisAngle(up, a.yaw);
      inverseHeading.copy(heading).invert();
      forward.set(0, 0, -1).applyQuaternion(heading);
      right.set(1, 0, 0).applyQuaternion(heading);
      const restJoints = pivots[a.variant]!;
      const idleBob = -.014 + .003 * idle;
      let bob = idleBob + a.gait * (-.044 + .017 * Math.cos(a.phase * 4 * Math.PI) - idleBob);
      a.feet.forEach((foot, leg) => {
        const j = 2 + leg * 5;
        const hipRest = restJoints[j + 2]!, kneeRest = restJoints[j + 3]!, footRest = restJoints[j + 4]!;
        const cycle = (a.phase + leg * .5) % 1;
        const swing = walking && cycle >= stance;
        if (!a.initialized) {
          foot.point.copy(position).addScaledVector(right, footRest.x)
            .addScaledVector(forward, (Math.min(cycle, stance) - .3) * -stride - footRest.z);
          foot.planted = true;
          foot.yaw = a.yaw;
        }
        if (!walking) {
          probe.copy(position).addScaledVector(right, footRest.x).addScaledVector(forward, -footRest.z);
          foot.point.lerp(probe, a.gait === 0 ? 1 : Math.min(1, dt * 14));
          foot.yaw = a.yaw;
        } else if (swing || !foot.planted) {
          if (swing && foot.planted) foot.start.copy(foot.point);
          const travel = stride * (.3 + (swing ? 1 - cycle : 0));
          sample(path, a.s + (a.retreating ? -a.flow : a.flow) * travel, a.off, probe);
          const floorY = probe.y;
          probe.copy(position).addScaledVector(right, footRest.x).addScaledVector(forward, travel - footRest.z).setY(floorY);
          const t = swing ? (cycle - stance) / (1 - stance) : 1;
          foot.point.lerpVectors(foot.start, probe, smooth(t));
          foot.point.y += .20 * Math.sin(Math.PI * t) * a.gait;
          foot.yaw = a.yaw;
        }
        // While settling, update the swing origin so resuming cannot reuse a stale step.
        if (!walking) foot.start.copy(foot.point);
        foot.planted = !swing && (walking || a.gait === 0);
        // Lower the pelvis enough to reach the planted sole without stretching the shin.
        localFoot.copy(foot.point).sub(position).applyQuaternion(inverseHeading);
        const length = hipRest.distanceTo(kneeRest) + kneeRest.distanceTo(footRest) - .002;
        const span = (localFoot.x - hipRest.x) ** 2 + (localFoot.z - hipRest.z) ** 2;
        bob = Math.min(bob, localFoot.y + footRest.y - hipRest.y + Math.sqrt(Math.max(0, length * length - span)));
      });
      origin.copy(position).addScaledVector(up, bob);
      const write = (joint: number, pivot: Three.Vector3, q: Three.Quaternion) => {
        pose.compose(transform.copy(pivot).applyQuaternion(heading).add(origin), rotation.multiplyQuaternions(heading, q), unit);
        pose.toArray(data, (i * joints.length + joint) * 16);
      };
      write(0, restJoints[0]!, angle.identity());
      write(1, restJoints[1]!, angle.setFromAxisAngle(up, .11 * idle));
      a.feet.forEach((foot, leg) => {
        const j = 2 + leg * 5;
        const shoulder = restJoints[j]!, elbow = restJoints[j + 1]!;
        const hipRest = restJoints[j + 2]!, kneeRest = restJoints[j + 3]!, footRest = restJoints[j + 4]!;
        const cycle = (a.phase + leg * .5) % 1;
        ankle.copy(foot.point).addScaledVector(up, footRest.y).sub(origin).applyQuaternion(inverseHeading);
        hip.copy(hipRest);
        const upper = hipRest.distanceTo(kneeRest), lower = kneeRest.distanceTo(footRest);
        const reach = clamp(direction.subVectors(ankle, hip).length(), .05, upper + lower - .001);
        direction.normalize();
        perpendicular.set(0, 0, -1).addScaledVector(direction, direction.z).normalize();
        const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
        knee.copy(hip).addScaledVector(direction, along).addScaledVector(perpendicular, Math.sqrt(Math.max(0, upper * upper - along * along)));
        write(j + 2, hip, angle.setFromUnitVectors(rest.subVectors(kneeRest, hipRest).normalize(), direction.subVectors(knee, hip).normalize()));
        write(j + 3, knee, angle.setFromUnitVectors(rest.subVectors(footRest, kneeRest).normalize(), direction.subVectors(ankle, knee).normalize()));
        write(j + 4, ankle, angle.setFromAxisAngle(up, foot.yaw - a.yaw));
        const arm = -.46 * a.gait * Math.cos(cycle * 2 * Math.PI) + .025 * (1 - a.gait) * idle;
        write(j, shoulder, angle.setFromAxisAngle(xAxis, arm));
        rest.subVectors(elbow, shoulder).applyQuaternion(angle).add(shoulder);
        const flex = .08 + a.gait * (.22 + .36 * Math.max(0, arm / .46));
        write(j + 1, rest, angle.setFromAxisAngle(xAxis, arm + flex));
      });
      a.initialized = true;
      pose.compose(transform.copy(position).add(shadow.position), heading, shadowScale);
      shadows.setMatrixAt(i, pose);
    });
    palette.needsUpdate = shadows.instanceMatrix.needsUpdate = true;
  }

  return { group, people, update,
    blocksCatMove(from: Three.Vector3, to: { x: number; y: number; z: number }) {
      return people.some(({ position: p }) => {
        if (Math.abs(p.y - to.y) > .55) return false;
        const next = (p.x - to.x) ** 2 + (p.z - to.z) ** 2;
        return next < catClearance ** 2 && next < (p.x - from.x) ** 2 + (p.z - from.z) ** 2;
      });
    },
    dispose() {
    geometry.dispose();
    palette.dispose();
    material.dispose();
    normals?.dispose();
    shadows.dispose();
    shadow.geometry.dispose();
    shadow.material.map?.dispose();
    shadow.material.dispose();
  } };
}

export { buildCommuterCrowd };
