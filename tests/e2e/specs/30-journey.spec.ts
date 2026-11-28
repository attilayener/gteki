import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { ARTIFACTS, hooks, imageStats, routeWaypoints, stationData, PROBE_SCRIPT } from "../lib/gteki.ts";
import { screenshotFlatRatio } from "../lib/screenshot-flat.ts";
import type { StationScene } from "../../../packages/scene-api/src/index.ts";
import type { Explorer } from "../../../apps/web/src/explorer/explorer.ts";
import type { Intersection } from "three";

type SceneQuery = ReturnType<Explorer["sceneQuery"]>;

const reelMode = process.env.JOURNEY_MODE === "next" ? "next" : "default";
const maxJ5GapM = 2.5;
// Leave room for one more 60 Hz tick at the fastest guide tier (6.8 m/s).
const j5SampleAfterM = maxJ5GapM - 0.12;

test.use({ trace: "off", video: "off", screenshot: "off" });
const config = JSON.parse(fs.readFileSync(new URL("../journey.json", import.meta.url), "utf8")) as {
  thresholds: Record<string, number>;
  known: { mode?: "default" | "next"; project: string; metric: string; from: number; to: number; row: string; note: string; maxValues?: number[] }[];
};
const outDir = (project: string) => path.join(ARTIFACTS, "journey", project);

type Overlay = { overlayPct: number; overlayText: string[]; legend: boolean };
async function overlay(page: Page): Promise<Overlay> {
  return page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    const root = document.querySelector("#app");
    const strings = new Set<string>(); let covered = 0;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 24; x++) {
      const el = document.elementFromPoint((x + 0.5) * innerWidth / 24, (y + 0.5) * innerHeight / 16);
      if (!el || el === canvas) continue;
      let paints = false;
      for (let n: Element | null = el; n && n !== root; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) continue;
        const own = [...n.childNodes].filter(c => c.nodeType === Node.TEXT_NODE).map(c => c.textContent?.trim()).filter(Boolean).join(" ");
        const bg = s.backgroundColor !== "transparent" && !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(s.backgroundColor);
        const border = [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].some(v => parseFloat(v) > 0) && s.borderStyle !== "none";
        if (bg || border || own) paints = true;
        if (own && strings.size < 40) strings.add(own.slice(0, 60));
      }
      if (paints) covered++;
    }
    // J13: the badge has pointer-events: none, so elementFromPoint above never sees it.
    const badge = document.querySelector<HTMLElement>(".greybox-legend"), r = badge?.getBoundingClientRect(), bs = badge && getComputedStyle(badge);
    const legend = !!(badge && r && bs && !badge.hidden && bs.display !== "none" && bs.visibility !== "hidden" && Number(bs.opacity) > 0 && r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight);
    return { overlayPct: covered * 100 / 384, overlayText: [...strings], legend };
  });
}

test("cold open @phone", async ({ page, browserName }, info) => {
  test.setTimeout(180_000);
  const out = outDir(info.project.name); fs.mkdirSync(out, { recursive: true });
  await page.addInitScript(PROBE_SCRIPT);
  const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : undefined;
  let frame: string | undefined;
  let frameDeadline = Infinity;
  if (cdp) {
    cdp.on("Page.screencastFrame", ({ data, sessionId }) => {
      if (Date.now() <= frameDeadline) frame = data;
      void cdp.send("Page.screencastFrameAck", { sessionId });
    });
    await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
  }
  frame = undefined;
  const start = Date.now();
  await page.goto(reelMode === "next" ? "/?next=1&qaTimeBand=morning" : "/?qaTimeBand=morning", { waitUntil: "commit" });
  const committed = Date.now();
  frameDeadline = committed + 1000;
  await page.waitForTimeout(Math.max(0, frameDeadline - Date.now()));
  let open1sShot: "ok" | "none" | undefined;
  if (cdp) {
    await cdp.send("Page.stopScreencast");
    open1sShot = frame ? "ok" : "none";
    if (frame) fs.writeFileSync(path.join(out, "open-1s.png"), Buffer.from(frame, "base64"));
  } else {
    await page.screenshot({ path: path.join(out, "open-1s.png"), timeout: 60_000 });
    open1sShot = "ok";
  }
  await page.waitForFunction(() => (window as any).__gteki?.phase() === "ready", null, { timeout: 120_000, polling: 250 });
  const readyMs = Date.now() - start;
  await expect(page.locator(".cold-open .primary")).toBeVisible({ timeout: 60_000 });
  await page.waitForFunction(() => (window as any).__gteki.route()?.ok, null, { timeout: 60_000 });
  const actionMs = Date.now() - start;
  const state = await page.evaluate(() => {
    const e = (window as any).__gteki.scanProbe().explorer;
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    return {
      station: e.station?.key ?? null,
      mode: (window as any).__gteki.mode(),
      bytes: performance.getEntriesByType("resource").reduce((n, r) => n + (r as PerformanceResourceTiming).transferSize, 0),
      glbRequests: performance.getEntriesByType("resource").filter(r => /\.glb(?:\.gz)?$/.test(r.name)).map(r => ({ url: r.name, bytes: (r as PerformanceResourceTiming).transferSize })),
      loadTimings: (window as any).__gteki.sceneInfo().loadTimings,
      marks: performance.getEntriesByType("mark").map((m) => [m.name, Math.round(m.startTime)]),
      navTiming: { responseEnd: Math.round(nav.responseEnd), domContentLoadedEventEnd: Math.round(nav.domContentLoadedEventEnd) },
    };
  });
  const coldState = await page.evaluate(async () => {
    const g = (window as any).__gteki;
    const labelsShown = [...document.querySelectorAll(".poi-label")].filter((el) => {
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    }).length;
    const card = document.querySelector(".cold-open")!.getBoundingClientRect();
    const badge = document.querySelector(".greybox-legend")!.getBoundingClientRect();
    const badgeCardGap = Math.max(badge.top - card.bottom, card.top - badge.bottom, badge.left - card.right, card.left - badge.right);
    const fcpMs = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null;
    const posterMs = (performance.getEntriesByType("resource").find(r => r.name.includes("cold-open/poster-")) as PerformanceResourceTiming | undefined)?.responseEnd ?? null;
    const liftMs = performance.getEntriesByName("boot-lift")[0]?.startTime ?? null;
    return { endpoints: g.routeEndpoints(), avatar: g.avatar(), camera: g.camera(), opening: await g.openingFrame(), labelsShown, fcpMs, posterMs, liftMs, badgeCardGap };

  });
  const coverage = await overlay(page);
  let openingMetrics: Awaited<ReturnType<typeof sceneMetrics>> | undefined;
  await page.evaluate(() => (window as any).__gteki.holdFrames(true));
  try {
    await page.evaluate(() => (window as any).__gteki.goldenFrame());
    openingMetrics = await sceneMetrics(page);
    if (cdp) {
      const png = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      fs.writeFileSync(path.join(out, "open-ready.png"), Buffer.from(png.data, "base64"));
    } else await page.screenshot({ path: path.join(out, "open-ready.png"), timeout: 60_000 });
  } finally { await page.evaluate(() => (window as any).__gteki.holdFrames(false)); }
  fs.writeFileSync(path.join(out, "cold-open.json"), JSON.stringify({ readyMs, actionMs, open1sShot, ...coldState, opening: { ...coldState.opening, catVisible: openingMetrics!.catVisible, catOccluder: openingMetrics!.catOccluder, catOccluderMeshes: openingMetrics!.catOccluderMeshes }, ...state, ...coverage }, null, 2));
  expect(open1sShot).toBe("ok");
  expect(coldState.fcpMs).not.toBeNull();
  expect(coldState.fcpMs).toBeLessThanOrEqual(1000);
  expect(coldState.badgeCardGap).toBeGreaterThanOrEqual(8);
  expect(state.bytes).toBeLessThanOrEqual(6_000_000);
  expect(state.mode).toBe("walk");
  expect(coldState.endpoints).toMatchObject({ from: "poi:exit:1", to: "poi:platform:oedo" });
  const { opening, labelsShown } = coldState;
  const phone = info.project.name.startsWith("phone");
  const authored = phone ? { heading: 174, pitch: -12, height: 1.22, distance: 3, fov: 65 } : { heading: 174, pitch: -3, height: 1.1, distance: 2.75, fov: 55 };
  expect(opening.shot).toBe(true);
  expect(Math.abs(opening.camera.heading - authored.heading)).toBeLessThanOrEqual(1);
  expect(Math.abs(opening.camera.pitch - authored.pitch)).toBeLessThanOrEqual(1);
  expect(Math.abs(opening.camera.height - authored.height)).toBeLessThanOrEqual(0.05);
  expect(Math.abs(opening.camera.distance - authored.distance)).toBeLessThanOrEqual(0.1);
  expect(opening.camera.fov).toBe(authored.fov);
  expect(labelsShown).toBe(0);
  expect(opening.markers).toBe(0);
  expect(opening.cat.x0).toBeGreaterThanOrEqual(0);
  expect(opening.cat.x1).toBeLessThanOrEqual(1);
  expect(opening.cat.y0).toBeGreaterThanOrEqual(0);
  expect(opening.cat.y1).toBeLessThanOrEqual(phone ? 0.68 : 0.90);
  if (phone) {
    expect(openingMetrics!.catVisible).toBeGreaterThanOrEqual(0.8);
    expect(opening.horizonY).toBeGreaterThanOrEqual(0.30);
    expect(opening.horizonY).toBeLessThanOrEqual(0.40);
  } else {
    expect(opening.cat.x).toBeGreaterThanOrEqual(0.45);
    expect(opening.cat.x).toBeLessThanOrEqual(0.50);
    expect(opening.cat.y1 - opening.cat.y0).toBeGreaterThanOrEqual(0.14);
    expect(opening.cat.y1 - opening.cat.y0).toBeLessThanOrEqual(0.22);
  }
});

