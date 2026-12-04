import type * as Three from "three";
import placements from "./central-kit-placements.json";

type Point = readonly [number, number, number];

export function buildTactile(
  THREE: typeof Three,
  position: (x: number, y: number, z: number) => Three.Vector3,
) {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 64;
  const paint = canvas.getContext("2d")!;
  for (const [offset, dots] of [[0, false], [64, true]] as const) {
    paint.fillStyle = "#8e6f26";
    paint.fillRect(offset, 0, 64, 64);
    paint.fillStyle = "#e3af31";
    paint.fillRect(offset + 1, 1, 62, 62);
    paint.fillStyle = "#ebc25a";
    if (dots) {
      for (const x of [10, 25, 40, 55]) for (const y of [10, 25, 40, 55]) {
        paint.beginPath();
        paint.arc(offset + x, y, 4.4, 0, Math.PI * 2);
        paint.fill();
      }
    } else {
      for (const x of [9, 24, 39, 54]) paint.fillRect(offset + x - 2.5, 3, 5, 58);
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const material = new THREE.MeshStandardMaterial({
    name: "central-tactile", color: 0x25201a, map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: .64, roughness: .95,
  });
  const chunks = new Map<string, { positions: number[]; uvs: number[]; indices: number[] }>();
  const tile = (x: number, y: number, z: number, dx: number, dy: number, length: number, dot: boolean) => {
    const key = x < -25 ? "west" : x < 5 ? "central" : "east";
    const chunk = chunks.get(key) ?? { positions: [], uvs: [], indices: [] };
    chunks.set(key, chunk);
    const start = chunk.positions.length / 3;
    for (const [across, along] of [[-.15, -.5], [.15, -.5], [.15, .5], [-.15, .5]] as const) {
      const p = position(x - dy * across + dx * along * length, y + dx * across + dy * along * length, z);
      chunk.positions.push(p.x, p.y, p.z);
    }
    const left = (dot ? 65 : 1) / 128, right = (dot ? 127 : 63) / 128;
    chunk.uvs.push(left, 1, right, 1, right, 0, left, 0);
    chunk.indices.push(start, start + 2, start + 1, start, start + 3, start + 2);
  };

  const { trunk, branches, axisDeg } = placements.tactile;
  const rows = [trunk, ...branches].map(line => line.map(([x, y, z]): Point => [x!, y!, z!]));
  const grid = axisDeg * Math.PI / 180;
  const dots = new Map<string, Point>();
  for (const points of rows) {
    for (const p of points) dots.set(p.join(","), p);
    for (let i = 1; i < points.length; i++) {
      const [x, y, z] = points[i - 1]!, [bx, by, bz] = points[i]!;
      const distance = Math.hypot(bx - x, by - y);
      const dx = (bx - x) / distance, dy = (by - y) / distance;
      const count = Math.round((distance - .30) / .30);
      const length = (distance - .30) / count;
      for (let n = 0; n < count; n++) {
        const along = .15 + (n + .5) * length;
        tile(x + dx * along, y + dy * along, z + (bz - z) * along / distance, dx, dy, length, false);
      }
    }
  }
  for (const [x, y, z] of dots.values()) tile(x, y, z, Math.cos(grid), Math.sin(grid), .30, true);

  const zones = new Map<string, Three.BufferGeometry>();
  for (const [key, { positions, uvs, indices }] of chunks) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    zones.set(key, geometry);
  }
  return { material, map, zones };
}
