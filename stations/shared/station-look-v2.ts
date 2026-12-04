import * as THREE from "three";

type XY = { x: number; y: number };
type XYZ = XY & { z: number };

export interface StationLookEmitter {
  a: XYZ;
  b: XYZ;
  ground: XYZ;
  strength: number;
}

export interface StationLookSegment {
  a: XY;
  b: XY;
  zMin: number;
  zMax: number;
  profile?: { bottomA: number; bottomB: number; topA: number; topB: number };
}

/**
 * Rasterize the mounted luminaires and the actual cladding planes in station metres.
 * Keep fixture fill and wall contacts at the height of each stair and pitched roof.
 * Contact cells store the closest wall and its direction so the shader can recover
 * the crease in metres, even though the field itself uses a coarser grid.
 */
export function buildStationLookFields(
  emitters: readonly StationLookEmitter[],
  walls: readonly StationLookSegment[],
  { min, max, spacing, heightStep, reach, edgeReach }: {
    min: XYZ; max: XYZ; spacing: number; heightStep: number; reach: number; edgeReach: number;
  },
  hypot: (x: number, y: number) => number,
) {
  const { x: x0, y: y0, z: z0 } = min;
  const width = Math.ceil((max.x - x0) / spacing);
  const depth = Math.ceil((max.y - y0) / spacing);
  const height = Math.ceil((max.z - z0) / heightStep);
  const size = width * depth * height;
  const pools = new Uint8Array(size);
  const contact = new Uint8Array(size * 4), nearest = new Uint8Array(size).fill(255);
  const base = new THREE.Vector3(x0, y0, z0);
  const scale = new THREE.Vector3(1 / (width * spacing), 1 / (depth * spacing), 1 / (height * heightStep));

  for (const { a, b, ground, strength } of emitters) {
    const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
    const zMin = Math.max(0, Math.floor((ground.z - .66 - z0) / heightStep));
    const zMax = Math.min(height, Math.ceil((Math.max(a.z, b.z) + .48 - z0) / heightStep));
    for (let j = Math.max(0, Math.floor((Math.min(a.y, b.y) - reach - y0) / spacing)); j < Math.min(depth, Math.ceil((Math.max(a.y, b.y) + reach - y0) / spacing)); j++) {
      const y = y0 + (j + .5) * spacing;
      for (let i = Math.max(0, Math.floor((Math.min(a.x, b.x) - reach - x0) / spacing)); i < Math.min(width, Math.ceil((Math.max(a.x, b.x) + reach - x0) / spacing)); i++) {
        const x = x0 + (i + .5) * spacing;
        const t = THREE.MathUtils.clamp(((x - a.x) * dx + (y - a.y) * dy) / length2, 0, 1);
        const ex = a.x + dx * t - x, ey = a.y + dy * t - y, ez = a.z + (b.z - a.z) * t;
        const d2 = ex * ex + ey * ey;
        if (d2 >= reach * reach) continue;
        const pool = strength * Math.exp(-d2 * .40) * (1 - d2 / (reach * reach));
        const floor = ground.z + ez - (a.z + b.z) / 2;
        for (let k = zMin; k < zMax; k++) {
          const z = z0 + (k + .5) * heightStep;
          const vertical = Math.min(1, Math.max(0, (z - floor + .85) / .82), Math.max(0, (ez - z + .65) / .65));
          const amount = Math.round(255 * Math.min(1, pool * vertical));
          if (!amount) continue;
          const index = (k * depth + j) * width + i;
          pools[index] = Math.min(255, pools[index]! + Math.round(amount * .83));
        }
      }
    }
  }

  for (const w of walls) {
    const { a, b, profile } = w;
    const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
    if (length2 === 0) continue;
    const angle = Math.round(255 * (Math.atan2(dy, dx) / (2 * Math.PI) + .5));
    for (let j = Math.max(0, Math.floor((Math.min(a.y, b.y) - edgeReach - y0) / spacing)); j < Math.min(depth, Math.ceil((Math.max(a.y, b.y) + edgeReach - y0) / spacing)); j++) {
      const y = y0 + (j + .5) * spacing;
      for (let i = Math.max(0, Math.floor((Math.min(a.x, b.x) - edgeReach - x0) / spacing)); i < Math.min(width, Math.ceil((Math.max(a.x, b.x) + edgeReach - x0) / spacing)); i++) {
        const x = x0 + (i + .5) * spacing;
        const t = THREE.MathUtils.clamp(((x - a.x) * dx + (y - a.y) * dy) / length2, 0, 1);
        const nearX = a.x + dx * t - x, nearY = a.y + dy * t - y;
        const distance = hypot(nearX, nearY);
        if (distance >= edgeReach) continue;
        const bottom = profile ? THREE.MathUtils.lerp(profile.bottomA, profile.bottomB, t) : w.zMin;
        const top = profile ? THREE.MathUtils.lerp(profile.topA, profile.topB, t) : w.zMax;
        const low = Math.max(0, Math.floor((bottom - .35 - z0) / heightStep));
        const high = Math.min(height, Math.ceil((top + .35 - z0) / heightStep));
        const value = Math.round(255 * distance / edgeReach);
        for (let k = low; k < high; k++) {
          const index = (k * depth + j) * width + i;
          if (value >= nearest[index]!) continue;
          nearest[index] = value;
          contact[index * 4] = Math.round(127.5 * (1 + nearX / edgeReach));
          contact[index * 4 + 1] = Math.round(127.5 * (1 + nearY / edgeReach));
          contact[index * 4 + 2] = angle;
          contact[index * 4 + 3] = t === 0 || t === 1 ? 128 : 255;
        }
      }
    }
  }

  const lamps = new THREE.Data3DTexture(pools, width, depth, height);
  const joints = new THREE.Data3DTexture(contact, width, depth, height);
  lamps.format = THREE.RedFormat;
  lamps.minFilter = lamps.magFilter = THREE.LinearFilter;
  lamps.needsUpdate = joints.needsUpdate = true;
  return { lamps, joints, base, scale };
}

export const floorGlossGLSL = `float floorGloss(vec3 view) {
            float fresnel = .04 + .96 * pow(1. - clamp(view.y, 0., 1.), 5.);
            return (.04 + .26 * fresnel) * smoothstep(.12, .36, view.y);
          }`;

export const wallCreaseGLSL = (spacing: number, edgeReach: number, width = .19) => `float wallCrease(vec3 uvw) {
          ivec3 size = textureSize(jointField, 0);
          vec3 at = uvw * vec3(size);
          ivec3 cell = clamp(ivec3(floor(at)), ivec3(0), size - 1);
          vec4 wall = texelFetch(jointField, cell, 0);
          vec2 delta = (fract(at.xy) - .5) * ${spacing} - (wall.rg * 2. - 1.) * ${edgeReach};
          float angle = (wall.b - .5) * 6.2831853;
          float distance = wall.a > .75 ? abs(dot(delta, vec2(-sin(angle), cos(angle)))) : length(delta);
          return step(.25, wall.a) * (1. - smoothstep(.035, ${width}, distance));
        }`;

export const satinSheenGLSL = `float grazing = pow(1. - max(dot(V, N), 0.), 2.);
            sheen = pool * (.012 + .017 * grazing);`;
