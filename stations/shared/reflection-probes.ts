// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import * as THREE from "three";

type Position = readonly [x: number, y: number, z: number];
type ProbeTier = "desktop" | "phone";

export interface ReflectionProbePalette {
  readonly kelvin: number;
  readonly ceiling: number;
  readonly floor: number;
  readonly wall: number;
  readonly fixture: number;
  readonly radiance: number;
  readonly fixtureSize: readonly [width: number, length: number];
  readonly layout: "ceiling" | "storefront";
}

export const REFLECTION_PROBE_PALETTES = {
  "concourse-cool": {
    kelvin: 4200, ceiling: 0x626870, floor: 0x505050, wall: 0x43484d,
    fixture: 0xffefdf, radiance: 2.25, fixtureSize: [0.42, 5], layout: "ceiling",
  },
  "arcade-warm": {
    kelvin: 3000, ceiling: 0x3a3029, floor: 0x28231f, wall: 0x504033,
    fixture: 0xffc58b, radiance: 2.5, fixtureSize: [4, 1.6], layout: "storefront",
  },
  "platform-deep": {
    kelvin: 5000, ceiling: 0x222932, floor: 0x111217, wall: 0x000000,
    fixture: 0xe1eeff, radiance: 2.65, fixtureSize: [0.22, 4], layout: "ceiling",
  },
  "depato-bright": {
    kelvin: 3800, ceiling: 0x817462, floor: 0x605751, wall: 0x736759,
    fixture: 0xffebd3, radiance: 2.55, fixtureSize: [1.25, 5.5], layout: "ceiling",
  },
} as const satisfies Record<string, ReflectionProbePalette>;

export interface ReflectionProbeZone {
  readonly id: string;
  /** Center in Three.js world metres, with y up. */
  readonly center: Position;
  readonly palette: keyof typeof REFLECTION_PROBE_PALETTES;
}

export interface ZoneProbeAtlas {
  /** Linear RGBA half-float texels in CubeUV order. */
  readonly pixels: Uint16Array;
  readonly width: number;
  readonly height: number;
}

/** A capture room at the origin with unlit surfaces and HDR fixture cards. */
export function buildZoneProbeScene(palette: ReflectionProbePalette) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0);
  const walls = new THREE.MeshBasicMaterial({ color: palette.wall, side: THREE.BackSide, toneMapped: false });
  const ceiling = new THREE.MeshBasicMaterial({ color: palette.ceiling, side: THREE.BackSide, toneMapped: false });
  const floor = new THREE.MeshBasicMaterial({ color: palette.floor, side: THREE.BackSide, toneMapped: false });
  const room = new THREE.BoxGeometry(8, 4, 10);
  scene.add(new THREE.Mesh(room, [walls, walls, ceiling, floor, walls, walls]));

  const card = new THREE.PlaneGeometry(...palette.fixtureSize);
  const fixture = new THREE.MeshBasicMaterial({
    color: new THREE.Color(palette.fixture).multiplyScalar(palette.radiance),
    toneMapped: false,
  });
  for (const side of [-1, 1]) {
    const light = new THREE.Mesh(card, fixture);
    if (palette.layout === "storefront") {
      light.position.set(side * 3.98, 0.45, 0);
      light.rotation.y = -side * Math.PI / 2;
    } else {
      light.position.set(side * 1.25, 1.98, 0);
      light.rotation.x = Math.PI / 2;
    }
    scene.add(light);
  }

  return {
    scene,
    dispose() {
      scene.clear();
      room.dispose();
      card.dispose();
      walls.dispose();
      ceiling.dispose();
      floor.dispose();
      fixture.dispose();
    },
  };
}

/** Offline bake. Save the atlas per palette and tier for the runtime consumer. */
export async function bakeZoneEnvMap(
  renderer: THREE.WebGLRenderer,
  palette: ReflectionProbePalette,
  tier: ProbeTier,
): Promise<ZoneProbeAtlas> {
  const { scene, dispose } = buildZoneProbeScene(palette);
  const generator = new THREE.PMREMGenerator(renderer);
  let target: THREE.WebGLRenderTarget | undefined;
  try {
    target = generator.fromScene(scene, 0, 0.1, 20, { size: tier === "desktop" ? 64 : 32 });
    const { width, height } = target;
    const pixels = new Uint16Array(width * height * 4);
    await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, pixels);
    return { pixels, width, height };
  } finally {
    target?.dispose();
    generator.dispose();
    dispose();
  }
}

/** Upload once per palette on the active tier. The station owns texture.dispose(). */
export function createZoneEnvMap({ pixels, width, height }: ZoneProbeAtlas): THREE.DataTexture {
  const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.mapping = THREE.CubeUVReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

const HYSTERESIS_METRES = 0.5;

/** Pass the last zone ID on each update. Weight reaches zero before the texture switches. */
export function resolveNearestProbe(
  zones: readonly ReflectionProbeZone[],
  [x, y, z]: Position,
  previousId?: string,
): { zone: ReflectionProbeZone; weight: number } | undefined {
  let nearest: ReflectionProbeZone | undefined;
  let previous: ReflectionProbeZone | undefined;
  let nearestDistance = Infinity;
  let secondDistance = Infinity;
  let previousDistance = Infinity;
  for (const zone of zones) {
    const [cx, cy, cz] = zone.center;
    const distance = Math.hypot(cx - x, cy - y, cz - z);
    if (zone.id === previousId) {
      previous = zone;
      previousDistance = distance;
    }
    if (distance < nearestDistance) {
      secondDistance = nearestDistance;
      nearestDistance = distance;
      nearest = zone;
    } else {
      secondDistance = Math.min(secondDistance, distance);
    }
  }
  if (!nearest) return;
  if (previous && previous !== nearest && previousDistance - nearestDistance <= HYSTERESIS_METRES) {
    return { zone: previous, weight: 0 };
  }
  // Keep a short zero-weight band on both sides of the hysteresis edge.
  const weight = THREE.MathUtils.smoothstep(secondDistance - nearestDistance, 0.75, 3.25);
  return { zone: nearest, weight };
}

/** Preview hook for materials assigned to probes. Pass the selected palette's uploaded atlas and weight. */
export function applyZoneEnvResponse(
  material: THREE.MeshStandardMaterial,
  query: URLSearchParams,
  envMap: THREE.DataTexture,
  weight: number,
  intensity = 0.25,
): void {
  if (query.get("next") !== "1") return;
  if (material.envMap !== envMap) {
    material.envMap = envMap;
    material.needsUpdate = true;
  }
  material.envMapIntensity = THREE.MathUtils.clamp(intensity, 0, 0.35) * THREE.MathUtils.clamp(weight, 0, 1);
  material.roughness = THREE.MathUtils.clamp(material.roughness, 0.24, 1);
}
