// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as THREE from "three";
import { parseStationFiles, type StationBundle } from "@gteki/schema";
import { createSearchIndex } from "@gteki/search";
import ikbStation from "../../../../stations/ikebukuro/gteki/station.json" with { type: "json" };
import ikbGraph from "../../../../stations/ikebukuro/gteki/graph.json" with { type: "json" };
import ikbPois from "../../../../stations/ikebukuro/gteki/pois.json" with { type: "json" };
import ikbTenants from "../../../../stations/ikebukuro/gteki/tenants.json" with { type: "json" };
import sjkStation from "../../../../stations/shinjuku/gteki/station.json" with { type: "json" };
import sjkGraph from "../../../../stations/shinjuku/gteki/graph.json" with { type: "json" };
import sjkPois from "../../../../stations/shinjuku/gteki/pois.json" with { type: "json" };
import sjkTenants from "../../../../stations/shinjuku/gteki/tenants.json" with { type: "json" };
import shinjukuPlan from "../../../../stations/shinjuku/data/plan.json" with { type: "json" };
import { buildStation } from "../../../../stations/shinjuku/scene/build.ts";
import type { Plan } from "../../../../stations/shinjuku/scene/layout.ts";
import { SceneQuery } from "../explorer/sceneQuery.ts";

vi.mock("../explorer/explorer.ts", () => ({ Explorer: class {} }));
vi.mock("../registry.ts", () => ({ listStations: vi.fn(), PRIVATE_BUILD: false, StationLoadError: class extends Error {} }));
import { openNow } from "../openNow.ts";
import { App } from "./app.ts";

type Harness = {
  s: { lang: "ja" | "en"; loaded: unknown; entry: { key: string }; search: unknown; openNow: boolean; filter: string | null };
  ui: {
    toInput: HTMLInputElement; fromInput: HTMLInputElement; toResults: HTMLElement; fromResults: HTMLElement;
    openNowFilter: HTMLInputElement;
  };
  stationReady: boolean;
  explorer: unknown;
  layout: () => void;
  layoutText: () => void;
};
function bundleOf(station: unknown, graph: unknown, pois: unknown, tenants: unknown): StationBundle {
  const result = parseStationFiles(station, graph, pois, tenants);
  if (!result.ok || !result.bundle) throw new Error(JSON.stringify(result.issues));
  return result.bundle;
}
function mount(bundle: StationBundle, key: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const a = new App(root) as unknown as Harness;
  a.s.lang = "ja";
  a.layout();
  a.s.loaded = { bundle };
  a.s.entry = { key };
  a.s.search = createSearchIndex(bundle);
  for (const name of ["releaseMascot", "mascotSay"])
    vi.spyOn(a as unknown as Record<string, () => void>, name).mockImplementation(() => {});
  const search = (query: string, which: "to" | "from" = "to") => {
    const input = which === "to" ? a.ui.toInput : a.ui.fromInput;
    input.value = query;
    input.dispatchEvent(new Event("input"));
    return [...(which === "to" ? a.ui.toResults : a.ui.fromResults).querySelectorAll<HTMLElement>("button.result")];
  };
  const toggle = (checked: boolean) => {
    a.ui.openNowFilter.checked = checked;
    a.ui.openNowFilter.dispatchEvent(new Event("change"));
  };
  return { a, root, search, toggle };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();
});

it("finds a picked Ikebukuro exit with a display suffix after refocus and an Open now change", () => {
  const bundle = bundleOf(ikbStation, ikbGraph, ikbPois, ikbTenants);
  const { a, search, toggle } = mount(bundle, "ikebukuro");
  a.s.lang = "en";
  a.stationReady = true;
  a.explorer = {
    setCreditLine: vi.fn(), showPois: vi.fn(), clearRoute: vi.fn(), refitOverview: vi.fn(), currentMode: "overview",
  };
  const label = "Exit 4 (stair foot)";
  const { toInput, toResults } = a.ui;
  const shownExit = () => toResults.querySelector('[data-poi="exit-4"] .result-name')?.textContent;

  toInput.focus();
  search("4番出口").find((row) => row.dataset.poi === "exit-4")!.click();
  expect(toInput.value).toBe(label);
  vi.advanceTimersByTime(160);
  toInput.focus();
  expect(shownExit()).toBe(label);

  a.ui.openNowFilter.focus();
  toggle(true);
  vi.advanceTimersByTime(160);
  toInput.focus();
  expect(shownExit()).toBe(label);
  expect(search("東武百貨店").some((row) => row.dataset.poi === "shop-ikb-tobudept")).toBe(true);
});

