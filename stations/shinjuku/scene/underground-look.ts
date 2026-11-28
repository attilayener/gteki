import * as THREE from "three";
import type { Layout, XYZ } from "./layout.ts";
import { stableHypot } from "./stable-hypot.ts";

export interface UndergroundEmitter {
  a: XYZ;
  b: XYZ;
  ground: XYZ;
  strength: number;
}

type Surface = "floor" | "wall" | "ceiling" | "fitting" | "tread" | "pedestrian";

/**
 * Rasterize the mounted luminaires and the actual cladding planes in station metres.
 * Keep fixture fill and wall contacts at the height of each stair and pitched roof.
 * Contact cells store the closest wall and its direction so the shader can recover
 * the crease in metres, even though the field itself uses a coarser grid.
 */
export function undergroundLook(layout: Layout, emitters: UndergroundEmitter[]) {
  const spacing = .85, heightStep = .8, reach = 4.8;
  const x0 = layout.bounds.min.x - 5, y0 = layout.bounds.min.y - 5;
  const z0 = layout.levels.at(-1)!.z - 2;
  const width = Math.ceil((layout.bounds.max.x + 5 - x0) / spacing);
  const depth = Math.ceil((layout.bounds.max.y + 5 - y0) / spacing);
  const height = Math.ceil((2 - z0) / heightStep);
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

  // Actual partitions and column returns, including pitched cladding.
  const walls = [...layout.levels.flatMap((level) => level.walls), ...layout.cornerFills, ...layout.runWalls];
  const edgeReach = 1.05;
  for (const w of walls) {
    if (w.kind === "trackside" || w.zMin >= -.5) continue;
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
        const distance = stableHypot(nearX, nearY);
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
  const fill: Record<Surface, number> = { floor: .92, wall: .94, ceiling: 1.03, fitting: .74, tread: .84, pedestrian: .81 };
  function shade(material: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial, surface: Surface, landingTrim?: "guard" | "shell") {
    const patch = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => `shinjuku-interior-${surface}-${landingTrim ?? ""}-${key}`;
    material.onBeforeCompile = (s, renderer) => {
      patch.call(material, s, renderer);
      s.uniforms.trofferField = { value: lamps };
      s.uniforms.jointField = { value: joints };
      s.uniforms.fieldBase = { value: base };
      s.uniforms.fieldScale = { value: scale };
      s.vertexShader = `varying vec3 vInteriorPoint;
        varying vec2 vInteriorJoint;
        ${s.vertexShader}`.replace("#include <worldpos_vertex>", `#include <worldpos_vertex>
        vec4 innerPoint = vec4(transformed, 1.);
        #ifdef USE_INSTANCING
          innerPoint = instanceMatrix * innerPoint;
        #endif
        vInteriorPoint = (modelMatrix * innerPoint).xyz;
        vInteriorJoint = uv;
      `);
      s.fragmentShader = `precision highp sampler3D;
        uniform sampler3D trofferField, jointField;
        uniform vec3 fieldBase, fieldScale;
        varying vec3 vInteriorPoint;
        varying vec2 vInteriorJoint;
        float jointLine(float p, float width) {
          float aa = fwidth(p);
          return (1. - smoothstep(width, width + max(aa, .001), abs(fract(p + .5) - .5))) *
            (1. - smoothstep(.08, .42, aa));
        }
        float wallCrease(vec3 uvw) {
          ivec3 size = textureSize(jointField, 0);
          vec3 at = uvw * vec3(size);
          ivec3 cell = clamp(ivec3(floor(at)), ivec3(0), size - 1);
          vec4 wall = texelFetch(jointField, cell, 0);
          vec2 delta = (fract(at.xy) - .5) * ${spacing} - (wall.rg * 2. - 1.) * ${edgeReach};
          float angle = (wall.b - .5) * 6.2831853;
          float distance = wall.a > .75 ? abs(dot(delta, vec2(-sin(angle), cos(angle)))) : length(delta);
          return step(.25, wall.a) * (1. - smoothstep(.035, .19, distance));
        }
        ${s.fragmentShader}`.replace("#include <opaque_fragment>", `
        if (vInteriorPoint.y < -.9) {
          vec3 uvw = (vec3(vInteriorPoint.x, -vInteriorPoint.z, vInteriorPoint.y) - fieldBase) * fieldScale;
          vec3 N = inverseTransformDirection(normal, viewMatrix);
          vec3 V = normalize(cameraPosition - vInteriorPoint);
          ${landingTrim ? `
            // The legacy trim at the foot of the B3–B7 bank shares the guards'
            // shoes. Crop only those two side strips, above the landing floor.
            vec2 foot = vInteriorPoint.xz - vec2(-22.07,-117.78);
            float along = dot(foot,vec2(-.277,-.961));
            float side = abs(dot(foot,vec2(.961,-.277)));
            if (along > -.72 && along < 1.95 && side > .43 && side < 1.045 &&
                vInteriorPoint.y > -42.79 && vInteriorPoint.y < -41.40
                ${landingTrim === "shell" ? "&& abs(N.y) < .58" : ""}) discard;
          ` : ""}
          float pool = texture(trofferField, uvw).r;
          float platform = 1. - smoothstep(-40.7, -37.5, vInteriorPoint.y);
          vec3 ivory = mix(vec3(1.02, 1., .97), vec3(1., 1.02, 1.055), platform);
          vec3 base = diffuseColor.rgb;
          float seam = 0., reveal = 1., sheen = 0.;
          ${surface === "wall" ? `
            float h = vInteriorJoint.y * 3.2;
            float panel = jointLine(vInteriorJoint.x * 2., .003);
            seam = max(panel * .18, jointLine(h * .77 - .14, .002) * .12);
            float ff = max(.006, fwidth(h));
            float plinth = 1.-smoothstep(.14-ff,.14+ff,h);
            float lip = 1.-smoothstep(.009,.009+ff,abs(h-.14));
            base = mix(base, vec3(.24,.25,.25), plinth);
            base += lip * .028;
            reveal = mix(.88, 1., smoothstep(.015, .17, h));
          ` : ""}
          ${surface === "floor" || surface === "ceiling" ? `
            vec2 tile = vInteriorJoint * 4.;
            seam = max(jointLine(tile.x, .0025), jointLine(tile.y, .0025)) * .13;
            reveal = 1. - .13 * wallCrease(uvw);
          ` : ""}
          ${surface === "floor" ? `
            float tileGrain = fract(dot(mod(floor(tile), vec2(17.,19.)), vec2(.237,.381)));
            float grazing = pow(1. - max(dot(V, N), 0.), 2.);
            sheen = pool * (.012 + .017 * grazing);
            base *= .98 + tileGrain * .04;
          ` : ""}
          vec3 scatter = base * ivory * (${fill[surface].toFixed(2)} + .065 * pool) + sheen * ivory;
          ${surface === "pedestrian" ? `
            scatter += vec3(1.,.94,.84) * pow(1.-max(dot(N,V),0.),2.5) * .025;
          ` : ""}
          outgoingLight = scatter * reveal * (1.-seam) + min(outgoingLight, vec3(1.)) * .045 + totalEmissiveRadiance * .55;
        }
        #include <opaque_fragment>`);
    };
  }
  return { shade, dispose() { lamps.dispose(); joints.dispose(); } };
}
