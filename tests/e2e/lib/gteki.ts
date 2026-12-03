import fs from "node:fs";
import path from "node:path";
import { expect, type Page, type TestInfo } from "@playwright/test";

/** Station keys under test; both have independent acceptance records. */
export const STATIONS = ["ikebukuro", "shinjuku"] as const;
export type StationKey = (typeof STATIONS)[number];

export const ARTIFACTS = path.resolve(import.meta.dirname, "../artifacts");

export interface Vec3 { x: number; y: number; z: number }

/**
 * Injected before any page script: counts WebGL draw calls between animation frames and records
 * frame intervals, so performance numbers come from the real render loop rather than app hooks.
 */
export const PROBE_SCRIPT = `(() => {
  const st = { frames: [], draws: [], cur: 0, errors: [], gl: null };
  window.__qa = st;
  const wrap = (C) => {
    if (!C) return;
    for (const fn of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "drawRangeElements"]) {
      const orig = C.prototype[fn];
      if (!orig) continue;
      C.prototype[fn] = function (...a) { st.cur++; return orig.apply(this, a); };
    }
  };
  wrap(self.WebGL2RenderingContext);
  wrap(self.WebGLRenderingContext);
  const gc = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const ctx = gc.call(this, type, ...rest);
    if (ctx && !st.gl && /webgl/.test(String(type))) {
      try {
        const ext = ctx.getExtension("WEBGL_debug_renderer_info");
        st.gl = { type, vendor: ext ? ctx.getParameter(ext.UNMASKED_VENDOR_WEBGL) : ctx.getParameter(ctx.VENDOR), renderer: ext ? ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER), maxTexture: ctx.getParameter(ctx.MAX_TEXTURE_SIZE) };
      } catch (e) { st.gl = { type, error: String(e) }; }
    }
    return ctx;
  };
  let last = performance.now();
  const loop = (t) => {
    st.frames.push(t - last); st.draws.push(st.cur); st.cur = 0; last = t;
    if (st.frames.length > 30000) { st.frames.splice(0, 15000); st.draws.splice(0, 15000); }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  // Every toast the user is shown, with time: transient feedback (arrival, scene fallback) is never missed.
  st.toasts = [];
  addEventListener("DOMContentLoaded", () => {
    let last = "";
    new MutationObserver(() => {
      const t = document.querySelector(".toast.show");
      const text = t ? (t.textContent || "").trim() : "";
      if (text && text !== last) st.toasts.push({ t: performance.now(), text });
      last = text;
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
  });
  addEventListener("error", (e) => st.errors.push(String(e.message)));
  addEventListener("unhandledrejection", (e) => st.errors.push("unhandledrejection: " + String(e.reason)));
})();`;

export interface Diagnostics { console: string[]; pageErrors: string[]; failedRequests: string[] }

