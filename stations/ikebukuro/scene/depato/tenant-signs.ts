// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import type * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { LANDMARK_SIGN } from "../landmark-style.ts";
import type { depatoFrontages } from "./layout.ts";

export function buildTenantSigns(
  THREE: typeof T, level: string, fasciaY: number, bayWidth: number, bays: ReturnType<typeof depatoFrontages>["counters"],
  tenants: { ja: string; en: string }[], showcaseFasciaY = fasciaY, fragranceFasciaY = showcaseFasciaY,
  uniform = false, lumine = false, spaceOnly = false,
) {
  const atlasPx = 1024, pxPerMetre = 168;
  const retail = uniform || bays.some(bay => bay.kind !== undefined);
  const rasterScale = retail ? 2 : 1;
  const pages: { canvas: HTMLCanvasElement | null; pieces: T.BufferGeometry[]; ends: T.BufferGeometry[]; listings: number[] }[] = [];
  let x = 0, y = 0, row = 0;
  const newPage = () => {
    const canvas = typeof document === "undefined" ? null : document.createElement("canvas");
    if (canvas) canvas.width = canvas.height = atlasPx * rasterScale;
    const page: (typeof pages)[number] = { canvas, pieces: [], ends: [], listings: [] };
    pages.push(page);
    x = y = row = 0;
    return page;
  };
  const openFashion = (bay: typeof bays[number]) => uniform && !bay.kind && bay.display === "fashion";
  const faces = bays.flatMap(bay => lumine || (!bay.dressed && !bay.kind && !openFashion(bay))
    ? [{ bay, end: false }]
    : [{ bay, end: false }, { bay, end: true }]);
  for (const { bay, end } of faces) {
    if (bay.listing === undefined) continue;
    const fragrance = bay.kind === "fragrance";
    const font = (px: number) => `${bay.kind && !uniform ? 500 : 600} ${px * rasterScale}px "GTEki Sign JP"`;
    const showcase = bay.dressed || bay.kind !== undefined;
    const signY = fragrance ? fragranceFasciaY : showcase ? showcaseFasciaY : fasciaY;
    const span = (bay.showcaseWidth ?? bayWidth) - 0.16;
    const name = tenants[bay.listing]!;
    const arrivalFascia = lumine && name.en === "IL BISONTE";
    const endSpan = fragrance ? 0.79 : bay.kind ? 1.5 : 0.92;
    const maxWidth = Math.floor((end || arrivalFascia ? endSpan : showcase ? span : Math.min(uniform ? 3.35 : 1.8, span)) * pxPerMetre);
    const padding = uniform || showcase ? 4 : 16;
    let page = pages.at(-1) ?? newPage();
    let paint = page.canvas?.getContext("2d");
    const measure = (text: string, px: number) => {
      if (!paint) return text.length * px;
      paint.font = font(px);
      return paint.measureText(text).width / rasterScale;
    };
    const endPrimary = bay.kind ? 28 : 37;
    const wrapEnd = end && measure(name.ja, endPrimary) > maxWidth - padding;
    let primary = uniform ? 40 : end ? (wrapEnd ? 22 : endPrimary) : bay.kind ? 32 : showcase ? 46 : 28;
    const secondary = uniform || end || bay.kind || name.en === name.ja ? "" : name.en;
    let names = [name.ja];
    if (wrapEnd || ((uniform || !showcase && !secondary) && measure(name.ja, primary) > maxWidth - padding)) {
      let best = measure(name.ja, primary);
      const breaks = spaceOnly ? / +/gu : end ? /(?<=・)\s*|\s+/gu : /\s+|(?=[(（【「［])|(?<=[)）】」］])/gu;
      for (const { index } of name.ja.matchAll(breaks)) {
        const pair = [name.ja.slice(0, index).trimEnd(), name.ja.slice(index).trimStart()];
        const widest = Math.max(...pair.map(text => measure(text, primary)));
        if (pair.every(Boolean) && widest < best) {
          names = pair;
          best = widest;
        }
      }
      if (spaceOnly && best > maxWidth - padding) {
        primary = Math.floor(primary * (maxWidth - padding) / best);
      } else if (end && best > maxWidth - padding) {
        const chars = [...name.ja];
        const middle = Math.ceil(chars.length / 2);
        const pair = [chars.slice(0, middle).join(""), chars.slice(middle).join("")];
        if (Math.max(...pair.map(text => measure(text, primary))) < best) names = pair;
      }
    }
    const lines = names.map(text => ({ text, px: primary, step: uniform ? 40 : wrapEnd ? 22 : bay.kind ? 36 : showcase ? 44 : 32 }));
    if (secondary && !showcase) lines.push({ text: secondary, px: primary * 0.55, step: 18 });
    const inlineEnglish = showcase && secondary ? secondary : "";
    const englishWidth = inlineEnglish ? Math.min(maxWidth * 0.3, Math.ceil(measure(inlineEnglish, 14)) + 12) : 0;
    const width = Math.min(maxWidth, Math.ceil(Math.max(...lines.map(line => measure(line.text, line.px)))) + padding + englishWidth);
    const height = lines.reduce((sum, line) => sum + line.step, padding);
    if (x + width > atlasPx) { x = 0; y += row; row = 0; }
    if (y + height > atlasPx) {
      page = newPage();
      paint = page.canvas?.getContext("2d");
    }
    if (paint) {
      if (!bay.kind && !uniform) {
        paint.fillStyle = end ? "#d6cdbd" : showcase ? "#e9e0cf" : "#EFE9DD";
        paint.fillRect(x * rasterScale, y * rasterScale, width * rasterScale, height * rasterScale);
      }
      paint.fillStyle = uniform ? "#202126" : bay.kind ? "#443126" : LANDMARK_SIGN.band;
      paint.textAlign = "center";
      paint.textBaseline = "middle";
      let baseline = y + padding / 2;
      for (const line of lines) {
        paint.font = font(line.px);
        paint.fillText(line.text, (x + (width - englishWidth) / 2) * rasterScale,
          (baseline + line.step / 2) * rasterScale, (width - padding - englishWidth) * rasterScale);
        baseline += line.step;
      }
      if (inlineEnglish) {
        paint.font = font(14);
        paint.fillText(inlineEnglish, (x + width - englishWidth / 2 + 4) * rasterScale,
          (y + height / 2) * rasterScale, (englishWidth - 8) * rasterScale);
      }
    }
    const geometry = new THREE.PlaneGeometry(width / pxPerMetre, height / pxPerMetre).toNonIndexed();
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (x + 1 + uv.getX(i) * (width - 2)) / atlasPx, 1 - (y + 1 + (1 - uv.getY(i)) * (height - 2)) / atlasPx);
    }
    if (end) {
      if (!openFashion(bay)) geometry.rotateY(Math.PI);
      const dx = openFashion(bay) ? 0 : fragrance ? 0.03 : bay.kind ? -0.63 : -0.02;
      const dz = openFashion(bay) ? Math.min(3.35, span) / 2 + 0.004 : fragrance ? span / 2 - 0.191 : -span / 2 - 0.004;
      geometry.translate(bay.x + bay.facing * dx, signY, bay.z + dz);
      page.ends.push(geometry);
    } else {
      const openDisplay = openFashion(bay);
      if (lumine && bay.dressed) {
        const reverse = geometry.clone().rotateY(-bay.facing * Math.PI / 2);
        reverse.translate(bay.x - bay.facing * 0.514, signY, bay.z);
        page.ends.push(reverse);
      }
      if (openDisplay) {
        // These low displays are open on both sides of the counter row.
        const reverse = geometry.clone().rotateY(-bay.facing * Math.PI / 2);
        reverse.translate(bay.x - bay.facing * 0.044, signY, bay.z);
        page.ends.push(reverse);
      }
      if (arrivalFascia) {
        geometry.rotateY(-3 * Math.PI / 4);
        geometry.translate(bay.x - 0.95, signY, bay.z - span / 2 - 0.55);
      } else {
        geometry.rotateY(bay.facing * Math.PI / 2);
        const dx = openDisplay ? 0.044 : fragrance ? -0.388 : bay.kind ? 0.484 : 0.475;
        geometry.translate(bay.x + bay.facing * dx, signY, bay.z);
      }
      page.pieces.push(geometry);
      page.listings.push(bay.listing);
    }
    x += width;
    row = Math.max(row, height);
  }
  return pages.map(({ canvas, pieces, ends, listings }) => {
    const texture = canvas ? new THREE.CanvasTexture(canvas) : null;
    if (texture) texture.colorSpace = THREE.SRGBColorSpace;
    // Blend the supersampled glyph edges over the physical panels while keeping a single pass.
    const material = new THREE.MeshBasicMaterial({
      color: "#ffffff", map: texture, side: THREE.DoubleSide, fog: false,
      transparent: retail, depthWrite: !retail, forceSinglePass: retail,
    });
    const makeMesh = (faces: T.BufferGeometry[], name: string) => {
      const mesh = new THREE.Mesh(mergeGeometries(faces), material);
      faces.forEach(face => face.dispose());
      mesh.name = name;
      return mesh;
    };
    const endName = `retail-tenant-end-signs-${level}`;
    if (!pieces.length) return makeMesh(ends, endName);
    const mesh = makeMesh(pieces, `retail-tenant-signs-${level}`);
    mesh.userData.listings = listings;
    if (ends.length) mesh.add(makeMesh(ends, endName));
    return mesh;
  });
}
