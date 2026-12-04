// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import type * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { LANDMARK_SIGN } from "../landmark-style.ts";

export function buildTenantSigns(
  THREE: typeof T, level: string, fasciaY: number, bayWidth: number, bays: { x: number; z: number; facing: number; listing?: number; showcaseWidth?: number }[],
  tenants: { ja: string; en: string }[], showcaseFasciaY = fasciaY,
) {
  const atlasPx = 1024, pxPerMetre = 168, padding = 16;
  const font = (px: number) => `600 ${px}px "GTEki Sign JP"`;
  const pages: { canvas: HTMLCanvasElement | null; pieces: T.BufferGeometry[]; listings: number[] }[] = [];
  let x = 0, y = 0, row = 0;
  const newPage = () => {
    const canvas = typeof document === "undefined" ? null : document.createElement("canvas");
    if (canvas) canvas.width = canvas.height = atlasPx;
    const page: (typeof pages)[number] = { canvas, pieces: [], listings: [] };
    pages.push(page);
    x = y = row = 0;
    return page;
  };
  for (const bay of bays) {
    if (bay.listing === undefined) continue;
    const maxWidth = Math.floor(Math.min(1.8, (bay.showcaseWidth ?? bayWidth) - 0.16) * pxPerMetre);
    let page = pages.at(-1) ?? newPage();
    let paint = page.canvas?.getContext("2d");
    const measure = (text: string, px: number) => {
      if (!paint) return text.length * px;
      paint.font = font(px);
      return paint.measureText(text).width;
    };
    const name = tenants[bay.listing]!;
    const primary = 28;
    const secondary = name.en === name.ja ? "" : name.en;
    let names = [name.ja];
    if (!secondary && measure(name.ja, primary) > maxWidth - padding) {
      let best = measure(name.ja, primary);
      for (const { index } of name.ja.matchAll(/\s+|(?=[(（【「［])|(?<=[)）】」］])/gu)) {
        const pair = [name.ja.slice(0, index).trimEnd(), name.ja.slice(index).trimStart()];
        const widest = Math.max(...pair.map(text => measure(text, primary)));
        if (pair.every(Boolean) && widest < best) {
          names = pair;
          best = widest;
        }
      }
    }
    const lines = names.map(text => ({ text, px: primary, step: 32 }));
    if (secondary) lines.push({ text: secondary, px: primary * 0.55, step: 18 });
    const width = Math.min(maxWidth, Math.ceil(Math.max(...lines.map(line => measure(line.text, line.px)))) + padding);
    const height = lines.reduce((sum, line) => sum + line.step, padding);
    if (x + width > atlasPx) { x = 0; y += row; row = 0; }
    if (y + height > atlasPx) {
      page = newPage();
      paint = page.canvas?.getContext("2d");
    }
    if (paint) {
      paint.fillStyle = "#EFE9DD";
      paint.fillRect(x, y, width, height);
      paint.fillStyle = LANDMARK_SIGN.band;
      paint.textAlign = "center";
      paint.textBaseline = "middle";
      let baseline = y + padding / 2;
      for (const line of lines) {
        paint.font = font(line.px);
        paint.fillText(line.text, x + width / 2, baseline + line.step / 2, width - padding);
        baseline += line.step;
      }
    }
    const geometry = new THREE.PlaneGeometry(width / pxPerMetre, height / pxPerMetre).toNonIndexed();
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (x + 1 + uv.getX(i) * (width - 2)) / atlasPx, 1 - (y + 1 + (1 - uv.getY(i)) * (height - 2)) / atlasPx);
    }
    geometry.rotateY(bay.facing * Math.PI / 2);
    geometry.translate(bay.x + bay.facing * 0.475, bay.showcaseWidth === undefined ? fasciaY : showcaseFasciaY, bay.z);
    page.pieces.push(geometry);
    page.listings.push(bay.listing);
    x += width;
    row = Math.max(row, height);
  }
  return pages.map(({ canvas, pieces, listings }) => {
    const texture = canvas ? new THREE.CanvasTexture(canvas) : null;
    if (texture) texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.MeshBasicMaterial({ color: "#ffffff", map: texture, side: THREE.DoubleSide, fog: false });
    const geometry = mergeGeometries(pieces);
    pieces.forEach(piece => piece.dispose());
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `retail-tenant-signs-${level}`;
    mesh.userData.listings = listings;
    return mesh;
  });
}