export async function installBootFrameProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as any;
    w.__bootFrames = [];
    const frame = (t: number) => {
      w.__bootFrames.push(t);
      if (w.__bootReadyAt === undefined && w.__gteki?.phase() === "ready") w.__bootReadyAt = t;
      const card = document.querySelector<HTMLElement>(".boot-card");
      if (w.__bootFrames.length < 2000 && !(card && card.hidden)) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

export async function waitBootLift(page: Page, info: TestInfo): Promise<void> {
  const card = page.locator(".boot-card");
  const coldOpen = await card.count() > 0;
  await expect(card).toBeHidden({ timeout: 30_000 });
  const timing = await page.evaluate(() => {
    const walk = performance.getEntriesByName("boot-walk")[0]?.startTime;
    const lift = performance.getEntriesByName("boot-lift")[0]?.startTime;
    const w = window as any;
    if (walk === undefined || lift === undefined) return null;
    const frames: number[] = w.__bootFrames.filter((t: number) => t >= walk && t <= lift);
    const intervals = frames.slice(1).map((t, i) => Math.round(t - frames[i]));
    return { readyToWalkMs: Math.round(walk - w.__bootReadyAt), walkToLiftMs: Math.round(lift - walk), frames: frames.length, maxDtMs: Math.max(0, ...intervals), dtMs: intervals.slice(0, 20).join(",") };
  });
  if (coldOpen) expect(timing, "cold open must record boot-walk and boot-lift marks").not.toBeNull();
  if (timing) console.log(`[boot-lift] ${info.project.name} ${path.basename(info.file)}: readyToWalkMs=${timing.readyToWalkMs} walkToLiftMs=${timing.walkToLiftMs} frames=${timing.frames} maxDtMs=${timing.maxDtMs} dtMs=${timing.dtMs}`);
}

/** Collect console errors/warnings, uncaught errors and failed requests for the whole test. */
export function watch(page: Page): Diagnostics {
  const d: Diagnostics = { console: [], pageErrors: [], failedRequests: [] };
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") d.console.push(`[${m.type()}] ${m.text()}`); });
  page.on("pageerror", (e) => d.pageErrors.push(e.message));
  page.on("requestfailed", (r) => d.failedRequests.push(`${r.failure()?.errorText ?? "failed"} ${r.url()}`));
  page.on("response", (r) => { if (r.status() >= 400) d.failedRequests.push(`${r.status()} ${r.url()}`); });
  return d;
}

/** Open a station through the public URL and wait until its scene (or its L0 fallback) is ready. */
export async function openStation(page: Page, key: StationKey, query = ""): Promise<{ loadMs: number; phase: string }> {
  // Keep first-visit onboarding out of specs unless a test opts into it explicitly.
  await page.addInitScript(() => { try { localStorage.setItem("gteki.firstRunDone", "1"); } catch {} });
  await page.addInitScript(PROBE_SCRIPT);
  const t0 = Date.now();
  await page.goto(`/?open=search&station=${key}&lang=en${query}`);
  // Poll on a timer, not on animation frames: under SwiftShader a frame can take seconds while shaders compile (#647).
  await page.waitForFunction(() => typeof (window as any).__gteki?.phase === "function", null, { timeout: 30_000, polling: 250 });
  await page.waitForFunction(() => (window as any).__gteki.phase() === "ready", null, { timeout: 120_000, polling: 250 });
  const loadMs = Date.now() - t0;
  // Spawn chips render only once the station is ready; they are the user-visible readiness signal.
  await expect(page.locator(".chips .chip").first()).toBeAttached();
  await settleFrames(page, `open ${key}`);
  return { loadMs, phase: await page.evaluate(() => (window as any).__gteki.phase()) };
}

/**
 * Wait until the page draws frames again at a normal pace: the last 3 frames each under 1 s. Right after a station
 * is ready (or a new floor comes into view) SwiftShader compiles shaders on the main thread and single frames take
 * seconds; a click dispatched then waits for its input to be handled and can outlast the 15 s action timeout (#647).
 * Polls on a timer, gives up after 60 s without failing, and logs how long it waited as [frame-settle].
 */
export async function settleFrames(page: Page, label: string, capMs = 60_000): Promise<number> {
  const t0 = Date.now();
  const mark = await page.evaluate(() => (window as any).__qa?.frames?.length ?? 0);
  const settled = await page.waitForFunction((from) => {
    const frames: number[] = (window as any).__qa?.frames ?? [];
    const recent = frames.slice(Math.max(from, frames.length - 3));
    return recent.length >= 3 && recent.every((ms) => ms < 1000);
  }, mark, { timeout: capMs, polling: 250 }).then(() => true, () => false);
  const waited = Date.now() - t0;
  // At the cap, log the latest frame intervals so the threshold can be checked against what SwiftShader really does.
  const lastFramesMs = settled ? undefined : await page.evaluate(() => ((window as any).__qa?.frames ?? []).slice(-5).map((ms: number) => Math.round(ms)));
  console.log(`[frame-settle] ${JSON.stringify({ label, waitedMs: waited, settled, lastFramesMs })}`);
  return waited;
}

/** Every toast text shown since page load (recorded by the probe's observer). */
export async function toasts(page: Page): Promise<string[]> {
  return page.evaluate(() => ((window as any).__qa?.toasts ?? []).map((x: { text: string }) => x.text));
}

/** Text of the first match, or null when absent (never waits for an element to appear). */
export async function textIf(page: Page, selector: string): Promise<string | null> {
  const l = page.locator(selector).first();
  return (await l.count()) ? l.textContent() : null;
}

export const hooks = {
  route: (page: Page) => page.evaluate(() => (window as any).__gteki.route()),
  instructions: (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__gteki.instructions()),
  mode: (page: Page): Promise<string> => page.evaluate(() => (window as any).__gteki.mode()),
  avatar: (page: Page): Promise<Vec3> => page.evaluate(() => (window as any).__gteki.avatar()),
  sceneInfo: (page: Page) => page.evaluate(() => (window as any).__gteki.sceneInfo()),
  /** Station-ENU points to canvas-relative CSS pixels with the camera as last rendered. */
  projectEnu: (page: Page, pts: Vec3[]): Promise<{ x: number; y: number; behind: boolean }[]> => page.evaluate((p) => (window as any).__gteki.projectEnu(p), pts),
  /** Face sizes recorded by the sign builder (id, side, scale, widthM, heightM, canvasPx). */
  signFaces: (page: Page): Promise<{ id: string; side: "front" | "back"; scale: number; widthM: number; heightM: number; canvasPx: { w: number; h: number } }[]> => page.evaluate(() => (window as any).__gteki.signFaces()),
  simulate: (page: Page, seconds: number, keys: string[] = []): Promise<Vec3> =>
    page.evaluate(([s, k]) => (window as any).__gteki.simulate(s, k), [seconds, keys] as const),
  setOrigin: (page: Page, id: string) => page.evaluate((x) => (window as any).__gteki.setOrigin(x), id),
  setDestination: (page: Page, id: string) => page.evaluate((x) => (window as any).__gteki.setDestination(x), id),
  setProfile: (page: Page, p: Record<string, boolean>) => page.evaluate((x) => (window as any).__gteki.setProfile(x), p),
  walkFromNode: (page: Page, id: string): Promise<boolean> => page.evaluate((x) => (window as any).__gteki.walkFromNode(x), id),
  quality: (page: Page): Promise<string> => page.evaluate(() => (window as any).__gteki.quality()),
  guideControls: (page: Page): Promise<{ paused: boolean; tier: string; speed: number }> => page.evaluate(() => (window as any).__gteki.guideControls()),
};

/** Pick an endpoint the way a user does: type into the field and click a search result by its visible text (name or its description subtitle, #595). */
export async function chooseBySearch(page: Page, which: "from" | "to", query: string, resultName: string | RegExp, capturePath?: string): Promise<void> {
  const entry = page.locator(".panel-entry");
  if (await entry.isVisible()) await entry.click();
  const input = page.locator(`#gteki-${which}`);
  await input.click();
  await input.fill("");
  await input.pressSequentially(query, { delay: 40 });
  const result = page.locator(`.field-${which} .results button.result`).filter({ has: page.locator(".result-name, .result-note", { hasText: resultName }) }).first();
  await expect(result).toBeVisible();
  if (capturePath) await page.screenshot({ path: capturePath });
  await result.click();
}

/** Mean/stdev luminance of a screenshot, decoded in the page (no image dependencies in Node). */
export async function imageStats(page: Page, png: Buffer): Promise<{ mean: number; std: number; clippedWhite: number; nearBlack: number; ms: number }> {
  return page.evaluate(async (b64) => {
    const started = performance.now();
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    const w = (c.width = Math.min(img.width, 480));
    const h = (c.height = Math.round((img.height * w) / img.width));
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    let s = 0, s2 = 0, white = 0, black = 0;
    const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!;
      s += l; s2 += l * l;
      if (l >= 250) white++;
      if (l <= 12) black++;
    }
    const mean = s / n;
    return { mean, std: Math.sqrt(Math.max(0, s2 / n - mean * mean)), clippedWhite: white / n, nearBlack: black / n, ms: performance.now() - started };
  }, png.toString("base64"));
}

