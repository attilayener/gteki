import type * as Three from "three";
import { loadSignFont, SIGN_FONT_FAMILY } from "../signFont.ts";

const urls = import.meta.glob<string>("./assets/*/*.glb", {
  eager: true, query: "?url&no-inline", import: "default",
});

const signCopy = {
  west: ["西口", "West Exit"],
  east: ["東口", "East Exit"],
  central: ["中央 B1", "Central"],
} as const;

function pieceUrl(tier: "high" | "low", name: string) {
  return urls[`./assets/${tier}/${name}.glb`]!;
}

async function lightboxFaces(THREE: typeof Three) {
  await loadSignFont();
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 768;
  const paint = canvas.getContext("2d")!;
  const destinations = ["west", "east", "central"] as const;
  destinations.forEach((destination, row) => {
    const y = row * 256;
    const [ja, en] = signCopy[destination];
    paint.fillStyle = "#fffaf3";
    paint.fillRect(0, y, 1024, 256);
    paint.fillStyle = "#ffd200";
    paint.fillRect(0, y, 240, 256);
    paint.fillStyle = "#171917";
    paint.save();
    paint.translate(120, y + 128);
    paint.rotate(Math.PI / 2);
    paint.beginPath();
    paint.moveTo(68, -16);
    paint.lineTo(0, -16);
    paint.lineTo(0, -60);
    paint.lineTo(-69, 0);
    paint.lineTo(0, 60);
    paint.lineTo(0, 16);
    paint.lineTo(68, 16);
    paint.fill();
    paint.restore();
    paint.font = `700 118px "${SIGN_FONT_FAMILY}", sans-serif`;
    paint.fillText(ja, 282, y + 129);
    paint.font = `600 68px "${SIGN_FONT_FAMILY}", sans-serif`;
    paint.fillText(en, 286, y + 215);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshStandardMaterial({
    color: 0x000000, roughness: 1, emissive: 0xffffff, emissiveMap: texture, emissiveIntensity: .97,
  });
  const face = (destination: keyof typeof signCopy, back = false) => {
    const geometry = new THREE.PlaneGeometry(1.816, .376);
    const uv = geometry.getAttribute("uv");
    const row = destinations.indexOf(destination);
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (1 + uv.getX(i) * 1022) / 1024, (513 - row * 256 + uv.getY(i) * 254) / 768);
    }
    if (back) geometry.rotateY(Math.PI);
    geometry.translate(0, 2.21, back ? -.043 : .043);
    return new THREE.Mesh(geometry, material);
  };
  return { material, texture, face };
}

function washMaterial(THREE: typeof Three, color: number, opacity: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const paint = canvas.getContext("2d")!;
  const falloff = paint.createRadialGradient(32, 32, 0, 32, 32, 31);
  falloff.addColorStop(0, "#fff");
  falloff.addColorStop(.4, "rgba(255,255,255,.72)");
  falloff.addColorStop(1, "rgba(255,255,255,0)");
  paint.fillStyle = falloff;
  paint.fillRect(0, 0, 64, 64);
  return new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(canvas), color, opacity, transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
}

export { lightboxFaces, pieceUrl, washMaterial };
