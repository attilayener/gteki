// @vitest-environment jsdom
import { createRouter, describeRoute, routePolyline } from "@gteki/navigation";
import { Group, PerspectiveCamera, Quaternion, Vector3 } from "three";
import type { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { expect, it, vi } from "vitest";
import { loadShinjukuBundle } from "../../../../stations/shinjuku/data/bundle.ts";
import { depatoPreviewBundle } from "../../../../stations/shinjuku/scene/depato.ts";
import { Explorer } from "../explorer/explorer.ts";
import { labelState, OcclusionSweep } from "../explorer/labelVisibility.ts";
import { App } from "./app.ts";

vi.mock("../registry.ts", () => ({ PRIVATE_BUILD: false }));

it("hides the destination world label during a truncated guide", () => {
  const label = { occluded: "none", distance: 200, onFocusFloor: true, selected: true, overview: false } as const;
  const truncated = { ...label, modeledEnd: true };
  expect(labelState(truncated)).toBe("hidden");
  expect(labelState(label)).toBe("shown");
});

it("hides only the destination world label on a truncated Isetan preview guide", () => {
  const bundle = depatoPreviewBundle(loadShinjukuBundle().bundle);
  const origin = bundle.pois.find(p => p.id === "shop-sjk-isetan-mens")!;
  const destination = bundle.pois.find(p => p.id === "shop-sjk-isetan-honkan")!;
  const route = createRouter(bundle).route(origin.connectorNodeIds, destination.connectorNodeIds);
  if (!route.ok) throw new Error(route.message);
  const instructions = describeRoute(bundle, route, "ja", destination, origin);
  const polyline = routePolyline(bundle, route);

  const visibility = (previewNext: boolean) => {
    const camera = new PerspectiveCamera(50, 16 / 9, 0.05, 1000);
    camera.position.set(464, 200, -539);
    camera.lookAt(464, 0, -540);
    const poiGroup = new Group();
    // Headless Explorer setup: use the real guide and label updates without WebGL.
    const explorer = Object.assign(Object.create(Explorer.prototype), {
      previewNext, camera, poiGroup, station: { key: "shinjuku" },
      mode: "walk", pos: new Vector3(), lastAvatarPos: new Vector3(), identityPlaced: true,
      routeGroup: new Group(), orbit: {}, avatar: new Group(), input: {}, events: {}, overviewLook: { set() {} },
      arrivalBeaconTime: null, poiLabels: [], occluders: [], identityBoards: [], quality: "low",
      labelAt: new Vector3(), labelCamPos: new Vector3(), labelCamQuat: new Quaternion(),
      labelSweep: new OcclusionSweep(), viewSize: { w: 1280, h: 720 },
    }) as Explorer;
    const app = new App(document.createElement("div")) as unknown as {
      explorer: Explorer;
      s: { instructions: typeof instructions; polyline: typeof polyline; route: typeof route; destination: typeof destination };
      startGuide(): void;
    };
    app.explorer = explorer;
    Object.assign(app.s, { instructions, polyline, route, destination });
    explorer.showPois({ ...bundle, pois: [origin, destination] }, p => p.id, [origin.id, destination.id]);
    app.startGuide();
    (explorer as unknown as { updateLabels(dt: number): void }).updateLabels(1 / 60);
    return Object.fromEntries((poiGroup.children as CSS2DObject[]).map(obj => [obj.element.dataset.poi, obj.visible]));
  };

  expect(visibility(false)).toEqual({ [origin.id]: true, [destination.id]: true });
  expect(visibility(true)).toEqual({ [origin.id]: true, [destination.id]: false });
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