/** Frame-time and draw-call summary from the injected probe over the last `seconds`. */
export async function perfWindow(page: Page, seconds: number) {
  await page.evaluate(() => { const q = (window as any).__qa; q.frames.length = 0; q.draws.length = 0; });
  await page.waitForTimeout(seconds * 1000);
  return page.evaluate(() => {
    const q = (window as any).__qa;
    const f = [...q.frames].filter((x: number) => x > 0).sort((a: number, b: number) => a - b);
    const zeroDrawFrames = q.draws.filter((x: number) => x === 0).length;
    const d = [...q.draws].filter((x: number) => x > 0).sort((a: number, b: number) => a - b);
    const pct = (a: number[], p: number) => a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null;
    const total = f.reduce((s: number, x: number) => s + x, 0);
    const mem = (performance as any).memory;
    return {
      frames: f.length,
      fps: total ? Math.round((f.length / total) * 1000 * 10) / 10 : null,
      frameMsP50: pct(f, 0.5), frameMsP95: pct(f, 0.95), frameMsMax: f.at(-1) ?? null,
      longFrames50ms: f.filter((x: number) => x > 50).length,
      drawCallsP50: pct(d, 0.5), drawCallsMax: d.at(-1) ?? null,
      jsHeapMB: mem ? Math.round(mem.usedJSHeapSize / 1048576) : null,
      zeroDrawFrames,
      // Software rasterisers make every number above meaningless for device performance.
      gpuValid: Boolean(q.gl?.renderer) && !/SwiftShader|llvmpipe|Software/i.test(String(q.gl?.renderer)),
      gl: q.gl,
    };
  });
}

