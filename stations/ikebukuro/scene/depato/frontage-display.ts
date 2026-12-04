// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import type * as T from "three";
import { retailShell, type depatoFrontages, type DepatoLayout, type PlanPoint } from "./layout.ts";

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

const goodsFamilies = [
  ["#633b2b", "#875238", "#a36c4d"],
  ["#b96d27", "#d69643", "#ebb760"],
  ["#567148", "#769454", "#a5b474"],
  ["#974964", "#c16a87", "#de99ad"],
  ["#79536e", "#a57398", "#c59aba"],
  ["#89514c", "#bb7464", "#d99d84"],
] as const;

export function retailStyle(id: string): Style {
  return styles[id] ?? ["#1F5D4A", "#f4e6ce", "#4d3930"];
}

export function fasciaHeight(clear: number, showcase = false, fragrance = false) {
  return fragrance ? 1.88 : Math.min(showcase ? 2.25 : 2.3, clear - 0.55);
}

export function buildFrontageDisplay(
  THREE: typeof T, style: Style, floor: DepatoLayout["floors"][number], y: number, clear: number, width: number,
  bays: ReturnType<typeof depatoFrontages>["counters"], phone = false, palette?: DepatoLayout["input"]["palette"],
  parcoMain = false, tables: PlanPoint[] = [], racks: PlanPoint[] = [], figures: PlanPoint[] = [], lumine = false, seating: PlanPoint[] = [],
  menuPanels = false,
) {
  const [legacyAccent, legacyCounter, legacyTrim, signature] = style;
  const trim = palette?.accent ?? legacyTrim;
  const wall = palette && retailShell.wall;
  const accent = palette?.accent ?? legacyAccent, counter = wall ?? legacyCounter;
  const illustrated = floor.level === "1F" ? signature : undefined;
  const boxes: { x: number; y: number; z: number; w: number; h: number; d: number; color: string; brightness: number; tilt: number; yaw?: number }[] = [];
  const goods = ["#e59542", "#c45a68", "#86a556", "#dab070", "#906f9b", "#579baf"];
  const fasciaY = fasciaHeight(clear);
  const placeBox = (x: number, z: number, facing = 1) =>
    (dx: number, dy: number, dz: number, w: number, h: number, d: number, color: string, brightness = 1, tilt = 0, yaw?: number) =>
      boxes.push({ x: x + facing * dx, y: y + dy, z: z + dz, w, h, d, color, brightness, tilt, yaw });
  const apparelVariant = (tenant: string) => {
    let hash = 0;
    // Stable by sourced name, independent of roster position.
    for (const letter of tenant) hash = (Math.imul(hash, 31) + letter.codePointAt(0)!) >>> 0;
    return hash % 3;
  };
  const apparel = (
    box: ReturnType<typeof placeBox>, dx: number, span: number, variant: number, caseTones?: (typeof bays)[number]["goods"],
  ) => {
    const spread = Math.min(1, span / 3);
    switch (variant) {
      case 0: {
        box(dx, 1.79, 0, 0.045, 0.034, 2.5 * spread, trim);
        for (const side of [-1, 1]) box(dx, 0.89, side * 1.22 * spread, 0.045, 1.78, 0.045, trim);
        const tones = caseTones ?? ["#efb9cf", "#bdbde7", "#b9ddcf"];
        for (const [j, [dz, skirt]] of ([[-0.78, 0.59], [0, 0], [0.78, 0.67]] as const).entries()) {
          const color = tones[j]!;
          box(dx, 1.53, dz * spread, 0.10, 0.27, 0.32 * spread, color);
          box(dx, 1.34, dz * spread, 0.10, 0.16, 0.23 * spread, color);
          for (const side of [-1, 1]) {
            box(dx, 1.48, (dz + side * 0.18) * spread, 0.085, skirt ? 0.15 : 0.32, 0.12 * spread, color, 1, -side * 0.44);
            if (skirt) box(dx, 1.22 - skirt / 2, (dz + side * 0.11) * spread, 0.10, skirt, 0.27 * spread, color, 1, -side * 0.20);
          }
          if (skirt) box(dx, 1.22 - skirt / 2, dz * spread, 0.10, skirt, 0.29 * spread, color);
        }
        break;
      }
      case 1: {
        box(dx, 0.86, 0, 1.04, 0.09, 2.34 * spread, caseTones ? "#b7b2ad" : trim);
        for (const side of [-1, 1]) box(dx, 0.42, side * 0.97 * spread, 0.78, 0.84, 0.07, caseTones ? "#b7b2ad" : trim);
        if (caseTones) box(dx - 0.24, 1.015, 0, 0.44, 0.22, 2.24 * spread, "#b7b2ad");
        for (const [j, color] of (caseTones ?? ["#344568", "#537ca6", "#7692b9"]).entries()) {
          const dz = (j - 1) * 0.74;
          for (const [row, rise] of caseTones ? [[-0.24, 0.22], [0.22, 0]] as const : [[0, 0]] as const) {
            for (let layer = 0; layer < 3; layer++) {
              box(dx + row + layer * 0.025, 0.945 + rise + layer * 0.083, dz * spread, (caseTones ? 0.4 : 0.67) - layer * 0.07, 0.08, (0.57 - layer * 0.05) * spread, color, 0.78 + layer * 0.14);
            }
          }
        }
        break;
      }
      case 2: {
        const dz = 0.48 * spread;
        const [jacket, sleeve, trousers] = caseTones ?? ["#b85a36", "#ce744c", "#65423a"] as const;
        box(dx, 0.055, dz, 0.93, 0.11, 1.02 * spread, trim);
        box(dx, 1.57, dz, 0.23, 0.24, 0.21, "#e9ded3");
        box(dx, 1.26, dz, 0.33, 0.31, 0.42, jacket);
        box(dx, 1.04, dz, 0.30, 0.14, 0.28, jacket);
        box(dx, 0.92, dz, 0.32, 0.13, 0.37, jacket);
        for (const side of [-1, 1]) {
          box(dx, 1.12, dz + side * 0.25, 0.24, 0.47, 0.12, sleeve, 1, -side * 0.19);
          box(dx, 0.49, dz + side * 0.105, 0.25, 0.76, 0.17, trousers);
        }
        break;
      }
    }
  };
  bays.forEach(({ x, z, facing, listing, showcaseWidth, dressed, kind, display, goods: caseTones }, i) => {
    const span = (showcaseWidth ?? width) - 0.16;
    const fasciaSpan = Math.min(palette ? 3.35 : 1.8, span);
    const fasciaDepth = palette ? 0.52 : 0.31;
    const box = placeBox(x, z, facing);
    const bag = (dx: number, dy: number, dz: number, color: string, handle: string) => {
      box(dx, dy, dz, 0.22, 0.24, 0.31, color);
      for (const side of [-1, 1]) box(dx + 0.03, dy + 0.15, dz + side * 0.068, 0.04, 0.09, 0.025, handle);
      box(dx + 0.03, dy + 0.195, dz, 0.04, 0.025, 0.15, handle);
    };
    const tenant = listing === undefined ? undefined : floor.tenants[listing];
    const tenantCategory = tenant?.category ?? "";
    if (kind) {
      const ivory = wall ?? "#e5d7bd", brass = palette?.accent ?? "#a98c68";
      const lit = wall ?? "#fffaf0", band = palette?.band ?? lit, panelBrightness = palette ? 1 : 1.1;
      if (kind === "fragrance") {
        box(0, 0.045, 0, 0.84, 0.09, span - 0.14, palette?.accent ?? "#82715d");
        box(0, 0.395, 0, 1, 0.61, span, ivory);
        box(0, 0.715, 0, 1.08, 0.03, span, brass);
        box(0.51, 1.075, 0, 0.03, 0.026, span, brass);
        for (const dz of [-span / 2 + 0.015, span / 2 - 0.015]) {
          box(0, 1.075, dz, 1.04, 0.026, 0.03, brass);
          box(0.51, 0.905, dz, 0.03, 0.315, 0.03, brass);
        }
        // A lit back with a short return at the far end faces visitors coming from the landing.
        box(-0.47, 1.465, 0, 0.12, 1.47, span, palette ? ivory : brass);
        box(-0.401, 1.59, 0, 0.02, 1.15, span - 0.14, lit, panelBrightness);
        box(0.03, 1.465, span / 2 - 0.09, 0.88, 1.47, 0.16, palette ? ivory : brass);
        if (palette) box(0.47, 1.465, span / 2 - 0.09, 0.10, 1.47, 0.16, brass);
        box(0.03, 1.59, span / 2 - 0.178, 0.83, 1.15, 0.02, lit, panelBrightness);
        const bottles = phone ? 6 : 9;
        const tones = (lumine && caseTones) || ["#ad7748", "#406567", "#934e49", "#bda46c"];
        for (let j = 0; j < bottles; j++) {
          const dz = (j / (bottles - 1) - 0.5) * span * 0.83;
          const tall = j % 2 === 0;
          const h = tall ? 0.21 : 0.14, w = tall ? 0.13 : 0.19;
          box(0.18, 0.73 + h / 2, dz, 0.15, h, w, tones[(i + j) % tones.length]!);
          box(0.18, 0.749 + h, dz, 0.083, 0.038, 0.081, "#49413b");
        }
      } else {
        const signY = fasciaHeight(clear, true);
        box(-1.49, 1.17, 0, 0.16, 2.34, span - 0.22, wall ?? "#eed7ad");
        for (const side of [-1, 1]) {
          const dz = side * (span / 2 - 0.055);
          box(-0.54, 1.17, dz, palette ? 1.86 : 1.94, 2.34, 0.11, wall ?? "#b9a186");
          box(palette ? 0.44 : 0.39, 1.17, dz, palette ? 0.10 : 0.20, 2.34, 0.11, brass);
        }
        const arrivalFascia = lumine && tenant!.en === "IL BISONTE";
        box(0.34, signY, 0, 0.28, fasciaDepth, span, arrivalFascia ? ivory : band, panelBrightness);
        box(-0.06, signY - fasciaDepth / 2 - 0.009, 0, 0.65, 0.018, span - 0.22, lit);
        if (arrivalFascia) {
          box(-0.92, signY, -span / 2 - 0.23, 0.12, 0.07, 0.48, ivory);
          box(-0.92, signY, -span / 2 - 0.52, 1.58, 0.31, 0.08, band, 1, 0, -3 * Math.PI / 4);
        } else if (!lumine) {
          box(-0.63, signY, -span / 2 + 0.06, 1.62, fasciaDepth, 0.12, band, panelBrightness);
        }
        if (kind === "boutique" && palette) {
          apparel(box, lumine ? -0.18 : -0.58, span, lumine ? 0 : apparelVariant(tenant!.ja), caseTones);
        } else if (kind === "boutique") {
          box(-0.58, 1.79, -0.29, 0.045, 0.034, 2.19, trim);
          for (const [dz, length, color] of [[-0.98, 1.0, "#312e2b"], [-0.29, 0.83, "#a7784e"], [0.41, 0.94, "#fff4e1"]] as const) {
            box(-0.58, 1.69 - length / 2, dz, 0.10, length, 0.34, color);
            box(-0.58, 1.64, dz, 0.10, 0.12, 0.49, color);
            for (const side of [-1, 1]) box(-0.59, 1.43, dz + side * 0.218, 0.085, 0.42, 0.095, color);
          }
          box(-1.04, 0.84, 1.28, 0.75, 0.065, 0.97, brass);
          for (const dz of [1.08, 1.52]) bag(-0.92, 0.99, dz, "#654738", brass);
        } else if (caseTones && /^Shoes(?:／|$)/u.test(tenantCategory)) {
          const boots = tenant?.en === "RED WING SHOE STORE";
          const staggered = tenant?.en === "atmos pink";
          for (const [j, tone] of caseTones.entries()) {
            const dz = (j - 1) * 1.03;
            for (const shelf of [0.43, 0.99, 1.55].map(height => height + (staggered ? j * 0.07 : 0))) {
              box(-0.91, shelf, dz, 0.84, 0.07, 1.06, "#b7b2ad");
              for (const offset of [-0.32, 0, 0.32]) {
                const z = dz + offset;
                box(-0.83, shelf + 0.075, z, 0.58, 0.08, 0.25, "#e7dfcb");
                box(-0.81, shelf + 0.15, z, 0.53, 0.14, 0.24, tone);
                box(-1.01, shelf + (boots ? 0.28 : 0.19), z, 0.19, boots ? 0.33 : 0.14, 0.24, tone);
              }
            }
          }
        } else if (caseTones && /^(Jewelry|ジュエリー・アクセサリー|時計)$/u.test(tenantCategory)) {
          const caseSpan = span - 0.5;
          box(-0.44, 0.27, 0, 1.18, 0.54, caseSpan, ivory);
          box(-0.44, 0.54, 0, 1.18, 0.025, caseSpan, "#b7b2ad");
          box(0.15, 0.94, 0, 0.032, 0.026, caseSpan, "#b7b2ad");
          for (const side of [-1, 1]) {
            const dz = side * (caseSpan / 2 - 0.02);
            box(-0.44, 0.94, dz, 1.18, 0.026, 0.036, "#b7b2ad");
            box(0.15, 0.745, dz, 0.036, 0.39, 0.036, "#b7b2ad");
          }
          for (const [j, tone] of caseTones.entries()) {
            const dz = (j - 1) * 0.97;
            if (tenantCategory === "時計") {
              box(-0.44, 0.585, dz, 0.57, 0.07, 0.74, "#454049");
              for (const offset of [-0.23, 0, 0.23]) {
                box(-0.45, 0.645, dz + offset, 0.35, 0.065, 0.10, tone);
                box(-0.45, 0.688, dz + offset, 0.14, 0.04, 0.14, "#ddd6c8");
              }
              continue;
            }
            box(-0.69, 0.58, dz, 0.34, 0.06, 0.68, "#26252b");
            box(-0.70, 0.745, dz, 0.11, 0.27, 0.39, "#26252b");
            box(-0.63, 0.655, dz, 0.035, 0.035, 0.24, tone);
            for (const side of [-1, 1]) box(-0.63, 0.745, dz + side * 0.115, 0.035, 0.19, 0.04, tone, 1, side * 0.25);
            box(-0.12, 0.62, dz, 0.52, 0.13, 0.78, "#26252b");
            for (const offset of [-0.24, 0, 0.24]) box(-0.03, 0.725, dz + offset, 0.12, 0.08, 0.12, tone);
          }
        } else if (caseTones && tenantCategory === "フラワー") {
          for (const [row, shelf] of [0.43, 0.89].entries()) {
            box(-0.94 + row * 0.55, shelf, 0, 0.55, 0.06, span - 0.45, "#b7b2ad");
            for (let slot = 0; slot < 6; slot++) {
              const dx = -0.94 + row * 0.55, dz = (slot - 2.5) * 0.49;
              const stem = 0.26 + (slot % 3) * 0.08;
              box(dx, shelf + 0.125, dz, 0.27, 0.19, 0.29, "#cdc3b2");
              for (const side of [-1, 1]) {
                box(dx, shelf + stem / 2 + 0.19, dz + side * 0.046, 0.025, stem, 0.025, "#788760", 1, side * 0.23);
                box(dx, shelf + stem + 0.18, dz + side * 0.08, 0.14, 0.11, 0.14, caseTones[(slot + row) % 3]!);
              }
            }
          }
        } else if (caseTones && tenantCategory === "Toy／Japanese POP culture goods") {
          for (const shelf of [0.45, 1.01, 1.57]) {
            box(-0.89, shelf, 0, 0.92, 0.07, span - 0.35, "#b7b2ad");
            for (let slot = 0; slot < 9; slot++) {
              const dz = (slot - 4) * 0.35;
              const spine = shelf === 0.45;
              const w = spine ? 0.11 : 0.26, h = slot % 2 ? 0.24 : 0.32;
              box(-0.81, shelf + 0.035 + h / 2, dz, 0.32, h, w, caseTones[slot % caseTones.length]!);
              if (!spine) box(-0.644, shelf + 0.035 + h / 2, dz, 0.02, h * 0.63, w * 0.7, "#ebe8e0");
            }
          }
        } else {
          for (const shelf of [0.62, 1.26]) {
            box(-0.94, shelf, 0, 0.7, 0.065, span - 0.5, brass);
            for (const [dz, color] of [[-1.05, "#654738"], [0, "#68536c"], [1.05, "#aa7953"]] as const) {
              bag(-0.86, shelf + 0.1525, dz, color, brass);
            }
          }
        }
      }
      return;
    }
    if (dressed) {
      const caseSpan = span, signY = fasciaHeight(clear, true);
      const tones = caseTones ?? goodsFamilies[(listing ?? i) % goodsFamilies.length]!;
      const base = phone ? 0.57 : 0.55;
      box(0, base / 2, 0, 1.04, base, caseSpan, wall ?? "#f4e6cf");
      if (palette) {
        const canopyDepth = lumine ? 0.28 : fasciaDepth;
        box(0, 0.034, 0, 1.05, 0.068, caseSpan, trim);
        box(0, 0.57, 0, 1.04, 0.035, caseSpan, trim);
        box(0.51, 0.93, 0, 0.024, 0.025, caseSpan, trim);
        box(-0.02, signY, 0, 0.98, canopyDepth, caseSpan, palette.band);
        box(-0.02, signY + canopyDepth / 2, 0, 0.986, 0.018, caseSpan, trim);
        for (const side of [-1, 1]) {
          const edge = side * (caseSpan / 2 - 0.04);
          const top = signY - canopyDepth / 2;
          box(-0.47, top / 2 + 0.29, edge, 0.06, top - 0.58, 0.06, trim);
          box(0, 0.93, edge, 1.04, 0.025, 0.03, trim);
          box(0.51, 0.75, edge, 0.024, 0.35, 0.03, trim);
        }
        const apples = tenantCategory === "Japanese Candied apple";
        const coffee = tenantCategory === "カフェ" || menuPanels && display === "dining";
        const crepes = tenantCategory === "クレープリー";
        if (menuPanels) {
          box(-0.46, 1.43, 0, 0.09, 0.56, 1.1, "#afa89f");
          box(-0.411, 1.43, 0, 0.012, 0.47, 1.01, "#e7dfd2");
        }
        if (illustrated === "arcade") {
          box(-0.42, 1.45, 1.22, 0.07, 0.58, 0.95, "#d1c7bb");
          box(-0.38, 1.45, 1.22, 0.02, 0.48, 0.85, retailShell.wall);
        }
        if (lumine) {
          box(-0.46, 1.39, 1.2, 0.12, 0.57, 0.92, "#ded7cc");
          box(-0.39, 1.39, 1.2, 0.025, 0.47, 0.82, "#b5b1aa");
          box(-0.22, 0.727, 0, 0.56, 0.026, caseSpan - 0.06, "#ded7cc");
          for (const side of [-1, 1]) {
            box(-0.22, 0.654, side * (caseSpan / 2 - 0.09), 0.38, 0.12, 0.04, "#ded7cc");
          }
          const items = phone ? 8 : 11;
          for (const [dx, shelfY, height, stagger] of [[0.29, 0.59, 0.21, 0.2], [-0.17, 0.74, 0.16, -0.2]] as const) {
            for (let j = 0; j < items; j++) {
              const dz = (j - (items - 1) / 2 + stagger) * caseSpan / (items + 1);
              const tone = tones[j % tones.length]!;
              const w = caseSpan / (items + 1) * 0.78;
              if (coffee) {
                box(dx, shelfY + height / 2, dz, 0.17, height, w * 0.78, tone);
                box(dx, shelfY + height, dz, 0.19, 0.03, w * 0.86, retailShell.wall);
              } else if (crepes) {
                box(dx, shelfY + height / 2, dz, 0.10, height, w * 0.76, tone, 1, 0.22);
                box(dx, shelfY + height - 0.026, dz + 0.018, 0.12, 0.07, w, retailShell.wall, 1, 0.22);
              } else {
                box(dx, shelfY + height / 2, dz, 0.22, height, w, tone);
                box(dx, shelfY + height - 0.043, dz, 0.222, 0.024, w + 0.002, retailShell.wall);
                box(dx, shelfY + height + 0.012, dz, 0.15, 0.026, w * 0.74, tone);
              }
            }
          }
          return;
        }
        box(-0.22, 0.64, 0, 0.56, 0.14, caseSpan - 0.06, retailShell.floors[palette.floor]);
        const items = phone ? 5 : 9;
        for (const [dx, shelfY] of [[0.29, 0.59], [-0.16, 0.71]] as const) {
          for (let j = 0; j < items; j++) {
            const dz = (j - (items - 1) / 2) * caseSpan / (items + 1);
            const tone = tones[j % tones.length]!;
            if (coffee) {
              box(dx, shelfY + 0.08, dz, 0.12, 0.16, 0.13, tone);
              box(dx, shelfY + 0.166, dz, 0.14, 0.022, 0.15, retailShell.wall);
            } else if (crepes) {
              box(dx, shelfY + 0.09, dz, 0.09, 0.18, 0.10, tone, 1, 0.28);
              box(dx, shelfY + 0.17, dz + 0.022, 0.12, 0.06, 0.14, retailShell.wall, 1, 0.28);
            } else {
              box(dx, shelfY + 0.055, dz, 0.15, 0.11, 0.16, tone);
              box(dx, shelfY + 0.116, dz, 0.11, 0.024, 0.125, apples ? tone : retailShell.wall);
              box(dx, shelfY + 0.142, dz, 0.019, 0.04, 0.02, apples ? "#926c49" : tone);
            }
          }
        }
        return;
      }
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
    const category = `${tenant?.category ?? ""} ${tenant?.zone_text ?? ""} ${floor.category}`;
    const food = display === undefined ? /food|sweets|食品|菓子|弁当|惣菜|青果|和洋酒|生鮮/i.test(category) : display === "food";
    const dining = display === undefined ? !food && /restaurants|レストラン|飲食/i.test(category) : display === "dining";
    const fashion = display === undefined ? !food && !dining && illustrated !== "cosmetics" &&
      (illustrated === "arcade" || /apparel|fashion|boutique|服|ファッション|アパレル|婦人雑貨/i.test(category)) : display === "fashion";
    if (palette && fashion) {
      if (parcoMain && floor.level === "B1") box(-0.5, 0.99, 0, 0.09, 1.98, fasciaSpan, retailShell.wall);
      apparel(box, 0, span, apparelVariant(tenant!.ja), caseTones);
      box(0, fasciaY, 0, 0.08, fasciaDepth, fasciaSpan, palette.band);
      box(0, fasciaY, fasciaSpan / 2 - 0.035, 0.94, fasciaDepth, 0.07, palette.band);
      for (const side of [-1, 1]) {
        box(0, fasciaY / 2, side * (fasciaSpan / 2 - 0.035), 0.065, fasciaY, 0.07, trim);
      }
      return;
    }
    box(0, 0.45, 0, 1.04, 0.9, span, counter);
    box(0, 0.925, 0, 1.08, 0.05, span, trim);
    if (!palette || food) {
      box(0.526, 0.47, 0, 0.022, 0.49, Math.min(1.72, span * 0.79), food ? goods[i % goods.length]! : accent);
    }
    box(0.43, fasciaY, 0, 0.08, palette ? fasciaDepth : 0.46, fasciaSpan, palette?.band ?? (illustrated === "arcade" ? accent : trim));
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
    } else if (display === "accessories" || display === "beauty") {
      box(-0.42, 1.43, 0, 0.05, 0.88, fasciaSpan * 0.87, wall ?? "#fff2dc");
      for (const side of [-1, 1]) {
        const dz = side * fasciaSpan * 0.23;
        const tone = goods[(i + side + goods.length) % goods.length]!;
        if (palette && /jewelry|^accessories$/i.test(tenantCategory)) {
          box(0.09, 0.981, dz, 0.42, 0.062, 0.52, retailShell.floors[palette.floor]);
          for (const offset of [-0.13, 0, 0.13]) box(0.12, 1.045, dz + offset, 0.073, 0.065, 0.057, tone);
        } else if (palette && tenantCategory === "Women's shoes") {
          box(0.17, 0.992, dz, 0.36, 0.08, 0.13, tone);
          box(0.035, 1.054, dz, 0.09, 0.058, 0.12, trim);
        } else if (display === "accessories") bag(0.09, 1.08, dz, tone, trim);
        else {
          box(0.07, 1.06, dz, 0.13, 0.22, 0.14, tone);
          box(0.07, 1.19, dz, 0.08, 0.04, 0.08, trim);
        }
      }
    } else if (palette && /characters? goods|smart phone case|travel agency/i.test(tenantCategory)) {
      const collectibles = /characters? goods/i.test(tenantCategory);
      box(-0.42, 1.42, 0, 0.06, 0.94, fasciaSpan * 0.9, retailShell.floors[palette.floor]);
      for (const shelf of [1.01, 1.44]) {
        box(-0.20, shelf, 0, 0.44, 0.047, fasciaSpan * 0.83, trim);
        for (const position of [-0.3, -0.1, 0.1, 0.3]) {
          const j = Math.round((position + 0.3) / 0.2);
          const tone = goods[(i + j) % goods.length]!;
          const dz = position * fasciaSpan;
          box(-0.17, shelf + 0.17, dz, collectibles ? 0.27 : 0.07, 0.29, collectibles ? 0.27 : 0.17, tone);
          if (collectibles) box(-0.025, shelf + 0.17, dz, 0.024, 0.19, 0.18, retailShell.wall);
        }
      }
    } else if (display !== "neutral") {
      box(-0.44, 1.47, 0, 0.05, 0.88, fasciaSpan * 0.75, illustrated === "concourse" ? "#c4e1da" : "#e2f4ef");
      box(-0.405, 1.48, 0, 0.026, 0.62, fasciaSpan * 0.47, "#a1b9bd");
      box(0.14, 1.06, -span * 0.19, 0.19, 0.22, 0.19, goods[i % goods.length]!);
      box(0.16, 1.02, span * 0.17, 0.27, 0.14, 0.27, "#d5a977");
    }
  });
  for (const [i, [x, z]] of racks.entries()) {
    const box = placeBox(x, z);
    apparel(box, 0, 3, 0, lumine ? ["#a5adb3", "#b9a796", "#c3b9b0"] : goodsFamilies[i % goodsFamilies.length]!);
    for (const side of [-1, 1]) box(0, 0.035, side * 1.22, 0.68, 0.07, 0.06, trim);
  }
  for (const [i, [x, z]] of figures.entries()) {
    const facing = i % 2 ? -1 : 1;
    apparel(placeBox(x, z - 0.48, facing), 0, 3, 2, goodsFamilies[(i + 2) % goodsFamilies.length]!);
  }
  for (const [i, [x, z]] of tables.entries()) {
    const piece = (dy: number, dz: number, w: number, h: number, d: number, color: string, brightness = 1) =>
      boxes.push({ x, y: y + dy, z: z + dz, w, h, d, color, brightness, tilt: 0 });
    piece(0.30, 0, 0.56, 0.60, 0.83, "#d8d5d0");
    piece(0.62, 0, 0.85, 0.04, 1.25, "#99958f");
    const tones = lumine ? ["#9daab4", "#b19f91", "#c6b7a5"] :
      i === 0 ? ["#b46c81", "#819878", "#dbb897"] : ["#52749a", "#ad7f6a", "#c4a8c3"];
    for (const [j, color] of tones.entries()) for (const layer of [0, 1, 2]) {
      piece(0.665 + layer * 0.05, (j - 1) * 0.36, 0.53 - layer * 0.04, 0.05, 0.30 - layer * 0.02, color, 0.82 + layer * 0.09);
    }
  }
  for (const [x, z] of seating) {
    const box = placeBox(x, z);
    box(0, 0.70, 0, 0.65, 0.04, 0.65, "#b7a695");
    box(0, 0.34, 0, 0.08, 0.68, 0.08, "#969491");
    box(0, 0.025, 0, 0.38, 0.05, 0.38, "#969491");
    for (const side of [-1, 1]) {
      box(0, 0.43, side * 0.55, 0.37, 0.045, 0.35, "#b3a090");
      box(0, 0.64, side * 0.72, 0.37, 0.32, 0.04, "#afa59a");
      for (const dx of [-0.145, 0.145]) for (const dz of [0.41, 0.69]) {
        box(dx, 0.21, side * dz, 0.035, 0.42, 0.035, "#969491");
      }
    }
  }
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const normal = geometry.getAttribute("normal");
  const shade = Array.from({ length: normal.count }, (_, i) => {
    const value = normal.getY(i) > 0 ? 1 : normal.getZ(i) !== 0 ? 0.72 : 0.88;
    return [value, value, value];
  }).flat();
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(shade, 3));
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
  const mesh = new THREE.InstancedMesh(geometry, material, boxes.length);
  const matrix = new THREE.Matrix4(), color = new THREE.Color(), size = new THREE.Vector3();
  boxes.forEach(({ x, y, z, w, h, d, color: hex, brightness, tilt, yaw }, i) => {
    mesh.setMatrixAt(i, (yaw === undefined ? matrix.makeRotationX(tilt) : matrix.makeRotationY(yaw))
      .scale(size.set(w, h, d)).setPosition(x, y, z));
    mesh.setColorAt(i, color.set(hex).multiplyScalar(brightness));
  });
  mesh.computeBoundingSphere();
  return mesh;
}
