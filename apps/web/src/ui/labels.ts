import type { Poi, StationBundle } from "@gteki/schema";
import { pick, type Lang, type Strings } from "../i18n.ts";

/**
 * An exit reached at the foot of its stairs (its connector is a `stair_end`): the label says so, because the
 * street level is above the connector. Only the connector kind the data records is used.
 */
function isStairFoot(bundle: StationBundle, poi: Poi): boolean {
  return poi.category === "exit" && poi.connectorNodeIds.some((id) => bundle.nodes.find((n) => n.id === id)?.kind === "stair_end");
}

const poiPartsEn: Record<string, string> = {
  出口: "Exit",
  改札: "Ticket gate",
  エレベーター: "Elevator",
  トイレ: "Restroom",
  地上: "street level",
  北側: "north",
  北西側: "northwest",
  南側: "south",
  南東側: "southeast",
  階段に隣接: "next to stairs",
  "通路/コンコースに隣接": "next to passage/concourse",
  エレベーターに隣接: "next to elevator",
  階段とエスカレーターに隣接: "next to stairs and escalator",
  屋根あり: "covered",
  女性: "women",
  男性: "men",
  男女共用: "unisex",
  中央通路: "Central passage",
  北通路: "North passage",
  南通路: "South passage",
  "東口（地下）": "East exit (underground)",
  "西口（地下）": "West exit (underground)",
  "西口（南）（地下）": "West exit (south, underground)",
  "JR 中央1改札": "JR Central Gate 1",
  "JR 中央2改札": "JR Central Gate 2",
  "JR 南改札": "JR South Gate",
  "東武東上線 中央2改札": "Tobu Tojo Line Central Gate 2",
  "東武百貨店　池袋店": "Tobu Department Store, Ikebukuro",
  ルミネ池袋: "Lumine Ikebukuro",
  池袋ショッピングパーク: "Ikebukuro Shopping Park",
  エソラ池袋: "Esola Ikebukuro",
  池袋パルコ: "Ikebukuro Parco",
  西武池袋本店: "Seibu Ikebukuro Main Store",
};

function englishPoiName(bundle: StationBundle, poi: Poi): string {
  const en = poi.names.find((name) => name.lang === "en");
  if (en) return en.text;
  const name = pick(poi.names, "ja");
  const stationJa = bundle.station.names.find((entry) => entry.lang === "ja")?.text;
  const stationEn = bundle.station.names.find((entry) => entry.lang === "en")?.text;
  if (poi.category === "platform" && stationEn && name === `${stationJa}ホーム`) {
    return `${stationEn} platform`;
  }
  const numberedExit = /^([0-9A-Z-]+)番?出口$/u.exec(name);
  if (numberedExit) return `Exit ${numberedExit[1]}`;
  const composed = /^(出口|改札|エレベーター|トイレ)（(.+)）$/u.exec(name);
  if (!composed) return poiPartsEn[name] ?? name;
  const parts = composed[2]!.split(/・|）（/u).map((part) => {
    const basement = /^地下(\d+)階$/u.exec(part);
    if (basement) return `B${basement[1]}`;
    return /^[B\d]\d*F?$/u.test(part) ? part : poiPartsEn[part];
  });
  return parts.every(Boolean) ? `${poiPartsEn[composed[1]!]} (${parts.join(", ")})` : name;
}

/** A POI's label, with the stair-foot fact for such an exit (#203 B11). */
export function poiLabel(bundle: StationBundle, poi: Poi, lang: Lang, t: Strings): string {
  const name = (lang === "en" ? englishPoiName(bundle, poi) : pick(poi.names, lang)) || t.unnamedPoint;
  return isStairFoot(bundle, poi) ? t.stairFootLabel(name) : name;
}

/**
 * A node's label: the POI reached from it, else a generic localized one. A raw graph id (`c_e1`) is never a
 * label — it names nothing a traveller could recognise (#203 B11).
 */
export function nodeLabel(bundle: StationBundle, nodeId: string, lang: Lang, t: Strings): string {
  const poi = bundle.pois.find((p) => p.connectorNodeIds.includes(nodeId));
  return poi ? poiLabel(bundle, poi, lang, t) : t.unnamedPoint;
}