/** Overlap of floating POI labels with the app's own UI (labels must never cover controls). */
export async function labelUiOverlaps(page: Page) {
  return page.evaluate(() => {
    // .credit-line: the persistent data-credit strip (#187), absent on builds without it.
    const ui = [".topbar", ".panel", ".sheet.open", ".hud", ".credit-line"].flatMap((sel) => [...document.querySelectorAll<HTMLElement>(sel)]).filter((e) => e.offsetParent !== null);
    const labels = [...document.querySelectorAll<HTMLElement>(".gteki-labels > *")].filter((e) => e.style.display !== "none" && e.getBoundingClientRect().width > 0);
    const hits: { label: string; over: string; labelOnTop: boolean }[] = [];
    for (const l of labels) {
      const r = l.getBoundingClientRect();
      if (r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight) continue;
      for (const u of ui) {
        const q = u.getBoundingClientRect();
        const ix = Math.min(r.right, q.right) - Math.max(r.left, q.left);
        const iy = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top);
        if (ix > 2 && iy > 2) {
          const cx = Math.max(r.left, q.left) + ix / 2, cy = Math.max(r.top, q.top) + iy / 2;
          const top = document.elementFromPoint(cx, cy);
          hits.push({ label: l.textContent?.trim() ?? "", over: u.className, labelOnTop: Boolean(top && l.contains(top)) });
        }
      }
    }
    let pairs = 0;
    const rects = labels.map((l) => l.getBoundingClientRect()).filter((r) => r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight);
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i]!, b = rects[j]!;
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 4 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4) pairs++;
    }
    // Spread of on-screen label anchors (rect centres, the CSS2D anchor) as a share of the viewport's shorter side:
    // a cheap proxy for how much of the screen the station's POIs span (overview framing, #109).
    const xs = rects.map((r) => r.left + r.width / 2), ys = rects.map((r) => r.top + r.height / 2);
    const spread = rects.length > 1 ? Math.round((Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / Math.min(innerWidth, innerHeight)) * 100) / 100 : 0;
    return { visibleLabels: rects.length, labelLabelOverlaps: pairs, labelSpread: spread, uiOverlaps: hits };
  });
}

// ---- Station data on disk (the candidate under test) ---------------------------------

export interface GraphNode { id: string; floorId: string; position: { x: number; y: number; z: number | null }; renderZ?: number }
export interface GraphEdge { id: string; from: string; to: string; direction: string; mode: string; lengthM?: number; geometry?: { x: number; y: number; z: number | null }[] }

