// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { Explorer } from "../explorer/explorer.ts";
import { labelState } from "../explorer/labelVisibility.ts";
import { App } from "./app.ts";

vi.mock("../registry.ts", () => ({ PRIVATE_BUILD: false }));

it("hides the destination world label during a truncated guide", () => {
  const label = { occluded: "none", distance: 200, onFocusFloor: true, selected: true, overview: false } as const;
  const truncated = { ...label, modeledEnd: true };
  expect(labelState(truncated)).toBe("hidden");
  expect(labelState(label)).toBe("shown");
});

it("keeps the phone guide paused when changing speed inside the menu", () => {
  const explorer = Object.assign(Object.create(Explorer.prototype), {
    mode: "guide",
    guide: { paused: false },
    tier: "run",
  }) as Explorer;
  const root = document.createElement("div");
  const app = new App(root);
  const guideHud = app as unknown as { explorer: Explorer; ui: { hud: HTMLElement }; renderHud(): void };
  guideHud.explorer = explorer;
  guideHud.renderHud();
  root.append(guideHud.ui.hud);

  const menu = root.querySelector<HTMLButtonElement>(".guide-more")!;
  // jsdom does not apply the app's viewport media query.
  menu.querySelector<HTMLElement>(".guide-more-pause")!.style.display = "inline";
  const speed = root.querySelector<HTMLButtonElement>(".guide-speed")!;
  menu.click();
  expect(explorer.guidePaused).toBe(true);
  speed.click();
  expect(explorer.guideTier).toBe("fast");
  expect(explorer.guidePaused).toBe(true);
  menu.click();
  expect(explorer.guidePaused).toBe(false);
});

it("shows the entrance notice over the final 10 m of a modeled-end guide", () => {
  const explorer = Object.assign(Object.create(Explorer.prototype), {
    mode: "guide",
    guide: { paused: true },
    tier: "run",
  }) as Explorer;
  const app = new App(document.createElement("div"));
  const hud = app as unknown as {
    explorer: Explorer;
    ui: { hud: HTMLElement };
    s: { instructions: import("@gteki/navigation").Instruction[]; activeInstruction: number };
    guidePace: { totalM: number; spans: [] };
    arrived: boolean;
    renderHud(): void;
    onGuideProgress(p: { s: number; stepIndex: number; done: boolean }): void;
  };
  const notice = "入口は北東 約302m（未整備区間）";
  hud.explorer = explorer;
  hud.s.instructions = [
    { kind: "turn_left", stepIndexes: [0], distanceM: 227, vertical: null, toFloorId: "GL", text: "左へ曲がり約227m" },
    { kind: "arrive", stepIndexes: [], distanceM: 0, vertical: null, toFloorId: "GL", text: notice, modeledEnd: true },
  ];
  hud.guidePace = { totalM: 227, spans: [] };
  hud.renderHud();

  const advance = (s: number) => hud.onGuideProgress({ s, stepIndex: 0, done: false });
  const cue = () => hud.ui.hud.querySelector(".guide-card-line")?.textContent;
  advance(216);
  expect(cue()).not.toBe(notice);
  advance(217);
  expect(cue()).toBe(notice);
  expect(hud.s.activeInstruction).toBe(0);
  expect(hud.arrived).toBe(false);
  advance(216);
  expect(cue()).not.toBe(notice);
});

it("wraps the moving walkway action beside its distance in the phone preview guide card", async () => {
  const root = document.createElement("div");
  const app = new App(root);
  const hud = app as unknown as {
    explorer: Explorer;
    ui: { hud: HTMLElement };
    s: { lang: "en"; instructions: import("@gteki/navigation").Instruction[] };
    renderHud(): void;
  };
  hud.explorer = Object.assign(Object.create(Explorer.prototype), {
    mode: "guide", previewNext: true, guide: { paused: true }, tier: "run",
  });
  hud.s.lang = "en";
  hud.s.instructions = [{
    kind: "turn_left", stepIndexes: [0], distanceM: 10, vertical: null, toFloorId: "B1",
    text: "Turn left, then take the moving walkway ~10 m",
  }];
  root.classList.add("app", "next");
  root.dataset.mode = "guide";
  root.append(hud.ui.hud);
  const style = document.createElement("style");
  style.textContent = readFileSync("apps/web/src/styles.css", "utf8");
  document.head.append(style);
  document.body.append(root);
  try {
    hud.renderHud();
    await new Promise(requestAnimationFrame);
    const card = root.querySelector('.guide-card[aria-expanded="false"]')!;
    const action = card.querySelector(".guide-card-action")!;
    expect(action.textContent).toContain("moving walkway");
    expect(card.querySelector(".guide-card-distance")?.textContent).toBe("~10 m");

    // jsdom exposes the media rules but does not apply a viewport layout.
    const phoneRules = Array.from(style.sheet!.cssRules)
      .filter((rule): rule is CSSMediaRule => (rule as CSSMediaRule).media?.mediaText.includes("(max-width: 720px)"))
      .flatMap((rule) => Array.from(rule.cssRules));
    const actionRule = phoneRules.find((rule): rule is CSSStyleRule => typeof (rule as CSSStyleRule).selectorText === "string" && action.matches((rule as CSSStyleRule).selectorText));
    expect(actionRule?.style.getPropertyValue("white-space")).toBe("pre-wrap");
  } finally {
    root.remove();
    style.remove();
  }
});
