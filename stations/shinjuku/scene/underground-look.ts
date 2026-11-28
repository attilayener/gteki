import * as THREE from "three";
import type { StationLook } from "@gteki/scene-api";
import type { Layout, XYZ } from "./layout.ts";

export interface UndergroundEmitter {
  a: XYZ;
  b: XYZ;
  ground: XYZ;
  strength: number;
}

type Surface = "floor" | "wall" | "ceiling" | "fitting" | "tread" | "pedestrian";

/**
 * Rasterize the mounted luminaires and the actual cladding planes in station metres.
 * RGBA stores the vector to the strongest strip and the combined illuminance.
 * The single-channel companion stores distance to a wall at that height. Keeping
 * height in the field makes both passes follow the pitched stair and escalator roofs.
 */
export function undergroundLook(layout: Layout, emitters: UndergroundEmitter[], look: StationLook) {
  const spacing = .85, heightStep = .8, reach = 4.8;
  const x0 = layout.bounds.min.x - 5, y0 = layout.bounds.min.y - 5;
  const z0 = layout.levels.at(-1)!.z - 2;
  const width = Math.ceil((layout.bounds.max.x + 5 - x0) / spacing);
  const depth = Math.ceil((layout.bounds.max.y + 5 - y0) / spacing);
  const height = Math.ceil((2 - z0) / heightStep);
  const size = width * depth * height;
  const rgb = new Uint8Array(size * 4), brightest = new Uint8Array(size);
  const contact = new Uint8Array(size).fill(255);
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
          const index = (k * depth + j) * width + i, channel = index * 4;
          rgb[channel + 3] = Math.min(255, rgb[channel + 3]! + Math.round(amount * .83));
          if (amount <= brightest[index]!) continue;
          brightest[index] = amount;
          rgb[channel] = Math.round(127.5 * (1 + ex / reach));
          rgb[channel + 1] = Math.round(127.5 * (1 + ey / reach));
          rgb[channel + 2] = Math.round(255 * THREE.MathUtils.clamp((ez - z + 1) / 7, 0, 1));
        }
      }
    }
  }

  // Trim at actual partitions and column returns, including pitched cladding. Raster
  // coverage at the wall extends one half texel to keep the joint through interpolation.
  const walls = [...layout.levels.flatMap((level) => level.walls), ...layout.cornerFills, ...layout.runWalls];
  const edgeReach = 1.05;
  for (const w of walls) {
    if (w.kind === "trackside" || w.zMin >= -.5) continue;
    const { a, b, profile } = w;
    const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
    if (length2 === 0) continue;
    for (let j = Math.max(0, Math.floor((Math.min(a.y, b.y) - edgeReach - y0) / spacing)); j < Math.min(depth, Math.ceil((Math.max(a.y, b.y) + edgeReach - y0) / spacing)); j++) {
      const y = y0 + (j + .5) * spacing;
      for (let i = Math.max(0, Math.floor((Math.min(a.x, b.x) - edgeReach - x0) / spacing)); i < Math.min(width, Math.ceil((Math.max(a.x, b.x) + edgeReach - x0) / spacing)); i++) {
        const x = x0 + (i + .5) * spacing;
        const t = THREE.MathUtils.clamp(((x - a.x) * dx + (y - a.y) * dy) / length2, 0, 1);
        const distance = Math.hypot(a.x + dx * t - x, a.y + dy * t - y);
        if (distance >= edgeReach) continue;
        const bottom = profile ? THREE.MathUtils.lerp(profile.bottomA, profile.bottomB, t) : w.zMin;
        const top = profile ? THREE.MathUtils.lerp(profile.topA, profile.topB, t) : w.zMax;
        const low = Math.max(0, Math.floor((bottom - .35 - z0) / heightStep));
        const high = Math.min(height, Math.ceil((top + .35 - z0) / heightStep));
        const value = Math.round(255 * distance / edgeReach);
        for (let k = low; k < high; k++) {
          const index = (k * depth + j) * width + i;
          contact[index] = Math.min(contact[index]!, value);
        }
      }
    }
  }

  const lamps = new THREE.Data3DTexture(rgb, width, depth, height);
  const joints = new THREE.Data3DTexture(contact, width, depth, height);
  joints.format = THREE.RedFormat;
  for (const tex of [lamps, joints]) {
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
  }
  const warm = look === "dusk" ? "vec3(1.00,.70,.40)" : "vec3(1.30,.81,.39)";
  const cool = look === "dusk" ? "vec3(.56,.78,1.0)" : "vec3(.34,1.16,1.42)";
  const anime = look === "anime";
  function shade(material: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial, surface: Surface, landingTrim?: "guard" | "shell") {
    const patch = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => `shinjuku-interior-${look}-${surface}-${landingTrim ?? ""}-${key}`;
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
        ${s.fragmentShader}`.replace("#include <opaque_fragment>", `
        if (vInteriorPoint.y < -.9) {
          vec3 uvw = (vec3(vInteriorPoint.x, -vInteriorPoint.z, vInteriorPoint.y) - fieldBase) * fieldScale;
          vec4 emitter = texture(trofferField, uvw);
          float contact = texture(jointField, uvw).r;
          vec3 delta = vec3((emitter.r * 2. - 1.) * ${reach.toFixed(1)}, emitter.b * 7. - 1.,
            (1. - emitter.g * 2.) * ${reach.toFixed(1)});
          vec3 lightDir = normalize(delta + vec3(0., .008, .0));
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
          float pool = emitter.a;
          float platform = 1. - smoothstep(-40.7, -37.5, vInteriorPoint.y);
          float shaft = (1. - smoothstep(-27., -23., vInteriorPoint.y)) * smoothstep(-42., -38., vInteriorPoint.y);
          float coolness = ${anime ? "max(platform, shaft * .30 + (1.-smoothstep(-36.,-30.,vInteriorPoint.y))*.58)" : "platform"};
          vec3 key = mix(${warm}, ${cool}, coolness);
          float direct = pool * ${surface === "ceiling" ? "(.28 + .21 * abs(lightDir.y))" : "(.26 + .74 * max(dot(N, lightDir), .0))"};
          vec3 base = diffuseColor.rgb;
          float seam = 0., reveal = 1., sheen = 0.;
          ${surface === "wall" ? `
            float h = vInteriorJoint.y * 3.2;
            float panel = jointLine(vInteriorJoint.x * 2., ${anime ? ".008" : ".003"});
            seam = max(panel * .63, jointLine(h * .77 - .14, ${anime ? ".006" : ".002"}) * .48);
            float ff = max(.006, fwidth(h));
            float plinth = 1.-smoothstep(.17-ff,.17+ff,h);
            float lip = (1.-smoothstep(.016,.016+ff,abs(h-.17)));
            base = mix(base, ${anime ? "vec3(.09,.15,.27)" : "vec3(.047,.061,.076)"}, plinth);
            base += lip * vec3(.051,.067,.083);
            reveal = mix(.42, 1., smoothstep(.015, .28, h));
            float crown = (1.-smoothstep(.27,.51,contact)) * (1.-smoothstep(.22,.65,delta.y));
            reveal *= 1.-crown*.40;
          ` : ""}
          ${surface === "floor" || surface === "ceiling" ? `
            vec2 tile = vInteriorJoint * 4.;
            seam = max(jointLine(tile.x, ${anime ? ".006" : ".0025"}), jointLine(tile.y, ${anime ? ".006" : ".0025"})) * .53;
            reveal = mix(${surface === "floor" ? ".46" : ".34"}, 1., smoothstep(.15,.88,contact));
          ` : ""}
          ${surface === "floor" ? `
            float tileGrain = fract(dot(mod(floor(tile), vec2(17.,19.)), vec2(.237,.381)));
            vec3 reflection = reflect(-V, N);
            float streak = max(dot(reflection,lightDir),0.);
            sheen = pow(streak, mix(11.,25.,tileGrain)) * pool * (.39 + .62*pow(1.-max(dot(V,N),0.),2.));
            base *= .90 + tileGrain * .20;
          ` : surface === "fitting" ? `
            sheen = pow(max(dot(reflect(-V,N),lightDir),0.),12.)*pool*.14;
          ` : ""}
          ${anime ? `
            float ramp = .58*smoothstep(.115,.15,direct) + .43*smoothstep(.33,.38,direct) + .29*smoothstep(.60,.655,direct);
            vec3 shadow = mix(vec3(.35,.34,.68),vec3(.14,.39,.64),coolness);
            vec3 scatter = base * (shadow + key * ramp);
            scatter += key * sheen * .8;
          ` : `
            vec3 bounce = mix(vec3(.16,.144,.135),vec3(.091,.139,.19),coolness);
            vec3 scatter = base * (bounce + key * direct * 1.33);
            scatter += key * sheen * .68;
          `}
          ${surface === "floor" ? `
            scatter += platform * (1.-smoothstep(.16,.85,contact)) * pow(1.-max(dot(V,N),0.),2.) * vec3(.083,.019,.048);
          ` : ""}
          ${surface === "pedestrian" ? `
            scatter += key * pow(1.-max(dot(N,V),0.),2.5) * smoothstep(.2,.82,direct) * .20;
          ` : ""}
          ${surface === "ceiling" ? `scatter *= ${anime ? ".59" : ".37"};` : ""}
          outgoingLight = scatter * reveal * (1.-seam) + outgoingLight * ${anime ? ".025" : ".055"} + totalEmissiveRadiance * .75;
        }
        #include <opaque_fragment>`);
    };
  }
  return { shade, dispose() { lamps.dispose(); joints.dispose(); } };
}
