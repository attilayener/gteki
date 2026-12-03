import type * as THREE from "three";
import type { SceneContext } from "@gteki/scene-api";
import type { HeroZone } from "@gteki/scene-api/hero-zones";

type Projection = { origin: [number, number]; span: [number, number]; inset: number; ceilingHeight: number };

export function b1HeroZone(ctx: SceneContext, level: THREE.Group): HeroZone & { dispose(): void } {
  const T = ctx.THREE;
  const approachBounds = new T.Box3();
  for (const object of level.children) {
    if (object instanceof T.Mesh && object.name === "walkable") {
      object.geometry.computeBoundingBox();
      approachBounds.union(object.geometry.boundingBox!);
    }
  }
  approachBounds.min.add(new T.Vector3(-5, -0.5, -5));
  approachBounds.max.add(new T.Vector3(5, 3, 5)); // Begins on the last Exit 1 flight above B1.

  // Let the Exit 1 descent warm-up compile these programs before walking. The
  // approach hook only fills uniforms, so the atlas arrives without relinking.
  const uniforms = {
    b1Enabled: { value: false },
    b1Atlas: { value: null as THREE.Texture | null },
    b1Bounds: { value: new T.Vector4(0, 0, 1, 1) },
    b1Inset: { value: 0 },
    b1Ceiling: { value: 0 },
  };
  const materials = new Map<THREE.MeshStandardMaterial, THREE.MeshStandardMaterial>();
  level.traverse(object => {
    if (!(object instanceof T.Mesh) || !(object.material instanceof T.MeshStandardMaterial)) return;
    const original = object.material;
    const ceiling = original.name === "mat.ceiling";
    if (!ceiling && original.name !== "mat.floor" && original.name !== "mat.floorPaid") return;
    let material = materials.get(original);
    if (!material) {
      material = original.clone();
      const cacheKey = original.customProgramCacheKey();
      material.customProgramCacheKey = () => `${cacheKey}-b1-cycles-${ceiling}`;
      material.onBeforeCompile = (shader, renderer) => {
        original.onBeforeCompile(shader, renderer);
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = `varying vec3 vB1Point;\n${shader.vertexShader}`.replace("#include <worldpos_vertex>", `
          #include <worldpos_vertex>
          vec4 b1Point = vec4(transformed, 1.);
          #ifdef USE_INSTANCING
            b1Point = instanceMatrix * b1Point;
          #endif
          vB1Point = (modelMatrix * b1Point).xyz;
        `);
        shader.fragmentShader = `varying vec3 vB1Point;
          uniform bool b1Enabled;
          uniform sampler2D b1Atlas;
          uniform vec4 b1Bounds;
          uniform float b1Inset;
          uniform float b1Ceiling;
          ${shader.fragmentShader}`.replace("#include <opaque_fragment>", `
          if (b1Enabled) {
            vec2 b1Local = (vec2(vB1Point.x, -vB1Point.z) - b1Bounds.xy) / b1Bounds.zw;
            if (all(greaterThanEqual(b1Local, vec2(0.))) && all(lessThanEqual(b1Local, vec2(1.)))
                ${ceiling ? `&& abs(vB1Point.y - b1Ceiling) < .001
                && inverseTransformDirection(nonPerturbedNormal, viewMatrix).y < -.999` : ""}) {
              vec2 b1Uv = vec2(${ceiling ? ".5" : "0."} + b1Inset + b1Local.x * (.5 - 2. * b1Inset),
                1. - b1Inset - b1Local.y * (1. - 2. * b1Inset));
              vec3 b1Cycles = texture2D(b1Atlas, b1Uv).rgb;
              outgoingLight = outgoingLight * .62 + diffuseColor.rgb * (.12 + 1.65 * b1Cycles);
            }
          }
          #include <opaque_fragment>
        `);
      };
      materials.set(original, material);
    }
    object.material = material;
  });
  return {
    approachBounds,
    async load() {
      const [{ scene }, lightMap] = await Promise.all([
        ctx.loadGlb("assets/hero-zones/b1/gteki_shinjuku_b1.glb"),
        ctx.loadTexture("assets/hero-zones/b1/b1-lightmap.jpg", { flipY: false }),
      ]);
      const { origin, span, inset, ceilingHeight } = scene.children[0]!.userData.projection as Projection;
      return {
        mount() {
          uniforms.b1Atlas.value = lightMap;
          uniforms.b1Bounds.value.set(...origin, ...span);
          uniforms.b1Inset.value = inset;
          uniforms.b1Ceiling.value = ceilingHeight;
          uniforms.b1Enabled.value = true;
          level.userData.b1Cycles = true;
        },
        dispose() { lightMap.dispose(); },
      };
    },
    dispose() {
      for (const material of materials.values()) material.dispose();
    },
  };
}