it("keeps the portrait guide lens clear of Shinjuku's animated treads at step-off", async () => {
  const { Explorer } = await vi.importActual<typeof import("../explorer/explorer.ts")>("../explorer/explorer.ts");
  const bundle = bundleOf(sjkStation, sjkGraph, sjkPois, sjkTenants);
  const textureContext = new Proxy({}, {
    get: (_target, key) => key === "createLinearGradient" || key === "createRadialGradient"
      ? () => ({ addColorStop() {} }) : () => undefined,
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(textureContext as CanvasRenderingContext2D);
  const station = buildStation(bundle, shinjukuPlan as unknown as Plan, { quality: "low", previewNext: true });
  const { run, steps, speed } = station.escalators.find(({ run }) => run.edgeId === "e:e1fa653048b94a5695777d1063b34417")!;
  try {
    const scene = new THREE.Scene();
    scene.add(steps);
    const camera = new THREE.PerspectiveCamera(94.3669, 412 / 839, 0.05, 2000);
    // Frame 32 of CI run 47113381756, just after the cat steps onto B3.
    camera.position.set(-47.912677, -23.328748, -165.718256);
    const explorer = Object.assign(Object.create(Explorer.prototype) as {
      placeCatScaleCamera(dt: number, snap: boolean, yaw: number, pitch: number, distance: number,
        arrival: number, lens: number, stairRise: null, stairAnchor: undefined, closeWeight: number): void;
    }, {
      camera, pos: new THREE.Vector3(-48.482335, -23.74, -165.04654), catAvatar: true,
      previewNext: true, station: { key: "shinjuku" }, phase: "ready", mode: "guide", guide: null,
      slope: { velocity: -0.0885 }, escalatorWeight: 0.259259,
      escalatorAxis: new THREE.Vector3(run.b.x - run.a.x, run.b.z - run.a.z, run.a.y - run.b.y).normalize(),
      ray: new THREE.Raycaster(), cameraTargets: [], cameraSides: new Set(),
      setCameraFocus() {}, applyAvatarFade() {},
    });
    explorer.placeCatScaleCamera(0, false, -4.168707, 0.04, 1.16, 0, 65, null, undefined, 0);
    const query = new SceneQuery(scene, camera, new THREE.Group(), () => ({ left: 0, top: 0, width: 412, height: 839 }));
    camera.updateMatrixWorld(true);
    let worst = 0;
    for (let phase = 0; phase < 0.4; phase += 0.02) {
      station.update(0, phase / Math.abs(speed));
      station.beforeRender!(null, camera);
      worst = Math.max(worst, query.nearClip().ratio);
      station.afterRender!();
    }
    expect(worst).toBeLessThanOrEqual(0.10);
  } finally {
    station.root.add(steps);
    station.dispose();
  }
}, 120_000);

it("filters the real public stores and their brands at noon and 21:00 JST, retaining unknown hours", () => {
  const ikb = bundleOf(ikbStation, ikbGraph, ikbPois, ikbTenants);
  const sjk = bundleOf(sjkStation, sjkGraph, sjkPois, sjkTenants);
  for (const [bundle, key, id, query] of [
    [ikb, "ikebukuro", "shop-ikb-seibu-honten", "西武池袋本店"],
    [sjk, "shinjuku", "shop-sjk-takashimaya", "高島屋タイムズスクエア"],
  ] as const) {
    const { a, root, search, toggle } = mount(bundle, key);
    expect(a.s.openNow).toBe(false);
    expect(root.querySelector(".filter-row label")?.textContent).toBe("営業中のみ");
    const tenant = bundle.tenants!.find((t) => t.poiId === id)!;
    expect(tenant).toBeDefined();
    for (const time of ["12:00", "21:00"]) {
      vi.setSystemTime(new Date(`2026-11-04T${time}:00+09:00`));
      toggle(false);
      const baseline = search(query).map((row) => row.textContent);
      expect(baseline.some((text) => text?.includes(query))).toBe(true);
      toggle(true);
      for (const which of ["from", "to"] as const) {
        const rows = search(query, which);
        const row = rows.find((r) => r.querySelector(".result-name")?.textContent === query);
        if (time === "12:00") expect(row?.querySelector(".result-meta")?.textContent).toContain("営業中");
        else expect(row).toBeUndefined();
      }
      const brands = search(tenant.names[0]!.text);
      const brandRow = brands.find((row) => row.querySelector(".result-name")?.textContent === query);
      if (time === "12:00") expect(brandRow?.querySelector(".result-meta")?.textContent).toContain("営業中");
      else expect(brandRow).toBeUndefined();
      if (key === "ikebukuro") {
        const tobu = search("東武百貨店").find((r) => r.textContent?.includes("東武百貨店"));
        expect(tobu?.querySelector(".result-meta")?.textContent).toContain("営業時間不明");
      }
      toggle(false);
      expect(a.ui.toResults.children.length).toBe(0);
      expect(a.ui.fromResults.children.length).toBe(0);
      expect(search(query).map((row) => row.textContent)).toEqual(baseline);
    }
    vi.setSystemTime(new Date("2026-11-04T12:00:00+09:00"));
    toggle(true);
    a.s.filter = "shop";
    const suggestions = search("");
    expect(suggestions.length).toBeLessThanOrEqual(8);
    const tags = suggestions.map((row) => row.querySelector(".result-meta")!.textContent!);
    if (key === "ikebukuro") {
      expect(suggestions.map((row) => row.querySelector(".result-name")?.textContent))
        .toEqual(["西武池袋本店", "東武百貨店　池袋店", "ルミネ池袋", "池袋ショッピングパーク", "エソラ池袋", "池袋パルコ", "サンシャインシティ", "池袋パルコ P'PARCO"]);
      expect(tags[0]).toContain("営業中");
      expect(tags.slice(1).every((tag) => tag.includes("営業時間不明"))).toBe(true);
      vi.setSystemTime(new Date("2026-11-04T21:00:00+09:00"));
      expect(search("").map((row) => row.querySelector(".result-name")?.textContent))
        .toEqual(["東武百貨店　池袋店", "ルミネ池袋", "池袋ショッピングパーク", "エソラ池袋", "池袋パルコ", "サンシャインシティ", "池袋パルコ P'PARCO"]);
    } else expect(suggestions).toHaveLength(0); // Public SJK shops have no verified connectors for suggestions.
    a.s.filter = "ticket_gate";
    toggle(false);
    const gates = search("改札").map((row) => row.textContent);
    expect(gates.length).toBeGreaterThan(0);
    toggle(true);
    expect(search("改札").map((row) => row.textContent)).toEqual(gates);
    a.s.lang = "en";
    a.layoutText();
    expect(root.querySelector(".filter-row label")?.textContent).toBe("Open now");
  }
});

it("ranks every candidate before dropping closed shops, and the other-category count drops them too (#724 review)", () => {
  const sjk = bundleOf(sjkStation, sjkGraph, sjkPois, sjkTenants);
  const { a, search, toggle } = mount(sjk, "shinjuku");
  vi.setSystemTime(new Date("2026-11-04T21:30:00+09:00"));
  const now = new Date();
  a.s.filter = "shop";
  toggle(true);
  // Every shop the full ranking says is not closed is a candidate; the list shows the first 8 of them.
  const all = createSearchIndex(sjk).search("a", { limit: sjk.pois.length, lang: "ja", categories: ["shop"] })
    .filter((h) => openNow(h.poi.hours, now) !== "closed");
  const shown = search("a").map((row) => row.querySelector(".result-name")?.textContent);
  // Open shops first, then unknown hours, each in ranking order; the first 8 of those are the rows, in that order.
  const status = (h: (typeof all)[number]) => openNow(h.poi.hours, now) === "unknown" ? 1 : 0;
  const expected = [...all].sort((x, y) => status(x) - status(y)).slice(0, 8)
    .map((h) => h.poi.names.find((n) => n.lang === "ja")?.text ?? h.poi.names[0]!.text);
  expect(shown).toEqual(expected);
  expect(all.length).toBeGreaterThan(8);
  // A closed store found only in the shop category leaves no "other categories" offer that counts it.
  const ikb = bundleOf(ikbStation, ikbGraph, ikbPois, ikbTenants);
  const second = mount(ikb, "ikebukuro");
  vi.setSystemTime(new Date("2026-11-04T21:00:00+09:00"));
  second.a.s.filter = "shop";
  second.toggle(true);
  expect(second.search("西武池袋本店").length).toBe(0);
  const offer = second.a.ui.toResults.querySelector(".other-categories")?.textContent ?? "";
  const elsewhere = createSearchIndex(ikb).search("西武池袋本店", { limit: ikb.pois.length, lang: "ja" })
    .filter((h) => h.poi.category !== "shop" || openNow(h.poi.hours, new Date()) !== "closed").slice(0, 8).length;
  if (elsewhere === 0) expect(offer).toBe("");
  else expect(offer).toContain(elsewhere === 8 ? "8+" : String(elsewhere));
});
