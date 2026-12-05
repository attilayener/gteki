// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
export type HeroCatId = "ginger-tabby" | "silver-tabby" | "tokyo-calico";

export interface HeroCatProfile {
  readonly id: HeroCatId;
  readonly queryAlias: "ginger" | "silver" | "calico";
  readonly displayName: Readonly<Record<"ja" | "en" | "zh-TW", string>>;
  readonly palette: {
    readonly coat: string;
    readonly markings: readonly string[];
    readonly collar: string;
  };
  readonly assets: {
    /** When null, use fallbackGlbPath as the model URL. */
    readonly modelGlbPath: string | null;
    readonly fallbackGlbPath: string;
  };
}

const SHIPPED_CAT_GLB = "/avatars/cat.glb";
const SELECTED_CAT_KEY = "gteki.selectedHeroCat";

export const HERO_CAT_ROSTER = [
  {
    id: "ginger-tabby",
    queryAlias: "ginger",
    displayName: { ja: "白足の茶トラ", en: "Ginger Tabby with White Socks", "zh-TW": "白襪橘虎斑" },
    palette: { coat: "#D68A45", markings: ["#A7542C", "#FFF4DF"], collar: "#457B68" },
    assets: { modelGlbPath: null, fallbackGlbPath: SHIPPED_CAT_GLB },
  },
  {
    id: "silver-tabby",
    queryAlias: "silver",
    displayName: { ja: "まんまるサバトラ", en: "Round Silver Tabby", "zh-TW": "圓臉銀虎斑" },
    palette: { coat: "#BFC3C9", markings: ["#545A65"], collar: "#5078A7" },
    assets: { modelGlbPath: null, fallbackGlbPath: SHIPPED_CAT_GLB },
  },
  {
    id: "tokyo-calico",
    queryAlias: "calico",
    displayName: { ja: "東京三毛猫", en: "Tokyo Calico", "zh-TW": "東京三花貓" },
    palette: { coat: "#F6E9D5", markings: ["#C67B46", "#3D383A"], collar: "#A95164" },
    assets: { modelGlbPath: null, fallbackGlbPath: SHIPPED_CAT_GLB },
  },
] as const satisfies readonly HeroCatProfile[];

const DEFAULT_CAT_ID = HERO_CAT_ROSTER[0].id;

export function resolveSelectedCatId(params: URLSearchParams): HeroCatId {
  const alias = params.get("cat");
  const requested = HERO_CAT_ROSTER.find((cat) => cat.queryAlias === alias);
  if (requested) return requested.id;

  try {
    const savedId = globalThis.window?.localStorage.getItem(SELECTED_CAT_KEY);
    return HERO_CAT_ROSTER.find((cat) => cat.id === savedId)?.id ?? DEFAULT_CAT_ID;
  } catch {
    return DEFAULT_CAT_ID;
  }
}

export function persistSelectedCatId(id: HeroCatId): void {
  try {
    globalThis.window?.localStorage.setItem(SELECTED_CAT_KEY, id);
  } catch {
    // The current selection still works when the browser denies storage.
  }
}

export interface CatCameoSpot {
  readonly catId: HeroCatId;
  readonly stationId: string;
  readonly spotId: "bench-side" | "quiet-corner";
}

export function getStationCameoCats(selectedCatId: HeroCatId, stationId: string): CatCameoSpot[] {
  return HERO_CAT_ROSTER
    .filter((cat) => cat.id !== selectedCatId)
    .map<CatCameoSpot>((cat, index) => ({
      catId: cat.id,
      stationId,
      spotId: index === 0 ? "bench-side" : "quiet-corner",
    }));
}