async function sceneMetrics(page: Page) {
  return page.evaluate(() => {
    const { explorer: e, castAll, prepareRayTrees, sceneQuery } = (window as any).__gteki.scanProbe();
    const query = (sceneQuery as SceneQuery | undefined)?.query;
    const seen: WeakSet<object> = (window as any).__journeyRayTrees ??= new WeakSet();
    const scene: any[] = [], newDenseMeshes: any[] = [];
    e.scene.traverse((o: any) => {
      if (!o.isMesh) return;
      scene.push(o);
      if (!seen.has(o.geometry) && (o.geometry.index?.count ?? o.geometry.attributes.position?.count ?? 0) > 3000) {
        seen.add(o.geometry);
        newDenseMeshes.push(o);
      }
    });
    if (newDenseMeshes.length) prepareRayTrees(newDenseMeshes);
    const under = (o: any, root: any) => { for (let p = o; p; p = p.parent) if (p === root) return true; return false; };
    const visible = (o: any) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
    const meshes = scene.filter((o: any) => visible(o) && !under(o, e.avatar));
    // Mesh name with up to two named ancestors, e.g. "surface-steel<shinjuku-surface".
    const label = (o: any) => { const names: string[] = []; for (let p = o; p && names.length < 3; p = p.parent) if (p.name) names.push(p.name); return names.join("<") || `(unnamed ${o.type})`; };
    const tally = (into: Record<string, number>, o: any) => { const k = label(o); into[k] = (into[k] ?? 0) + 1; };
    // Overlays (route ribbon, route lines) are transparent and write no depth: they tint the cat, never hide it.
    const hits = (targets = meshes) => castAll(e.ray, targets).filter((h: any) => {
      const m = Array.isArray(h.object.material) ? h.object.material[h.face?.materialIndex ?? 0] : h.object.material;
      return m?.visible !== false && !(m?.transparent && m?.depthWrite === false);
    });
    e.scene.updateMatrixWorld(true); e.camera.updateMatrixWorld(true);
    const camera = e.camera, canvas = e.renderer.domElement;
    let box: any = null;
    e.avatar.traverse((o: any) => {
      if (!o.isMesh || !visible(o)) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
      if (box) box.union(b); else box = b;
    });
    let good = 0; const hidden: Record<string, number> = { geometry: 0, npc: 0, ui: 0, offscreen: 0 }; const catMeshes: Record<string, number> = {}, nearMeshNames: Record<string, number> = {};
    const catHits: Intersection[] = [];
    if (box) {
      const center = box.getCenter(e.pos.clone());
      const points = [center];
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) points.push(center.clone().set(x, y, z).lerp(center, 0.2));
      for (const p of points) {
        const projected = p.clone().project(camera), sx = (projected.x + 1) * innerWidth / 2, sy = (1 - projected.y) * innerHeight / 2;
        if (projected.z < -1 || projected.z > 1 || sx < 0 || sy < 0 || sx >= innerWidth || sy >= innerHeight) { hidden.offscreen++; continue; }
        if (document.elementFromPoint(sx, sy) !== canvas) { hidden.ui++; continue; }
        const direction = p.clone().sub(camera.position); const distance = direction.length();
        e.ray.ray.set(camera.position, direction.normalize()); e.ray.near = 0; e.ray.far = distance;
        const hit = hits()[0];
        if (!hit || hit.distance >= distance) good++;
        else { catHits.push(hit); let npc = false; for (let o = hit.object; o; o = o.parent) if (o.userData?.gteki_role === "ambient_crowd" || /crowd/i.test(o.name)) npc = true; hidden[npc ? "npc" : "geometry"]++; if (!npc) tally(catMeshes, hit.object); }
      }
    } else hidden.offscreen = 9;
    const clip = query?.nearClip();
    for (const hit of clip?.hits ?? []) tally(nearMeshNames, hit.object);
    const describe = (hits: Intersection[]) => query
      ? [...new Map(hits.map(hit => [`${hit.object.id}:${hit.instanceId ?? ""}`, hit])).values()].map(hit => query.describe(hit))
      : [];
    const occluder = Object.entries(hidden).sort((a, b) => b[1] - a[1])[0];
    return { catVisible: good / 9, catOccluder: good === 9 ? null : occluder[0], catOccluderMeshes: catMeshes, nearClip: clip?.ratio ?? 0, nearClipMeshes: nearMeshNames, nearClipHits: describe(clip?.hits ?? []), catHits: describe(catHits), cameraDirection: camera.getWorldDirection(e.pos.clone()).toArray() };
  });
}

