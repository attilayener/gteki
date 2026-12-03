// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { Explorer } from "../explorer/explorer.ts";
import { App } from "./app.ts";

vi.mock("../registry.ts", () => ({ PRIVATE_BUILD: false }));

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
