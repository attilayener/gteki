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
const headings = {
  west: ["西口", "West Exit"],
  station: ["池袋", "Ikebukuro"],
  east: ["東口", "East Exit"],
  north: ["北通路", "North Passage"],
} as const;
const arrows: Record<string, string> = { left: "←", right: "→", up: "↑" };

async function lightboxFaces(THREE: typeof Three, faces: readonly {
  blocks: readonly Face[];
  westOnLeft: boolean;
  back?: boolean;
}[]) {
  await loadSignFont();
  const width = 1536, height = 224;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = faces.length * height;
  const paint = canvas.getContext("2d")!;
  const label = (text: string, x: number, y: number, size: number, maxWidth: number) => {
    paint.font = `700 ${size}px "${SIGN_FONT_FAMILY}", sans-serif`;
    paint.fillText(text, x, y, maxWidth);
  };
  const centredLabel = (text: string, x: number, y: number, size: number, maxWidth: number) => {
    paint.font = `700 ${size}px "${SIGN_FONT_FAMILY}", sans-serif`;
    const { actualBoundingBoxAscent, actualBoundingBoxDescent } = paint.measureText(text);
    paint.textAlign = "center";
    paint.fillText(text, x, y + (actualBoundingBoxAscent - actualBoundingBoxDescent) / 2, maxWidth);
    paint.textAlign = "left";
  };
  faces.forEach(({ blocks, westOnLeft, back }, row) => {
    const y = row * height;
    paint.fillStyle = "#fffcf2";
    paint.fillRect(0, y, width, height);
    const [leftExit, rightExit] = westOnLeft ? ["west", "east"] as const : ["east", "west"] as const;
    const order = back ? ["north", leftExit, "station", rightExit] as const :
      [leftExit, "station", rightExit, "north"] as const;
    order.forEach((panel, i) => {
      const [ja, en] = headings[panel];
      const x = i * 384;
      const direction = panel === "west" || panel === "east";
      const pointsLeft = panel === leftExit;
      paint.fillStyle = direction ? "#ffd200" : "#fffcf2";
      paint.fillRect(x, y, 384, 150);
      paint.fillStyle = "#171916";
      if (i) paint.fillRect(x, y, 4, 150);
      const textX = x + (direction ? pointsLeft ? 231 : 153 : panel === "station" ? 232 : 192);
      centredLabel(ja, textX, y + 53, 78, 264);
      centredLabel(en, textX, y + 116, 42, 255);
      if (direction) {
        const arrowX = x + (pointsLeft ? 68 : 316);
        paint.save();
        paint.translate(arrowX, y + 75);
        paint.scale(pointsLeft ? -1 : 1, 1);
        paint.beginPath();
        paint.moveTo(-43, 0);
        paint.lineTo(39, 0);
        paint.moveTo(13, -26);
        paint.lineTo(39, 0);
        paint.lineTo(13, 26);
        paint.lineWidth = 11;
        paint.strokeStyle = "#171916";
        paint.stroke();
        paint.restore();
      } else if (panel === "station") {
        paint.strokeStyle = "#171916";
        paint.lineWidth = 5;
        paint.strokeRect(x + 27, y + 30, 77, 88);
        centredLabel("i", x + 65, y + 74, 62, 48);
      }
    });
    paint.fillStyle = "#454c49";
    paint.fillRect(0, y + 150, width, 4);
    const unit = (width - 24) / blocks.reduce((total, b) => total + 1.15 + b.exits.length + 3 * b.gates.length, 0);
    let x = 12;
    for (const [i, block] of blocks.entries()) {
      const arrow = arrows[block.arrow ?? "up"] ?? "↑";
      if (i === 0 && arrow === "↑") {
        paint.fillStyle = "#ffd200";
        paint.fillRect(x + 4, y + 161, 1.15 * unit - 8, 55);
        paint.fillStyle = "#202525";
        centredLabel(arrow, x + .575 * unit, y + 188.5, 40, 1.15 * unit - 18);
      } else {
        paint.fillStyle = "#26312c";
        label(arrow, x + 8, y + 200, 40, unit);
      }
      x += 1.15 * unit;
      for (const exit of block.exits) {
        paint.fillStyle = "#ffd200";
        paint.fillRect(x + 4, y + 161, unit - 8, 55);
        paint.fillStyle = "#202525";
        label(exit.label, x + 13, y + 202, 39, unit - 21);
        x += unit;
      }
      for (const gate of block.gates) {
        paint.fillStyle = "#e2ece3";
        paint.fillRect(x + 4, y + 161, 3 * unit - 8, 55);
        paint.fillStyle = "#26312c";
        label(gate.ja ?? "", x + 11, y + 184, 25, 3 * unit - 23);
        const en = gate.id.startsWith("tobu-") ? `Tobu Tojo Line · ${gate.en ?? ""}` : `JR · ${gate.en ?? ""}`;
        label(en, x + 11, y + 207, 21, 3 * unit - 23);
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
  const face = (row: number) => {
    const { back } = faces[row]!;
    const geometry = new THREE.PlaneGeometry(1.816, .616);
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (1 + uv.getX(i) * (width - 2)) / width,
        1 - ((row + 1) * height - 1 - uv.getY(i) * (height - 2)) / canvas.height);
    }
    if (back) geometry.rotateY(Math.PI);
    geometry.translate(0, 2.27, back ? -.043 : .043);
    return new THREE.Mesh(geometry, material);
  };
  return { material, texture, face };
}

function washMaterial(THREE: typeof Three, color: number, opacity: number, topDown = false) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const paint = canvas.getContext("2d")!;
  const falloff = topDown ? paint.createLinearGradient(0, 0, 0, 64) :
    paint.createRadialGradient(32, 32, 0, 32, 32, 31);
  falloff.addColorStop(0, "#fff");
  falloff.addColorStop(.4, "rgba(255,255,255,.72)");
  falloff.addColorStop(1, "rgba(255,255,255,0)");
  paint.fillStyle = falloff;
  paint.fillRect(0, 0, 64, 64);
  if (topDown) {
    const edges = paint.createLinearGradient(0, 0, 64, 0);
    edges.addColorStop(0, "transparent");
    edges.addColorStop(.12, "white");
    edges.addColorStop(.88, "white");
    edges.addColorStop(1, "transparent");
    paint.globalCompositeOperation = "destination-in";
    paint.fillStyle = edges;
    paint.fillRect(0, 0, 64, 64);
  }
  return new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(canvas), color, opacity, transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
}

export { lightboxFaces, pieceUrl, washMaterial };