export function stationData(key: StationKey) {
  const root = process.env.GTEKI_ROOT;
  if (!root) throw new Error("GTEKI_ROOT must point at the candidate checkout");
  const dir = path.join(root, "stations", key, "gteki");
  const graph = JSON.parse(fs.readFileSync(path.join(dir, "graph.json"), "utf8")) as { nodes: GraphNode[]; edges: GraphEdge[] };
  const pois = JSON.parse(fs.readFileSync(path.join(dir, "pois.json"), "utf8"));
  const station = JSON.parse(fs.readFileSync(path.join(dir, "station.json"), "utf8"));
  return { graph, pois: (Array.isArray(pois) ? pois : pois.pois) as { id: string; connectorNodeIds: string[]; category: string; paid: boolean | null; names: { lang: string; text: string }[] }[], station };
}

/**
 * Horizontal distance (m) from p to the nearest graph edge whose display height at that point is
 * within dzTol of p.z. A walker that escaped the station through a wall gap ends far from every edge
 * on its level; Infinity means no edge on that level at all.
 */
export function distanceToNetwork(key: StationKey, p: Vec3, dzTol = 2.5): number {
  const { graph, station } = stationData(key);
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const floors = new Map((station.floors as { id: string; renderElevationM?: number }[]).map((f) => [f.id, f]));
  const zOf = (n: GraphNode) => n.position.z ?? n.renderZ ?? floors.get(n.floorId)?.renderElevationM ?? 0;
  let best = Infinity;
  for (const e of graph.edges) {
    const a = nodes.get(e.from), b = nodes.get(e.to);
    if (!a || !b) continue;
    const pts = e.geometry && e.geometry.length >= 2 ? e.geometry : [a.position, b.position];
    const za = zOf(a), zb = zOf(b);
    for (let i = 1; i < pts.length; i++) {
      const s = pts[i - 1]!, t = pts[i]!;
      const vx = t.x - s.x, vy = t.y - s.y, len2 = vx * vx + vy * vy || 1;
      const u = Math.max(0, Math.min(1, ((p.x - s.x) * vx + (p.y - s.y) * vy) / len2));
      const z = za + (zb - za) * ((i - 1 + u) / (pts.length - 1));
      if (Math.abs(p.z - z) > dzTol) continue;
      best = Math.min(best, Math.hypot(p.x - (s.x + u * vx), p.y - (s.y + u * vy)));
    }
  }
  return best;
}

interface PlanSpace { id: string; category: string; restricted: boolean; rings: { x: number; y: number }[][] }
interface PlanLevel { label: string; renderElevationM: number; spaces: PlanSpace[] }
const planCache = new Map<StationKey, { levels: PlanLevel[] } | null>();

function ringContains(ring: { x: number; y: number }[], p: { x: number; y: number }): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * The mapped, unrestricted space (stations/<key>/data/plan.json) that contains p on a level whose
 * renderElevationM is within dzTol of p.z. undefined: the station has no plan, so callers fall back
 * to distanceToNetwork. null: p is in no unrestricted space on its level. A point inside a hole of a
 * space is outside it.
 */
export function mappedSpaceAt(key: StationKey, p: Vec3, dzTol = 2.5): { id: string; category: string; level: string; restricted: false } | null | undefined {
  if (!planCache.has(key)) {
    const root = process.env.GTEKI_ROOT;
    if (!root) throw new Error("GTEKI_ROOT must point at the candidate checkout");
    const file = path.join(root, "stations", key, "data", "plan.json");
    planCache.set(key, fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as { levels: PlanLevel[] }) : null);
  }
  const plan = planCache.get(key);
  if (!plan) return undefined;
  for (const level of plan.levels) {
    if (Math.abs(p.z - level.renderElevationM) > dzTol) continue;
    for (const space of level.spaces) {
      if (space.restricted || !space.rings[0]) continue;
      // rings[0] is the outer boundary; a point inside any further ring (a hole) is outside the space.
      if (ringContains(space.rings[0], p) && !space.rings.slice(1).some((hole) => ringContains(hole, p))) return { id: space.id, category: space.category, level: level.label, restricted: false };
    }
  }
  return null;
}

