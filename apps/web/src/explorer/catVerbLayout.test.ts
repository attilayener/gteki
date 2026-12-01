// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { expect, it } from "vitest";
import { strings } from "../i18n.ts";
import { InteractionPrompt } from "../ui/interactionPrompt.ts";
import { Minimap } from "../ui/minimap.ts";
import { Explorer } from "./explorer.ts";

it("keeps the expanded minimap out of the desktop verb column at 1280 × 720", () => {
  const stylesheet = document.createElement("style");
  stylesheet.textContent = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles.css"), "utf8");
  document.head.append(stylesheet);
  // jsdom cannot evaluate desktop media queries or measure the dock. Use the
  // recorded right inset of Meow's left edge and apply its viewport's CSS.
  stylesheet.textContent += Array.from(stylesheet.sheet!.cssRules)
    .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule &&
      Array.from(rule.conditionText.matchAll(/\((min|max)-(width|height): (\d+)px\)/g)).every(([, bound, axis, pixels]) => {
        const size = axis === "width" ? 1280 : 720;
        return bound === "min" ? size >= Number(pixels) : size <= Number(pixels);
      }) && !/pointer: coarse|prefers-reduced-motion/.test(rule.conditionText))
    .flatMap(rule => Array.from(rule.cssRules, child => child.cssText)).join("\n");
  const app = document.createElement("div");
  app.className = "app";
  app.dataset.mode = "walk";
  const minimap = new Minimap(() => null);
  const bar = document.createElement("div");
  bar.className = "cat-verbs";
  app.append(minimap.el, bar);
  document.body.append(app);
  try {
    expect(parseFloat(getComputedStyle(minimap.el).right)).toBeGreaterThan(124.15625);
  } finally {
    minimap.dispose();
    app.remove();
    stylesheet.remove();
  }
});

it("keeps phone verb controls on the same side as the cat crosses the screen", () => {
  const host = document.createElement("div");
  const avatar = new THREE.Group();
  const explorer = Object.assign(Object.create(Explorer.prototype) as {
    buildCatVerbBar(): HTMLElement;
    stepCatVerbs(dt: number, speed: number): void;
  }, {
    host, avatar, previewNext: true, catAvatar: true, catVerbPhone: { matches: true }, station: { key: "shinjuku" },
    phase: "ready", mode: "walk", catPose: null, catStillSeconds: 0,
    camera: new THREE.PerspectiveCamera(), catScreen: new THREE.Vector3(),
    input: { move: () => ({ x: 1, y: 0 }) },
  });
  const bar = explorer.buildCatVerbBar();
  Object.assign(explorer, { catVerbBar: bar });
  avatar.position.set(-1, 0, -2);
  explorer.stepCatVerbs(0.05, 1);
  expect(bar.hidden).toBe(false);
  const initialLayout = bar.className;

  avatar.position.x = 1;
  explorer.stepCatVerbs(0.05, 1);
  expect(bar.className).toBe(initialLayout);
});

it("clears an open interaction prompt above Ride train on a phone", () => {
  const stylesheet = document.createElement("style");
  stylesheet.textContent = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles.css"), "utf8");
  document.head.append(stylesheet);
  // jsdom has no media evaluation or box layout. Apply the 390px media rules and
  // supply the HUD measurements the app receives from the browser.
  const phoneRules = Array.from(stylesheet.sheet!.cssRules)
    .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && /^\(max-width: 720px\)(?:,|$)/.test(rule.conditionText))
    .flatMap((rule) => Array.from(rule.cssRules, (child) => child.cssText));
  stylesheet.textContent += phoneRules.join("\n");

  const app = document.createElement("div");
  app.className = "app has-credit";
  app.dataset.mode = "walk";
  app.style.setProperty("--hud-height", "172px");
  app.style.setProperty("--ride-train-clear", "91px");
  const prompt = new InteractionPrompt(() => strings("en"), () => {}, () => {});
  prompt.render({ nearId: "sjk-vending-1", nearKind: "vending", phase: "idle", step: null, unavailable: null, items: [], interrupted: false });
  const bar = document.createElement("div");
  bar.className = "cat-verbs";
  app.append(prompt.el, bar);
  document.body.append(app);
  try {
    const appStyle = getComputedStyle(app);
    const resolve = (value: string): string => value.replace(/var\((--[\w-]+)(?:,\s*([^()]+))?\)/g,
      (_, name, fallback) => resolve(appStyle.getPropertyValue(name) || fallback));
    bar.style.bottom = resolve(getComputedStyle(bar).bottom).replace("env(safe-area-inset-bottom)", "0px");
    const promptTop = 624;
    const verbBottom = 844 - parseFloat(getComputedStyle(bar).bottom);
    expect(prompt.button.hidden).toBe(false);
    expect(verbBottom).toBeLessThanOrEqual(promptTop - 8);
  } finally {
    stylesheet.remove();
    app.remove();
  }
});
