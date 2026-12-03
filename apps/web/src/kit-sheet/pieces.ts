import type * as Three from "three";
import { loadSignFont, SIGN_FONT_FAMILY } from "../signFont.ts";

const urls = import.meta.glob<string>("./assets/*/*.glb", {
  eager: true, query: "?url&no-inline", import: "default",
});

function pieceUrl(tier: "high" | "low", name: string) {
  return urls[`./assets/${tier}/${name}.glb`]!;
}

type Face = {
  arrow?: string;
  exits: readonly { label: string }[];
  gates: readonly { id: string; ja: string | null; en: string | null }[];
};
const headings = [["西口", "West Exit", "←"], ["池袋", "Ikebukuro", ""],
  ["東口", "East Exit", "→"], ["北通路", "North Passage", ""]] as const;
const arrows: Record<string, string> = { left: "←", right: "→", up: "↑" };

async function lightboxFaces(THREE: typeof Three, faces: readonly (readonly Face[])[]) {
  await loadSignFont();
  const width = 1536, height = 160;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = faces.length * height;
  const paint = canvas.getContext("2d")!;
  const label = (text: string, x: number, y: number, size: number, maxWidth: number) => {
    paint.font = `700 ${size}px "${SIGN_FONT_FAMILY}", sans-serif`;
    paint.fillText(text, x, y, maxWidth);
  };
  faces.forEach((blocks, row) => {
    const y = row * height;
    paint.fillStyle = "#fffcf2";
    paint.fillRect(0, y, width, height);
    headings.forEach(([ja, en, arrow], i) => {
      const x = i * 384;
      paint.fillStyle = i % 2 === 0 ? "#edeade" : "#fffcf2";
      paint.fillRect(x, y, 384, 91);
      paint.fillStyle = "#202525";
      const left = x + (arrow === "←" ? 91 : 22);
      label(ja, left, y + 43, 41, 248);
      label(en, left, y + 77, 27, 246);
      if (arrow) {
        const badge = x + (arrow === "←" ? 16 : 304);
        paint.fillStyle = "#ffd200";
        paint.fillRect(badge, y + 13, 62, 62);
        paint.fillStyle = "#202525";
        label(arrow, badge + 12, y + 57, 41, 42);
      }
    });
    paint.fillStyle = "#454c49";
    paint.fillRect(0, y + 92, width, 3);
    const unit = (width - 24) / blocks.reduce((total, b) => total + 1.15 + b.exits.length + 3 * b.gates.length, 0);
    let x = 12;
    for (const block of blocks) {
      paint.fillStyle = "#26312c";
      label(arrows[block.arrow ?? "up"] ?? "↑", x + 8, y + 137, 34, unit);
      x += 1.15 * unit;
      for (const exit of block.exits) {
        paint.fillStyle = "#ffd200";
        paint.fillRect(x + 4, y + 105, unit - 8, 43);
        paint.fillStyle = "#202525";
        label(exit.label, x + 13, y + 137, 30, unit - 21);
        x += unit;
      }
      for (const gate of block.gates) {
        paint.fillStyle = "#e2ece3";
        paint.fillRect(x + 4, y + 102, 3 * unit - 8, 51);
        paint.fillStyle = "#26312c";
        label(gate.ja ?? "", x + 11, y + 125, 23, 3 * unit - 23);
        const en = gate.id.startsWith("tobu-") ? `Tobu Tojo Line · ${gate.en ?? ""}` : `JR · ${gate.en ?? ""}`;
        label(en, x + 11, y + 147, 19, 3 * unit - 23);
        x += 3 * unit;
      }
    }
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const material = new THREE.MeshStandardMaterial({
    name: "central-band-face", color: 0x000000, roughness: 1, emissive: 0xffffff, emissiveMap: texture, emissiveIntensity: .97,
  });
  const face = (row: number, back = false) => {
    const geometry = new THREE.PlaneGeometry(1.816, .376);
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (1 + uv.getX(i) * (width - 2)) / width,
        1 - ((row + 1) * height - 1 - uv.getY(i) * (height - 2)) / canvas.height);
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
