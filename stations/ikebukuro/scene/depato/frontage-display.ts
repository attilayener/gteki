// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import type * as T from "three";
import type { depatoFrontages, DepatoLayout } from "./layout.ts";

type Style = readonly [accent: string, counter: string, trim: string, signature?: "cosmetics" | "arcade" | "concourse" | "attractions" | "observatory", landmarks?: readonly string[]];
const styles: Record<string, Style> = {
  "isetan-shinjuku-main": ["#1F5D4A", "#fff4db", "#463026", "cosmetics", ["ジバンシイ", "ボナベンチュラ", "アルビオン"]],
  "isetan-shinjuku-mens": ["#B08D57", "#464344", "#292628"],
  "takashimaya-shinjuku": ["#B5374F", "#fff0e2", "#603a3e"],
  "shinjuku-marui-main": ["#E2472B", "#f8f5f0", "#252222"],
  "shinjuku-marui-annex": ["#E2472B", "#f8f5f0", "#252222"],
  "lumine-1-shinjuku": ["#3C8DBC", "#dddfe4", "#4b5962"],
  "lumine-2-shinjuku": ["#2F9C95", "#dddfe4", "#405954"],
  "lumine-est-shinjuku": ["#F0705A", "#fffaf3", "#563935", "arcade", ["LILY BROWN"]],
  "newoman-shinjuku": ["#C9A227", "#fff5de", "#826044"],
  "seibu-ikebukuro": ["#1E4FA3", "#e6ddcd", "#443c36"],
  "tobu-ikebukuro": ["#7A2E3A", "#e6ddcd", "#513039"],
  "sunshine-city-alpa": ["#F2B400", "#fff0cd", "#694b36", "concourse"],
  "sunshine-city-world-import-mart": ["#1AA5C8", "#e0e7e9", "#435261", "attractions"],
  "sunshine-city-60": ["#2D3A8C", "#5b5551", "#362e30", "observatory"],
  "odakyu-shinjuku": ["#70548D", "#e6ddcd", "#4c3b54"],
  "keio-shinjuku": ["#A33C75", "#e6ddcd", "#55364a"],
  "lumine-ikebukuro": ["#4E7240", "#e0e4da", "#44533b"],
  "esola-ikebukuro": ["#A75531", "#f1ded0", "#533a32"],
  "ikebukuro-parco": ["#387675", "#e5e3da", "#3d514f"],
  "ikebukuro-pparco": ["#675898", "#e6e1ea", "#49405d"],
};

const showcaseGoods: Record<string, readonly [string, string, string]> = {
  デメル: ["#633b2b", "#875238", "#a36c4d"],
  ドンク: ["#b96d27", "#d69643", "#ebb760"],
  花一会: ["#567148", "#769454", "#a5b474"],
  "ピエール・エルメ・パリ": ["#974964", "#c16a87", "#de99ad"],
};
const goodsFamilies = [
  showcaseGoods.デメル!, showcaseGoods.ドンク!, showcaseGoods.花一会!, showcaseGoods["ピエール・エルメ・パリ"]!,
  ["#79536e", "#a57398", "#c59aba"],
  ["#89514c", "#bb7464", "#d99d84"],
] as const;

export function retailStyle(id: string): Style {
  return styles[id] ?? ["#1F5D4A", "#f4e6ce", "#4d3930"];
}

export function fasciaHeight(clear: number, showcase = false, fragrance = false) {
  return fragrance ? 0.76 : Math.min(showcase ? 2.25 : 2.3, clear - 0.55);
}