export interface Waypoint { p: Vec3; zKnown: boolean; mode: string; edgeId: string; stepIndex: number }

interface RouteStepLike { edgeId: string; fromNodeId: string; toNodeId: string; reversed: boolean; mode: string }

/**
 * Waypoints (station ENU) for the exact routed steps, mirroring @gteki/navigation routePolyline:
 * edge geometry reversed when traversed backwards, display heights (surveyed z, else renderZ, else
 * the floor's render elevation) and interior heights interpolated where z is unknown.
 */
export function routeWaypoints(key: StationKey, steps: RouteStepLike[]): Waypoint[] {
  const { graph, station } = stationData(key);
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const edges = new Map(graph.edges.map((e) => [e.id, e]));
  const floors = new Map((station.floors as { id: string; renderElevationM?: number }[]).map((f) => [f.id, f]));
  const dz = (n: GraphNode) => n.position.z !== null ? { z: n.position.z, known: true } : n.renderZ !== undefined ? { z: n.renderZ, known: false } : { z: floors.get(n.floorId)?.renderElevationM ?? 0, known: false };
  const first = nodes.get(steps[0]!.fromNodeId)!;
  const s0 = dz(first);
  const out: Waypoint[] = [{ p: { x: first.position.x, y: first.position.y, z: s0.z }, zKnown: s0.known, mode: steps[0]!.mode, edgeId: steps[0]!.edgeId, stepIndex: 0 }];
  steps.forEach((step, stepIndex) => {
    const from = nodes.get(step.fromNodeId)!, to = nodes.get(step.toNodeId)!;
    const a = dz(from), b = dz(to);
    const edge = edges.get(step.edgeId) as (GraphEdge & { geometryZ?: string }) | undefined;
    const drawn = edge?.geometry && edge.geometry.length >= 2 ? edge.geometry : null;
    const raw = drawn ? [...drawn] : [from.position, to.position];
    if (step.reversed && drawn) raw.reverse();
    const lengths = [0];
    for (let i = 1; i < raw.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(raw[i]!.x - raw[i - 1]!.x, raw[i]!.y - raw[i - 1]!.y));
    const total = lengths.at(-1)! || 1;
    for (let i = 1; i < raw.length; i++) {
      const p = raw[i]!, last = i === raw.length - 1, t = lengths[i]! / total;
      const known = p.z !== null && edge?.geometryZ !== "symbolic" && (last ? b.known : true);
      const z = last ? b.z : p.z !== null ? p.z : a.z + (b.z - a.z) * t;
      out.push({ p: { x: last ? to.position.x : p.x, y: last ? to.position.y : p.y, z }, zKnown: known, mode: step.mode, edgeId: step.edgeId, stepIndex });
    }
  });
  return out;
}

export function save(testInfo: TestInfo, name: string, data: unknown): string {
  const dir = path.join(ARTIFACTS, "evidence", testInfo.project.name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2));
  return file;
}

export function shotPath(testInfo: TestInfo, name: string): string {
  const dir = path.join(ARTIFACTS, "evidence", testInfo.project.name);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, name);
}

export async function overlayGrid(page: Page) {
  return page.evaluate(() => {
    let covered = 0;
    const elements: Record<string, number> = {};
    for (let y = 0; y < 16; y++) for (let x = 0; x < 24; x++) {
      const element = document.elementFromPoint((x + .5) * innerWidth / 24, (y + .5) * innerHeight / 16);
      if (!element?.matches("canvas.gteki-canvas")) {
        covered++;
        const name = element ? `${element.tagName.toLowerCase()}.${Array.from(element.classList).join(".")}` : "none";
        elements[name] = (elements[name] ?? 0) + 1;
      }
    }
    const g = (window as any).__gteki;
    const point = g.projectEnu([g.avatar()])[0];
    return { share: covered / 384, cat: document.elementFromPoint(point.x, point.y)?.matches("canvas.gteki-canvas"), top: Object.entries(elements).sort((a, b) => b[1] - a[1]).slice(0, 5) };
  });
}