async function sceneDiagnostic(page: Page, metrics: Awaited<ReturnType<typeof sceneMetrics>>, sample: { voidRatio: number; nearBlack: number }) {
  const query = await page.evaluate(sample => {
    const api = (window as any).__gteki.sceneQuery as SceneQuery;
    const player = api.player(sample)!;
    const [x, y, z] = player.position;
    const canvas = document.querySelector("canvas")!.getBoundingClientRect();
    return {
      player,
      centerHit: api.pick({ x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height / 2 }),
      groundHit: api.pick({ origin: [x, y + 0.25, z], direction: [0, -1, 0] }),
    };
  }, { nearClip: metrics.nearClip, ...sample });
  return { ...query, nearClipHits: metrics.nearClipHits, catHits: metrics.catHits };
}

function failsJ5(sample: { voidRatio: number; nearBlack: number; nearClip: number }) {
  return sample.voidRatio > config.thresholds.voidRatio || sample.nearBlack > config.thresholds.nearBlack || sample.nearClip > config.thresholds.nearClip;
}

test("guided walk @phone", async ({ page }, info) => {
  // Leave post-arrival captures headroom inside the workflow's 44-minute step (#1450).
  test.setTimeout(2_400_000);
  const wallStart = Date.now();
  const consoleErrors = new Set<string>(), pageErrors = new Set<string>(), failedRequests = new Set<string>();
  page.on("console", message => { if (message.type() === "error" && consoleErrors.size < 20) consoleErrors.add(message.text()); });
  page.on("pageerror", error => { if (pageErrors.size < 20) pageErrors.add(error.message); });
  page.on("response", response => { if (response.status() >= 400 && failedRequests.size < 20) failedRequests.add(`${response.status()} ${response.url()}`); });
  const out = outDir(info.project.name); fs.mkdirSync(out, { recursive: true });
  await page.addInitScript(PROBE_SCRIPT);
  await page.goto(reelMode === "next" ? "/?next=1&qaTimeBand=morning&qaSceneQuery=1" : "/?qaTimeBand=morning&qaSceneQuery=1");
  await page.waitForFunction(() => (window as any).__gteki?.phase() === "ready" && (window as any).__gteki.route()?.ok, null, { timeout: 120_000, polling: 250 });
  const timeBand = new URL(page.url()).searchParams.get("qaTimeBand");
  expect(timeBand).toBe("morning");
  await expect(page.locator(".cold-open .primary")).toBeVisible({ timeout: 120_000 });
  expect(await page.evaluate(() => (window as any).__gteki.routeEndpoints())).toMatchObject({ from: "poi:exit:1", to: "poi:platform:oedo" });
  const route = await hooks.route(page);
  const steps = route.steps as { fromNodeId: string; toNodeId: string; edgeId: string; reversed: boolean; mode: string }[];
  const wps = routeWaypoints("shinjuku", steps), { graph } = stationData("shinjuku");
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  let actions = 0;
  await page.evaluate(() => (window as any).__gteki.holdFrames(true));
  await page.locator(".cold-open .primary").click();
  actions++;
  const j4 = await page.evaluate((actions) => { const g = (window as any).__gteki; return { actions, mode: g.mode(), audioRunning: g.audio().state === "running" }; }, actions);
  expect.soft(j4.actions).toBe(1);
  expect.soft(j4.mode).toBe("guide");
  expect.soft(j4.audioRunning).toBe(true);
  await expect.poll(() => hooks.mode(page)).toBe("guide");
  await expect(page.locator(".cold-open")).toBeHidden();
  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
    return sorted.length ? (sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2) : null;
  };
  const rendererCounters: { view: string; s: number; frames: number; drawCalls: number | null; triangles: number | null; elapsedMs: number }[] = [];
  const addRendererCounters = (view: string, s: number, frames: { calls: number; triangles: number }[], elapsedMs: number) => {
    rendererCounters.push({ view, s, frames: frames.length, drawCalls: median(frames.map(f => f.calls)), triangles: median(frames.map(f => f.triangles)), elapsedMs });
  };
  const frameTimes = async (at: "start" | "end") => page.evaluate(async (at) => {
    const e = (window as any).__gteki.scanProbe().explorer;
    const info = e.renderer.info, autoReset = info.autoReset;
    const counters: { calls: number; triangles: number }[] = [];
    const requiredFrames = at === "start" ? 5 : 0;
    const deltas: number[] = []; let first = 0, previous = 0, timingEnded = 0;
    if (at === "start") e.step(0, e.timer.getElapsed());
    try {
      await new Promise<void>(resolve => {
        const frame = (t: number) => {
          if (!first) first = t;
          if (previous && !timingEnded) deltas.push(t - previous);
          previous = t;
          const collect = counters.length < requiredFrames;
          if (collect) {
            info.autoReset = false;
            info.reset();
          }
          e.render(0);
          if (collect) {
            counters.push({ calls: info.render.calls, triangles: info.render.triangles });
            info.autoReset = autoReset;
          }
          // Preserve the J12 timing window even if a slow runner needs more frames for counters.
          if (t - first >= 3000) timingEnded ||= performance.now();
          if (timingEnded && counters.length === requiredFrames) resolve(); else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
    } finally {
      info.autoReset = autoReset;
    }
    const elapsedMs = Math.round(performance.now() - timingEnded);
    // The last render is only submitted when the measurement resolves. Wait for GPU
    // completion and DOM frames before Playwright checks button stability (#1452).
    e.renderer.getContext().finish();
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    deltas.sort((a, b) => a - b);
    const mid = Math.floor(deltas.length / 2);
    return { timing: { at, frames: deltas.length, medianMs: deltas.length ? (deltas.length % 2 ? deltas[mid]! : (deltas[mid - 1]! + deltas[mid]!) / 2) : null, p95Ms: deltas.length ? deltas[Math.ceil(deltas.length * 0.95) - 1]! : null }, counters, s: e.guide.s as number, elapsedMs };
  }, at);
  const startFrames = await frameTimes("start");
  addRendererCounters("Oedo exit 1 top", startFrames.s, startFrames.counters, startFrames.elapsedMs);
  const j12 = [startFrames.timing];
  const tier = await hooks.quality(page), renderer = await page.evaluate(() => (window as any).__qa?.gl ?? null);
  const cdp = await page.context().newCDPSession(page);
  const samples: any[] = [], stepS = Number(process.env.JOURNEY_STEP_S ?? 4);
  let simT = 0, arrived = false;
  let cuesBefore: number | null = null, cuesAfter: number | null = null, waitedS = 0;
  let lastJ5S = 0;
  let sceneQueryExample: Awaited<ReturnType<typeof sceneDiagnostic>> | undefined;
  const probeJ5 = async (at: number) => {
    const { s, voidRatio, nearBlack } = await page.evaluate(() => {
      const g = (window as any).__gteki, e = g.scanProbe().explorer;
      const probe = g.goldenProbe(false);
      return { s: e.guide.s as number, voidRatio: probe.voidRatio as number, nearBlack: probe.nearBlack as number };
    });
    const m = await sceneMetrics(page);
    lastJ5S = s;
    const sample = { simT: at, s, voidRatio, nearBlack, nearClip: m.nearClip };
    return { ...sample, ...(failsJ5(sample) && { sceneQuery: await sceneDiagnostic(page, m, sample) }) };
  };
  const extraJ5: Awaited<ReturnType<typeof probeJ5>>[] = [];
  const recordRenderer = async (view: string) => {
    const started = Date.now();
    const { s, frames } = await page.evaluate(async () => {
      const e = (window as any).__gteki.scanProbe().explorer;
      const info = e.renderer.info, autoReset = info.autoReset;
      const frames: { calls: number; triangles: number }[] = [];
      // Accumulate all passes when the displayed frame uses postprocessing.
      info.autoReset = false;
      try {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        for (let i = 0; i < 5; i++) {
          info.reset();
          e.render(1 / 60);
          frames.push({ calls: info.render.calls, triangles: info.render.triangles });
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        }
      } finally {
        info.autoReset = autoReset;
      }
      return { s: e.guide.s as number, frames };
    });
    addRendererCounters(view, s, frames, Date.now() - started);
  };
  const firstEscalatorStep = steps.findIndex(step => step.mode === "escalator");
  const escalatorMidS = await page.evaluate(step => {
    const { cum, steps } = (window as any).__gteki.scanProbe().explorer.guide;
    return (cum[steps.indexOf(step, 1) - 1] + cum[steps.lastIndexOf(step)]) / 2;
  }, firstEscalatorStep);
  let sampledEscalator = false;
  const sample = async (arrival: boolean, simMs: number) => {
    let phaseStart = Date.now();
    await page.evaluate(() => (window as any).__gteki.scanProbe().explorer.render(1 / 60));
    const index = samples.length;
    const png = Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false })).data, "base64");
    fs.writeFileSync(path.join(out, `${String(index).padStart(3, "0")}.png`), png);
    const shotMs = Date.now() - phaseStart;
    const guide = await page.evaluate(() => { const e = (window as any).__gteki.scanProbe().explorer; return { s: e.guide.s, step: e.guide.steps[Math.min(e.guide.steps.length - 1, e.guide.cum.findIndex((v: number) => v >= e.guide.s))] }; });
    let acc = 0, stepIndex = wps[0]!.stepIndex;
    for (let i = 1; i < wps.length; i++) { const a = wps[i - 1]!.p, b = wps[i]!.p; acc += Math.hypot(b.x - a.x, b.y - a.y); stepIndex = wps[i]!.stepIndex; if (acc >= guide.s) break; }
    const step = steps[stepIndex]!, from = nodes.get(step.fromNodeId)!, to = nodes.get(step.toNodeId)!;
    phaseStart = Date.now();
    const m = await sceneMetrics(page), cov = await overlay(page);
    const sceneMs = Date.now() - phaseStart;
    phaseStart = Date.now();
    const probe = await page.evaluate(() => (window as any).__gteki.goldenProbe(false));
    const probeMs = Date.now() - phaseStart;
    phaseStart = Date.now();
    const image = await imageStats(page, png), flat = await screenshotFlatRatio(page, png);
    const imageMs = Date.now() - phaseStart;
    const dir = m.cameraDirection, dx = to.position.x - from.position.x, dy = to.position.y - from.position.y;
    const axisDeg = step.mode === "escalator" ? Math.acos(Math.max(-1, Math.min(1, (dir[0] * dx - dir[2] * dy) / (Math.hypot(dir[0], dir[2]) * Math.hypot(dx, dy))))) * 180 / Math.PI : null;
    const arrivalHud = await page.evaluate(() => document.querySelector(".app")!.classList.contains("arrival"));
    const boxes = arrivalHud ? await page.evaluate(() => {
      const cat = (window as any).__gteki.scanProbe().explorer.catScreenBox();
      const rect = (selector: string) => {
        const r = document.querySelector(selector)!.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const search = document.querySelector<HTMLElement>(".panel-entry")!;
      return { cat, card: rect(".hud-instruction"), badge: rect(".greybox-legend"), coverage: rect("button.coverage"), guideMore: rect(".arrival-controls .guide-more"), topMore: rect(".top-more-button"), brand: rect(".topbar .brand"), ...(getComputedStyle(search).display !== "none" ? { search: rect(".panel-entry") } : {}) };
    }) : undefined;
    if (boxes) {
      expect(boxes.cat, "arrival cat box").not.toBeNull();
      expect(cov.legend, `arrival badge visible inside viewport: ${JSON.stringify(boxes)}`).toBe(true);
      expect(boxes.badge.right + 8 <= boxes.coverage.left || boxes.badge.left >= boxes.coverage.right + 8 || boxes.badge.bottom + 8 <= boxes.coverage.top || boxes.badge.top >= boxes.coverage.bottom + 8, `arrival badge/Coverage gap: ${JSON.stringify(boxes)}`).toBe(true);
      const entries = Object.entries(boxes) as [string, { left: number; right: number; top: number; bottom: number }][];
      for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
        const [aName, a] = entries[i]!, [bName, b] = entries[j]!;
        expect(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom, `arrival ${aName}/${bName} overlap: ${JSON.stringify(boxes)}`).toBe(true);
      }
    }
    const identity = arrival ? await page.evaluate(() => (window as any).__gteki.identity().find((item: any) => item.id === "identity:platform:poi:platform:oedo") ?? null) : undefined;
    const arrivalFrame = arrival && reelMode === "next" ? await page.evaluate(() => (window as any).__gteki.arrivalFrame()) : undefined;
    const ride = reelMode === "next" ? await page.evaluate(() => (window as any).__gteki.scanProbe().explorer.rideFrame()) : undefined;
    const quality = { voidRatio: probe.voidRatio, nearBlack: image.nearBlack, nearClip: m.nearClip };
    const failed = failsJ5(quality) || m.catVisible < config.thresholds.catVisibleMin;
    const diagnostic = failed || index === 0 ? await sceneDiagnostic(page, m, quality) : undefined;
    if (index === 0) sceneQueryExample = diagnostic;
    samples.push({ ...(reelMode === "next" ? { ride } : {}), ...(arrival ? { identity, arrivalFrame } : {}), ...(boxes ? { boxes } : {}), ...(failed && { sceneQuery: diagnostic }), index, simT, simMs, shotMs, sceneMs, probeMs, imageMs, s: guide.s, floorId: from.floorId, mode: step.mode, avatar: await hooks.avatar(page), camera: await page.evaluate(() => (window as any).__gteki.camera()), audio: await page.evaluate(() => (window as any).__gteki.audio()), arrival, ...quality, flatRatio: flat.value, ...cov, catVisible: m.catVisible, catOccluder: m.catOccluder, catOccluderMeshes: m.catOccluderMeshes, nearClipMeshes: m.nearClipMeshes, axisDeg });
    console.log(`[journey] ${info.project.name} sample=${index} simT=${simT} simMs=${simMs} shotMs=${shotMs} sceneMs=${sceneMs} probeMs=${probeMs} imageMs=${imageMs}`);
  };
  try {
    extraJ5.push(await probeJ5(0));
    while (simT < 260 && !arrived) {
      const step = reelMode === "next" && simT < 20 ? 2 : stepS;
      const ticks = Math.round(step * 60);
      const origin = await page.evaluate(() => (window as any).__gteki.scanProbe().explorer.timer.getElapsed() as number);
      let tick = 0, simMs = 0;
      // Use the same fixed ticks as simulate(), rendering a small probe between reel captures.
      while (tick < ticks) {
        const start = Date.now();
        const advance = await page.evaluate(({ tick, ticks, origin, lastJ5S, j5SampleAfterM, rendererSampleS }) => {
          const e = (window as any).__gteki.scanProbe().explorer;
          while (tick < ticks) {
            e.step(1 / 60, origin + tick / 60);
            tick++;
            const j5Due = e.guide.s - lastJ5S >= j5SampleAfterM;
            const escalatorDue = rendererSampleS !== null && e.guide.s >= rendererSampleS;
            if (j5Due || escalatorDue) return { tick, j5Due, escalatorDue };
          }
          return { tick, j5Due: false, escalatorDue: false };
        }, { tick, ticks, origin, lastJ5S, j5SampleAfterM, rendererSampleS: sampledEscalator ? null : escalatorMidS });
        tick = advance.tick;
        simMs += Date.now() - start;
        if (advance.escalatorDue) {
          await recordRenderer("First escalator midpoint");
          sampledEscalator = true;
        }
        if (advance.j5Due && tick < ticks) extraJ5.push(await probeJ5(simT + tick / 60));
      }
      simT += step;
      await sample(false, simMs);
      lastJ5S = samples.at(-1)!.s;
      arrived = (await hooks.guideControls(page) as any).arrived;
    }
    if (arrived) {
      const start = Date.now(); await hooks.simulate(page, 2); const simMs = Date.now() - start; simT += 2;
      await recordRenderer("B7 platform");
      await sample(true, simMs);
      const more = page.locator(".arrival-controls .guide-more"), menu = page.locator(".arrival-menu");
      const card = page.locator(".hud .hud-line");
      const closedCard = (await card.boundingBox())!, closedMore = (await more.boundingBox())!;
      await more.click();
      await expect(menu).toBeVisible();
      const openCard = (await card.boundingBox())!, openMore = (await more.boundingBox())!, openMenu = (await menu.boundingBox())!;
      if (await page.evaluate(() => innerWidth <= 480)) {
        expect(openCard.width).toBeGreaterThanOrEqual(closedCard.width - 1);
        for (const edge of ["x", "y"] as const) expect(Math.abs(openMore[edge] - closedMore[edge])).toBeLessThanOrEqual(1);
        expect(Math.abs(openMore.x + openMore.width - closedMore.x - closedMore.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(openMore.y + openMore.height - closedMore.y - closedMore.height)).toBeLessThanOrEqual(1);
        if (await page.locator(".app").evaluate(el => el.classList.contains("arrival-bottom"))) {
          expect(openMenu.y + openMenu.height).toBeLessThanOrEqual(openCard.y);
          expect(openMenu.y + openMenu.height).toBeLessThanOrEqual(openMore.y);
        } else {
          expect(openMenu.y).toBeGreaterThanOrEqual(openCard.y + openCard.height);
          expect(openMenu.y).toBeGreaterThanOrEqual(openMore.y + openMore.height);
        }
      }
      // The guided reel already holds automatic scene frames; only its outer finally releases them.
      // Keep DOM rAF/actionability live without restarting SwiftShader rendering between menu captures.
      await page.evaluate(() => (window as any).__gteki.goldenFrame());
      const png = Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false })).data, "base64");
      fs.writeFileSync(path.join(out, "arrival-menu.png"), png);
      if (reelMode === "next") {
        const arrivalMenu = await menu.locator("button").evaluateAll(buttons => {
          const rgba = (value: string) => value.match(/[\d.]+/g)!.map(Number);
          const luminance = (rgb: number[]) => rgb.reduce((sum, channel, i) => {
            const s = channel / 255;
            return sum + [0.2126, 0.7152, 0.0722][i]! * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
          }, 0);
          return buttons.map(button => {
            const style = getComputedStyle(button), fill = rgba(style.backgroundColor), text = rgba(style.color);
            // Composite the translucent fill over white: the brightest possible backdrop.
            const bg = fill.slice(0, 3).map(c => c * (fill[3] ?? 1) + 255 * (1 - (fill[3] ?? 1)));
            const fg = text.slice(0, 3).map((c, i) => c * (text[3] ?? 1) + bg[i]! * (1 - (text[3] ?? 1)));
            const a = luminance(fg), b = luminance(bg);
            return { text: button.textContent, color: style.color, fill: style.backgroundColor, contrastRatio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
          });
        });
        // The selected platform label is the destination's; it may be absent at cold open, so read it here.
        const destinationLabels = page.locator(".poi-label.cat-platform.selected");
        const destinationPoiLabelCount = await destinationLabels.count();
        const destinationPoiLabelVisible = (await destinationLabels.evaluateAll(els => els.map(el => (el as HTMLElement).checkVisibility()))).some(Boolean);
        Object.assign(samples.find(s => s.arrival)!, { destinationPoiLabelCount, destinationPoiLabelVisible, arrivalMenu });
        console.log(`[journey] ${info.project.name} arrival destinationPoiLabelCount=${destinationPoiLabelCount} destinationPoiLabelVisible=${destinationPoiLabelVisible} pills=${JSON.stringify(arrivalMenu)}`);
      }
      await expect(menu.locator(".guide-prev")).toBeVisible();
      await expect(menu.getByRole("button", { name: /^(End guide|ガイド終了)$/ })).toBeVisible();
      await expect.poll(() => page.evaluate(() => {
        const badge = document.querySelector(".greybox-legend")!.getBoundingClientRect();
        const buttons = [...document.querySelectorAll(".arrival-menu button")];
        return badge.left >= 0 && badge.top >= 0 && badge.right <= innerWidth && badge.bottom <= innerHeight && buttons.every(button => {
          const r = button.getBoundingClientRect();
          return badge.right <= r.left || badge.left >= r.right || badge.bottom <= r.top || badge.top >= r.bottom;
        });
      }), { message: "arrival badge inside viewport and clear of menu buttons" }).toBe(true);
      const badge = await page.locator(".greybox-legend").evaluate(el => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      });
      const rects = await menu.locator("button").evaluateAll(buttons => buttons.map(button => {
        const r = button.getBoundingClientRect();
        return { text: button.textContent, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight };
      }));
      console.log(`[journey] ${info.project.name} ${reelMode} arrival menu rectangles: ${JSON.stringify(rects)} badge: ${JSON.stringify(badge)} card widths: ${JSON.stringify({ closed: closedCard.width, open: openCard.width })}`);
      for (const r of rects) expect(r.left >= 0 && r.top >= 0 && r.right <= r.width && r.bottom <= r.height, `arrival menu outside viewport: ${JSON.stringify(rects)}`).toBe(true);
      await more.click();
      await expect(menu).toBeHidden();
      if (info.project.name === "phone-chromium") {
        for (const bottom of [true, false]) {
          // Pin the requested anchor while the placement loop re-checks the new HUD height.
          const anchor = await page.evaluateHandle(bottom => {
            const root = document.querySelector(".app")!;
            const previousBottom = root.classList.contains("arrival-bottom"), left = root.classList.contains("arrival-left");
            const pin = () => {
              if (root.classList.contains("arrival-bottom") !== bottom) root.classList.toggle("arrival-bottom", bottom);
              if (root.classList.contains("arrival-left") !== left) root.classList.toggle("arrival-left", left);
            };
            pin();
            const observer = new MutationObserver(pin);
            observer.observe(root, { attributes: true, attributeFilter: ["class"] });
            return { root, observer, previousBottom, left };
          }, bottom);
          const boxes = async () => {
            await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
            return page.evaluate(() => {
              const rect = (selector: string) => {
                const r = document.querySelector(selector)!.getBoundingClientRect();
                return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
              };
              return { card: rect(".hud-instruction"), more: rect(".arrival-controls .guide-more"), cat: (window as any).__gteki.scanProbe().explorer.catScreenBox() };
            });
          };
          try {
            const closed = await boxes();
            fs.writeFileSync(path.join(out, `arrival-${bottom ? "bottom" : "top"}-closed.png`), Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false })).data, "base64"));
            await more.click();
            await expect(menu).toBeVisible();
            const opened = await boxes();
            fs.writeFileSync(path.join(out, `arrival-${bottom ? "bottom" : "top"}-open.png`), Buffer.from((await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false })).data, "base64"));
            await more.click();
            await expect(menu).toBeHidden();
            const reclosed = await boxes();
            const states = [closed, opened, reclosed];
            for (let i = 0; i < states.length; i++) {
              const { card, cat } = states[i]!;
              expect(cat, "arrival cat box").not.toBeNull();
              expect(card.right <= cat.left || card.left >= cat.right || card.bottom <= cat.top || card.top >= cat.bottom, `arrival ${bottom ? "bottom" : "top"} card/cat overlap in state ${i}`).toBe(true);
              for (let j = i + 1; j < states.length; j++) for (const box of ["card", "more"] as const) for (const edge of ["left", "right", "top", "bottom"] as const) {
                expect(Math.abs(states[i]![box][edge] - states[j]![box][edge]), `arrival ${bottom ? "bottom" : "top"} ${box}.${edge} moved between states ${i}/${j}`).toBeLessThanOrEqual(2);
              }
            }
          } finally {
            await anchor.evaluate(({ root, observer, previousBottom, left }) => {
              observer.disconnect();
              root.classList.toggle("arrival-bottom", previousBottom);
              root.classList.toggle("arrival-left", left);
            });
            await anchor.dispose();
          }
        }
      }
      if (reelMode === "next") {
        await more.click();
        await menu.locator(".guide-prev").click();
        expect(await page.evaluate(() => (window as any).__gteki.arrivalFrame().shot)).toBe(false);
        await page.evaluate(() => (window as any).__gteki.scanProbe().explorer.setGuidePaused(true));
        await page.evaluate(() => (window as any).__gteki.seekGuide(Infinity));
        await hooks.simulate(page, 3);
        expect(await page.evaluate(() => (window as any).__gteki.arrivalFrame().shot)).toBe(true);
      }
    }
    j12.push((await frameTimes("end")).timing);
    // Finish the arrival controls before resuming continuous SwiftShader rendering.
    if (arrived) {
      await page.locator(".arrival-controls .guide-more").click();
      await page.locator(".arrival-menu").getByRole("button", { name: /^(End guide|ガイド終了)$/ }).click();
      await expect.poll(() => hooks.mode(page)).toBe("walk");
      cuesBefore = await page.evaluate(() => (window as any).__gteki.audio()?.station?.train?.cues ?? null);
      cuesAfter = cuesBefore;
      if (cuesBefore !== null) {
        await hooks.simulate(page, 210); waitedS = 210;
        cuesAfter = await page.evaluate(() => (window as any).__gteki.audio()?.station?.train?.cues ?? null);
      }
    }
  } finally { await page.evaluate(() => (window as any).__gteki.holdFrames(false)); }
  for (const sample of samples) expect(sample.legend, `badge visible at sample ${sample.index}`).toBe(true);
  for (const sample of samples.filter(s => !s.arrival)) {
    expect(sample.overlayText.join(" "), `J8 visible text #${sample.index}`).not.toMatch(/Run ≈|GL[–-]B1 landing|unknown/i);
  }
  const overlayTolerancePct = 1;
  const threshold = info.project.name.startsWith("phone") ? config.thresholds.overlayPctPhone : config.thresholds.overlayPctDesktop;
  const rules = [ { row: "J5", metric: "voidRatio", limit: config.thresholds.voidRatio }, { row: "J5", metric: "nearBlack", limit: config.thresholds.nearBlack }, { row: "J5", metric: "nearClip", limit: config.thresholds.nearClip }, { row: "J6", metric: "catVisible", limit: config.thresholds.catVisibleMin }, { row: "J8", metric: "overlayPct", limit: threshold }, { row: "J9", metric: "overlayPct", limit: threshold } ];
  const j5Samples = [...extraJ5, ...samples.filter(s => !s.arrival).map(({ index, simT, s, voidRatio, nearBlack, nearClip, sceneQuery }) => ({ index, simT, s, voidRatio, nearBlack, nearClip, sceneQuery }))].sort((a, b) => a.simT - b.simT);
  const j5Coverage = {
    sampleCount: j5Samples.length,
    maxGapM: j5Samples.reduce((max, sample, i) => Math.max(max, sample.s - (j5Samples[i - 1]?.s ?? 0)), 0),
    samples: j5Samples,
  };
  const summary: Record<string, any> = {}, unknown: string[] = [];
  for (const row of ["J5", "J6", "J8", "J9"]) {
    const rowSamples = row === "J5" ? j5Samples : samples.filter(s => row === "J9" ? s.arrival : !s.arrival);
    const checks = rules.filter(r => r.row === row).flatMap(r => rowSamples.map(s => {
      const value = s[r.metric] as number, failed = r.metric === "catVisible" ? value < r.limit : value > r.limit;
      const known = s.index !== undefined && config.known.some(k => (k.mode ?? "default") === reelMode && k.project === info.project.name && k.metric === r.metric && k.row === row && s.index >= k.from && s.index <= k.to && (!k.maxValues || value <= k.maxValues[s.index - k.from]! + overlayTolerancePct));
      return { index: s.index, s: s.s, metric: r.metric, value, failed, known, severity: r.metric === "catVisible" ? r.limit - value : value - r.limit };
    }));
    const failed = checks.filter(c => c.failed); const worst = [...checks].sort((a, b) => b.severity - a.severity).slice(0, 3);
    unknown.push(...failed.filter(c => !c.known).map(c => `${row} ${c.metric} ${c.index === undefined ? `at ${c.s.toFixed(2)} m` : `#${c.index}`}=${c.value.toFixed(3)}`));
    const failingReel = failed.filter(c => c.index !== undefined);
    summary[row] = { status: failed.some(c => !c.known) ? "fail" : failed.length ? "known" : "pass", worst, failingSampleIndexes: [...new Set(failingReel.map(c => c.index))] };
    for (const c of failingReel) samples[c.index].failed ??= [], samples[c.index].failed.push(`${row} ${c.metric}=${c.value.toFixed(3)}`);
  }
  for (const k of config.known.filter(k => (k.mode ?? "default") === reelMode && k.project === info.project.name)) {
    const r = rules.find(r => r.row === k.row && r.metric === k.metric)!;
    if (!samples.some(s => s.index >= k.from && s.index <= k.to && (k.row === "J9" ? s.arrival : !s.arrival) && (k.metric === "catVisible" ? s[k.metric] < r.limit : s[k.metric] > r.limit))) console.log(`${k.row} ${k.metric} ${k.from}-${k.to}: now passes, remove the entry`);
  }
  const escalators = samples.filter(s => !s.arrival && s.mode === "escalator");
  const locks = escalators.map(s => s.camera.lock as number), axes = escalators.map(s => s.axisDeg as number);
  const rides = samples.filter(s => s.camera.lock >= 0.99 && s.ride && s.ride.leftM >= 6);
  const cats = rides.filter(s => s.ride.cat);
  const j7 = { rideCount: rides.length, farEndY: median(rides.map(s => s.ride.farEndY)), catHeight: median(cats.map(s => s.ride.cat.y1 - s.ride.cat.y0)), feetY: median(cats.map(s => s.ride.cat.y1)), catX: median(cats.map(s => s.ride.cat.x)), count: escalators.length, lockMin: locks.length ? Math.min(...locks) : null, lockMedian: median(locks), axisDegMax: axes.length ? Math.max(...axes) : null, axisDegMedian: median(axes), lockBelow099: escalators.filter(s => s.camera.lock < 0.99).map(s => s.index) };
  const audioRecords = samples.map(s => s.audio?.station as ReturnType<NonNullable<StationScene["audioInfo"]>> | null | undefined);
  const ambienceByZone: Record<string, NonNullable<NonNullable<(typeof audioRecords)[number]>["ambience"]>[]> = {};
  for (const record of audioRecords) {
    if (!record?.ambience) continue;
    const controls = ambienceByZone[record.zone] ??= [];
    if (!controls.some(value => JSON.stringify(value) === JSON.stringify(record.ambience))) controls.push(record.ambience);
  }
  const zoneControls = Object.values(ambienceByZone);
  const trains = audioRecords.flatMap(record => record?.train ? [record.train] : []);
  const trainDistances = trains.flatMap(train => train.listenerDistance === null ? [] : [train.listenerDistance]);
  const surfaceFloor = samples[0]?.floorId, platformFloor = samples.find(s => s.arrival)?.floorId;
  const depthBands = [samples.filter(s => s.floorId === surfaceFloor), samples.filter(s => s.floorId !== surfaceFloor && s.floorId !== platformFloor), samples.filter(s => s.floorId === platformFloor)];
  const signatures = depthBands.map(band => {
    const counts = new Map<string, number>();
    for (const sample of band) {
      const a = sample.audio?.station?.ambience;
      if (a) { const key = JSON.stringify([a.wetGain.toFixed(2), Math.round(a.wetLowpassHz / 100), a.streetGain.toFixed(2)]); counts.set(key, (counts.get(key) ?? 0) + 1); }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  });
  const depth = { status: samples.every(s => s.audio?.state === "running" && !s.audio?.muted) && signatures.every(Boolean) && new Set(signatures).size === 3 ? "pass" : "fail", signatures };
  const activeEscalators = escalators.filter(s => s.audio?.station?.escalator?.gain > 0 && s.audio.station.escalator.nearestDistance <= 3).length;
  const escalatorShare = escalators.length ? activeEscalators / escalators.length : 0;
  const escalator = { status: escalatorShare >= 0.8 ? "pass" : "fail", active: activeEscalators, count: escalators.length, share: escalatorShare };
  const train = { status: cuesBefore !== null && cuesAfter !== null && cuesAfter > cuesBefore ? "pass" : "fail", waitedS, cuesBefore, cuesAfter };
  const j11 = {
    check: { status: [depth, escalator, train].every(part => part.status === "pass") ? "pass" : "fail", depth, escalator, train },
    ambience: {
      byZone: ambienceByZone,
      differsAcrossZones: zoneControls.length < 2 ? null : zoneControls.some((controls, i) => zoneControls.slice(i + 1).some(other => controls.some(a => other.some(b => JSON.stringify(a) !== JSON.stringify(b))))),
    },
    escalatorActive: audioRecords.flatMap(record => record?.escalator ? [record.escalator] : []).at(-1) ?? null,
    trainActive: trains.length ? { share: trains.filter(train => train.gain > 0).length / samples.length, minListenerDistance: trainDistances.length ? Math.min(...trainDistances) : null } : null,
  };
  const j14 = () => ({ consoleErrors: [...consoleErrors], pageErrors: [...pageErrors], failedRequests: [...failedRequests] });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: process.env.GTEKI_ROOT, encoding: "utf8" }).trim();
  const coldOpen = JSON.parse(fs.readFileSync(path.join(out, "cold-open.json"), "utf8"));
  const hasSceneFailure = samples.some(s => s.sceneQuery) || extraJ5.some(s => s.sceneQuery);
  const journey = { sha, project: info.project.name, reelMode, timeBand, tier, renderer, rendererCounters, coldOpen, samples, summary, j4, j5Coverage, j7, j11, j12, j14: j14(), unknown, ...(!hasSceneFailure && { sceneQueryExample: { index: 0, forced: true, sceneQuery: sceneQueryExample } }) };
  fs.writeFileSync(path.join(out, "journey.json"), JSON.stringify(journey, null, 2));
  const lines = [`## Journey ${info.project.name}${reelMode === "next" ? " (?next=1)" : ""}`, ...Object.entries(summary).map(([row, s]: [string, any]) => `- ${row}: ${s.status}; worst ${s.worst.map((v: any) => `${v.index === undefined ? `${v.s.toFixed(2)} m` : `#${v.index}`} ${v.metric}=${v.value.toFixed(3)}`).join(", ")}; failing reel frames: ${s.failingSampleIndexes.join(", ") || "none"}`)];
  lines.push(`- J5 coverage: ${j5Coverage.sampleCount} samples, max path gap ${j5Coverage.maxGapM.toFixed(3)} m`);
  lines.push(`- J7 (report): escalator samples ${j7.count}; lock min ${j7.lockMin ?? "none"} median ${j7.lockMedian ?? "none"}; axisDeg max ${j7.axisDegMax ?? "none"} median ${j7.axisDegMedian ?? "none"}; lock < 0.99 at: ${j7.lockBelow099.join(", ") || "none"}; rides ${j7.rideCount}; farEndY ${j7.farEndY ?? "none"}; catHeight ${j7.catHeight ?? "none"}; feetY ${j7.feetY ?? "none"}; catX ${j7.catX ?? "none"}`);
  lines.push(`- J4 (report): ${JSON.stringify(j4)}`, `- J11: ${j11.check.status}; depth ${depth.status}; escalator ${escalator.status}; train ${train.status}; ${JSON.stringify(j11)}`, `- J12 (report): ${JSON.stringify(j12)}`, `- J14 (report): ${JSON.stringify(j14())}`);
  const noLegend = samples.filter(s => !s.legend).map(s => s.index);
  lines.push(`- J13 (report): badge on screen in ${samples.length - noLegend.length} / ${samples.length} samples; missing at: ${noLegend.join(", ") || "none"}`);
  const unknownReport = unknown.join(", ") || "none";
  lines.push(`- Unknown regressions: ${unknownReport}`);
  console.log(`[journey] ${info.project.name} unknown regressions: ${unknownReport}`);
  const medians = ["simMs", "shotMs", "sceneMs", "probeMs", "imageMs"].map(key => {
    const values = samples.map(s => s[key] as number).sort((a, b) => a - b), mid = Math.floor(values.length / 2);
    return `${key}=${values.length % 2 ? values[mid] : (values[mid - 1]! + values[mid]!) / 2}`;
  });
  lines.push("", "### Renderer counters (median of 5 displayed frames)", "", "| View | Guide distance (m) | Draw calls | Triangles |", "| --- | ---: | ---: | ---: |");
  for (const { view, s, drawCalls, triangles } of rendererCounters) lines.push(`| ${view} | ${s.toFixed(2)} | ${drawCalls} | ${triangles} |`);
  lines.push("", `- Renderer sampling elapsed: ${rendererCounters.reduce((ms, view) => ms + view.elapsedMs, 0)} ms`, `- Phase medians (ms): ${medians.join(", ")}`);
  fs.writeFileSync(path.join(out, "summary.md"), lines.join("\n"));
  const sheetsStart = Date.now();
  for (let start = 0; start < samples.length; start += 12) {
    const frames = samples.slice(start, start + 12).map(s => ({ ...s, data: fs.readFileSync(path.join(out, `${String(s.index).padStart(3, "0")}.png`)).toString("base64") }));
    const jpg = await page.evaluate(async (frames) => {
      const images = await Promise.all(frames.map(async (f: any) => { const img = new Image(); img.src = `data:image/png;base64,${f.data}`; await img.decode(); return img; }));
      const w = Math.min(480, images[0]!.width), h = Math.round(images[0]!.height * w / images[0]!.width), cv = document.createElement("canvas"); cv.width = w * 4; cv.height = (h + 48) * 3;
      const ctx = cv.getContext("2d")!; ctx.fillStyle = "#111"; ctx.fillRect(0, 0, cv.width, cv.height); ctx.fillStyle = "white"; ctx.font = "14px sans-serif";
      frames.forEach((f: any, i: number) => { const x = i % 4 * w, y = Math.floor(i / 4) * (h + 48); ctx.drawImage(images[i]!, x, y, w, h); ctx.fillText(`#${f.index} ${f.simT}s ${f.floorId}`, x + 4, y + h + 16, w - 8); ctx.fillText((f.failed ?? []).join(" "), x + 4, y + h + 34, w - 8); });
      return cv.toDataURL("image/jpeg", 0.8).split(",")[1];
    }, frames);
    fs.writeFileSync(path.join(out, `sheet-${String(start / 12 + 1).padStart(2, "0")}.jpg`), Buffer.from(jpg!, "base64"));
  }
  fs.appendFileSync(path.join(out, "summary.md"), `; sheetsMs=${Date.now() - sheetsStart}; wallMs=${Date.now() - wallStart}\n`);
  if (reelMode === "next" && arrived) {
    const sample = samples.find((s) => s.arrival)!;
    const frame = sample.arrivalFrame;
    expect.soft(sample.destinationPoiLabelVisible, "destination POI label hidden behind arrival card").toBe(false);
    expect.soft(sample.arrivalMenu.length, "arrival menu pills measured").toBeGreaterThan(0);
    for (const pill of sample.arrivalMenu) expect.soft(pill.contrastRatio, `${pill.text} text/fill contrast over white`).toBeGreaterThanOrEqual(4.5);
    expect.soft(frame.shot, "authored arrival shot").toBe(true);
    expect.soft(frame.boardRect, "name board in frame").not.toBeNull();
    if (frame.boardRect) {
      expect.soft(frame.boardRect.x0).toBeGreaterThanOrEqual(-1);
      expect.soft(frame.boardRect.x1).toBeLessThanOrEqual(1);
      expect.soft(frame.boardRect.y0).toBeGreaterThanOrEqual(-1);
      expect.soft(frame.boardRect.y1).toBeLessThanOrEqual(1);
      if (!info.project.name.startsWith("phone")) expect.soft(frame.boardRect.y1).toBeGreaterThanOrEqual(0.33);
      if (!info.project.name.startsWith("phone")) expect.soft(frame.boardRect.x1 - frame.boardRect.x0).toBeGreaterThanOrEqual(0.16);
    }
    if (info.project.name.startsWith("phone")) {
      expect.soft(Math.abs(frame.camera.heading - 165), "phone arrival heading").toBeLessThanOrEqual(1);
      expect.soft(Math.abs(frame.camera.pitch - (-8)), "phone arrival pitch").toBeLessThanOrEqual(1);
    }
    else expect.soft(frame.edgeInFrame, "at least one metre of platform edge in frame").toBe(true);
    expect.soft(sample.catVisible).toBeGreaterThanOrEqual(config.thresholds.catVisibleMin);
    expect.soft(sample.catOccluder, "no NPC in front of the cat at arrival").not.toBe("npc");
    expect.soft(sample.voidRatio).toBeLessThanOrEqual(config.thresholds.voidRatio);
    expect.soft(sample.nearBlack).toBeLessThanOrEqual(config.thresholds.nearBlack);
    expect.soft(sample.nearClip).toBeLessThanOrEqual(config.thresholds.nearClip);
  }
  expect(arrived, "guide arrived within 260 simulated seconds").toBe(true);
  expect(j5Coverage.maxGapM, "maximum J5 gap along the guide path").toBeLessThanOrEqual(maxJ5GapM);
  expect(samples.length, "at least 30 samples").toBeGreaterThanOrEqual(30);
  journey.j14 = j14();
  fs.writeFileSync(path.join(out, "journey.json"), JSON.stringify(journey, null, 2));
  const summaryPath = path.join(out, "summary.md");
  fs.writeFileSync(summaryPath, fs.readFileSync(summaryPath, "utf8").replace(/^- J14 \(report\):.*$/m, `- J14 (report): ${JSON.stringify(journey.j14)}`));
});