export function buildFrontageDisplay(
  THREE: typeof T, style: Style, floor: DepatoLayout["floors"][number], y: number, clear: number, width: number,
  bays: ReturnType<typeof depatoFrontages>["counters"], phone = false,
) {
  const [accent, counter, trim, signature] = style;
  const illustrated = floor.level === "1F" ? signature : undefined;
  const boxes: { x: number; y: number; z: number; w: number; h: number; d: number; color: string }[] = [];
  const goods = ["#e59542", "#c45a68", "#86a556", "#dab070", "#906f9b", "#579baf"];
  const fasciaY = fasciaHeight(clear);
  const span = width - 0.16;
  const fasciaSpan = Math.min(1.8, span);
  bays.forEach(({ x, z, facing, listing, showcaseWidth, dressed, kind }, i) => {
    const box = (dx: number, dy: number, dz: number, w: number, h: number, d: number, color: string) =>
      boxes.push({ x: x + facing * dx, y: y + dy, z: z + dz, w, h, d, color });
    if (kind) {
      const fragrance = kind === "fragrance";
      const signY = fasciaHeight(clear, true, fragrance);
      const ivory = "#faf0df", brass = "#987956", plinth = "#c1ac91";
      box(-0.02, signY, 0, 0.98, 0.29, span, ivory);
      box(-0.02, signY + 0.139, 0, 0.986, 0.018, span + 0.006, trim);
      if (fragrance) {
        box(-0.02, 0.31, 0, 0.93, 0.62, span, ivory);
        box(-0.02, 0.077, 0, 0.95, 0.154, span, plinth);
        box(-0.02, 0.915, 0, 1.03, 0.04, span, "#fff9ed");
        box(-0.04, 0.989, 0, 0.78, 0.11, span * 0.87, plinth);
        for (const dz of [-1.18, 0.15, 1.12]) {
          box(-0.24, 1.35, dz, 0.07, 0.62, 0.53, brass);
          box(-0.196, 1.35, dz, 0.025, 0.54, 0.45, "#cadbdc");
        }
        const bottles = phone ? 6 : 9;
        const tones = ["#c19054", "#426460", "#b5756a", "#c1a57c"];
        for (let j = 0; j < bottles; j++) {
          const dz = (j / (bottles - 1) - 0.5) * span * 0.77;
          const tall = j % 2 === 0;
          const h = tall ? 0.21 : 0.14, w = tall ? 0.13 : 0.19;
          box(0.21, 1.044 + h / 2, dz, 0.15, h, w, tones[(i + j) % tones.length]!);
          box(0.21, 1.063 + h, dz, 0.083, 0.038, 0.081, "#49413b");
        }
      } else {
        box(-0.34, 0.12, 0, 0.42, 0.24, span, plinth);
        box(-0.5, 1.09, 0, 0.08, 1.74, span, ivory);
        for (const side of [-1, 1]) {
          box(-0.39, 1.06, side * (span / 2 - 0.075), 0.18, 2.12, 0.15, brass);
        }
        box(-0.24, 1.78, -0.68, 0.05, 0.036, 1.94, trim);
        for (const [j, dz] of [-1.38, -0.91, -0.44, 0.03].entries()) {
          const color = ["#535c56", "#8c635e", "#a88666", "#646779"][(i + j) % 4]!;
          box(-0.24, 1.35, dz, 0.055, 0.71, 0.23, color);
          box(-0.24, 1.57, dz, 0.055, 0.23, 0.4, color);
        }
        box(-0.27, 1.0, 1.04, 0.41, 0.045, 1.17, plinth);
        for (const dz of [0.81, 1.27]) {
          box(-0.24, 1.15, dz, 0.22, 0.24, 0.31, "#624740");
          box(-0.24, 1.29, dz, 0.14, 0.045, 0.17, brass);
        }
      }
      return;
    }
    if (dressed) {
      const caseSpan = (showcaseWidth ?? width) - 0.16, signY = fasciaHeight(clear, true);
      const tenant = listing === undefined ? undefined : floor.tenants[listing]!;
      const family = goodsFamilies[(listing ?? i) % goodsFamilies.length]!;
      const tones = tenant ? showcaseGoods[tenant.ja] ?? family : family;
      const base = phone ? 0.57 : 0.55;
      box(0, base / 2, 0, 1.04, base, caseSpan, "#f4e6cf");
      if (!phone) {
        box(0, 0.56, 0, 1.04, 0.02, caseSpan, "#ffdf9a");
        box(0.51, 0.93, 0, 0.024, 0.02, caseSpan, "#ead8ba");
      }
      box(-0.02, signY, 0, 0.98, 0.29, caseSpan, "#f7eddb");
      box(-0.02, signY - 0.144, 0, 0.96, 0.012, caseSpan - 0.02, "#ffedc2");
      box(-0.02, signY + 0.139, 0, 0.986, 0.018, caseSpan + 0.006, trim);
      for (const side of [-1, 1]) {
        if (!phone) box(0, 0.93, side * (caseSpan / 2 - 0.01), 1.04, 0.02, 0.02, "#ead8ba");
        box(-0.47, (signY - 0.145 + 0.93) / 2, side * (caseSpan / 2 - 0.06),
          0.06, signY - 0.145 - 0.93, 0.06, "#d6bd9b");
      }
      box(-0.22, 0.64, 0, 0.56, 0.14, caseSpan - 0.06, "#ffda9d");
      box(-0.48, 0.815, 0, 0.05, 0.21, caseSpan - 0.06, "#fff2c2");
      box(0.066, 0.699, 0, 0.014, 0.032, caseSpan - 0.06, "#fff5d4");
      const items = phone ? 4 : 14;
      for (const [dx, shelfY] of [[0.29, 0.57], [-0.16, 0.71]] as const) {
        for (let j = 0; j < items; j++) {
          const h = 0.09 + (j % 3) * 0.015;
          box(dx, shelfY + h / 2, (j - (items - 1) / 2) * caseSpan / (items + 1), 0.16, h, 0.17, tones[j % tones.length]!);
        }
      }
      return;
    }
    const tenant = listing === undefined ? undefined : floor.tenants[listing];
    const category = `${tenant?.category ?? ""} ${tenant?.zone_text ?? ""} ${floor.category}`;
    const food = /food|sweets|食品|菓子|弁当|惣菜|青果|和洋酒|生鮮/i.test(category);
    const dining = !food && /restaurants|レストラン|飲食/i.test(category);
    const fashion = !food && !dining && illustrated !== "cosmetics" &&
      (illustrated === "arcade" || /apparel|fashion|boutique|服|ファッション|アパレル|婦人雑貨/i.test(category));
    box(0, 0.45, 0, 1.04, 0.9, span, counter);
    box(0, 0.925, 0, 1.08, 0.05, span, trim);
    box(0.526, 0.47, 0, 0.022, 0.49, Math.min(1.72, span * 0.79), food ? goods[i % goods.length]! : accent);
    box(0.43, fasciaY, 0, 0.08, 0.46, fasciaSpan, illustrated === "arcade" ? accent : trim);
    const column = Math.min(span / 2 - 0.07, fasciaSpan / 2);
    for (const dz of [-column, column]) {
      box(0.43, (0.95 + fasciaY) / 2, dz, 0.06, fasciaY - 0.95, 0.045, trim);
    }
    if (food) {
      box(-0.43, 1.44, 0, 0.05, 0.72, fasciaSpan * 0.83, "#ffe2af");
      box(0.07, 1.018, -span * 0.23, 0.35, 0.14, fasciaSpan * 0.31, goods[(i + 1) % goods.length]!);
      box(-0.11, 1.07, span * 0.19, 0.4, 0.24, fasciaSpan * 0.36, goods[(i + 2) % goods.length]!);
    } else if (dining) {
      box(-0.43, fasciaY / 2, 0, 0.07, fasciaY, fasciaSpan, trim);
      box(-0.38, 1.12, -span * 0.15, 0.04, 1.9, 0.58, "#e6bc88");
      box(0.27, 1.16, span * 0.27, 0.045, 0.34, 0.27, "#f3eadf");
    } else if (fashion) {
      box(-0.42, 1.57, 0, 0.05, 1.16, fasciaSpan * 0.87, "#fdf0da");
      box(0.14, 1.81, 0, 0.06, 0.04, fasciaSpan * 0.88, trim);
      for (const side of [-1, 1]) box(0.13, 1.55, side * fasciaSpan * 0.2, 0.045, 0.49, 0.27, goods[(i + side + goods.length) % goods.length]!);
      if (illustrated === "arcade" && width === 4) {
        const portal = i % 2 === 0 ? 3 : 6;
        box(-0.37, 2.53, 0, 0.14, 0.14, portal, accent);
        for (const side of [-1, 1]) box(-0.37, 1.3, side * (portal / 2 - 0.07), 0.14, 2.6, 0.14, counter);
      }
    } else {
      box(-0.44, 1.47, 0, 0.05, 0.88, fasciaSpan * 0.75, illustrated === "concourse" ? "#c4e1da" : "#e2f4ef");
      box(-0.405, 1.48, 0, 0.026, 0.62, fasciaSpan * 0.47, "#a1b9bd");
      box(0.14, 1.06, -span * 0.19, 0.19, 0.22, 0.19, goods[i % goods.length]!);
      box(0.16, 1.02, span * 0.17, 0.27, 0.14, 0.27, "#d5a977");
    }
  });
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const normal = geometry.getAttribute("normal");
  const shade = Array.from({ length: normal.count }, (_, i) => {
    const value = normal.getY(i) > 0 ? 1 : normal.getZ(i) !== 0 ? 0.72 : 0.88;
    return [value, value, value];
  }).flat();
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(shade, 3));
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
  const mesh = new THREE.InstancedMesh(geometry, material, boxes.length);
  const matrix = new THREE.Matrix4(), color = new THREE.Color();
  boxes.forEach(({ x, y, z, w, h, d, color: hex }, i) => {
    mesh.setMatrixAt(i, matrix.makeScale(w, h, d).setPosition(x, y, z));
    mesh.setColorAt(i, color.set(hex));
  });
  mesh.computeBoundingSphere();
  return mesh;
}
