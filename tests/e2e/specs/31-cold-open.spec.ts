import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { ARTIFACTS, installBootFrameProbe, overlayGrid, PROBE_SCRIPT, save, settleFrames, waitBootLift, watch, type Diagnostics } from "../lib/gteki";

type PhaseTimeline = { timeline: { t: number; phase: string }[]; maxRafGapMs: number };
const records = new WeakMap<Page, { diagnostics: Diagnostics; pages: PhaseTimeline[] }>();
// Software-rendered CI loads plus 60 s frame-settle waits run 4+ min per test; the 240 s default tore the browser down (#1376).
test.describe.configure({ timeout: 480_000 });

async function collectTimeline(page: Page): Promise<PhaseTimeline | null> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      page.evaluate(() => (window as any).__coldOpenPhase ?? null),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 2_000); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer!);
  }
}

test.beforeEach(async ({ page }, info) => {
  // Startup errors are expected with WebGL disabled; keep them out of diagnostics.
  const diagnostics = info.title === "no WebGL (J14) @phone"
    ? { console: [], pageErrors: [], failedRequests: [] }
    : watch(page);
  records.set(page, { diagnostics, pages: [] });
  await installBootFrameProbe(page);
  await page.addInitScript(() => {
    const w = window as any;
    const record = w.__coldOpenPhase = { timeline: [], maxRafGapMs: 0 };
    let lastPhase: string | undefined;
    setInterval(() => {
      const phase = w.__gteki?.phase();
      if (phase !== undefined && phase !== lastPhase) {
        record.timeline.push({ t: Math.round(performance.now()), phase });
        lastPhase = phase;
      }
    }, 250);
    let lastFrame: number | undefined;
    const frame = (t: number) => {
      if (lastFrame !== undefined) record.maxRafGapMs = Math.max(record.maxRafGapMs, Math.round(t - lastFrame));
      lastFrame = t;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
});

test.afterEach(async ({ page }, info) => {
  const record = records.get(page)!;
  const current = await collectTimeline(page);
  if (current) record.pages.push(current);
  const timeline = record.pages.flatMap((entry) => entry.timeline);
  const maxRafGapMs = Math.max(0, ...record.pages.map((entry) => entry.maxRafGapMs));
  console.log(`[cold-open-phase] ${info.project.name} ${info.title}: ${timeline.map(({ t, phase }) => `${t}:${phase}`).join(",")} maxRafGapMs=${maxRafGapMs}`);
  if (info.status !== info.expectedStatus) {
    const file = save(info, "diagnostics", { timeline, maxRafGapMs, ...record.diagnostics });
    await info.attach("diagnostics", { path: file, contentType: "application/json" });
  }
});

async function ready(page: Page, url: string, info: TestInfo) {
  const previous = await collectTimeline(page);
  if (previous) records.get(page)!.pages.push(previous);
  await page.addInitScript(PROBE_SCRIPT);
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__gteki?.phase() === "ready", null, { timeout: 120_000, polling: 250 });
  await waitBootLift(page, info);
}

function recordJ14(info: TestInfo, record: Record<string, unknown>) {
  const out = path.join(ARTIFACTS, "journey", info.project.name);
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, "j14.json");
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { j14: {} };
  const j14 = { ...previous.j14, ...record };
  fs.writeFileSync(file, JSON.stringify({ j14 }, null, 2));
  console.log(`J14 (report): ${info.project.name} ${JSON.stringify(j14)}`);
}

test("release hygiene (J14) @phone", async ({ page }, info) => {
  await ready(page, "/", info);
  const primary = page.locator(".cold-open .primary");
  await expect(primary).toBeVisible();
  await page.locator(".credit-btn").click({ timeout: 60_000 });
  const coverage = page.locator("dialog.coverage");
  await expect(coverage).toBeVisible();
  const links = await coverage.locator("a[href]:visible").evaluateAll((anchors) => anchors.map((anchor) => ({
    text: anchor.textContent?.trim(),
    host: new URL((anchor as HTMLAnchorElement).href).host,
  })));
  await coverage.locator(".close").click({ timeout: 60_000 });
  await expect(coverage).toBeHidden();
  const before = { lang: await page.locator("html").getAttribute("lang"), primary: await primary.innerText() };
  await page.locator("button.lang").click({ timeout: 60_000 });
  const after = { lang: await page.locator("html").getAttribute("lang"), primary: await primary.innerText() };
  await page.locator("button.lang").click({ timeout: 60_000 });
  recordJ14(info, { credits: { visibleLinks: links.length, links }, language: { before, after } });
  expect.soft(links.length).toBeGreaterThanOrEqual(1);
  expect([before.lang, after.lang].sort()).toEqual(["en", "ja"]);
  expect(after.primary).not.toBe(before.primary);
  await expect(page.locator("html")).toHaveAttribute("lang", before.lang!);
  await expect(primary).toHaveText(before.primary);
});

test("localizes the 3D POI labels and greybox badge (J13/J14)", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await ready(page, "/?station=shinjuku&lang=en&from=poi%3Aexit%3A5&to=poi%3Aplatform%3Aoedo", info);
  const labels = page.locator(".gteki-labels .poi-label:visible");
  await expect(labels.first()).toBeVisible();
  expect.soft((await labels.allTextContents()).join("\n")).not.toMatch(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u);

  await page.locator("button.lang").click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  const badge = page.locator(".greybox-legend");
  await expect(badge).toHaveText(/非実測/u);
});

test("no WebGL (J14) @phone", async ({ page }, info) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind: string, ...args: unknown[]) {
      if (["webgl", "webgl2", "experimental-webgl"].includes(kind)) return null;
      return Reflect.apply(getContext, this, [kind, ...args]);
    };
  });
  const messages = [];
  for (const [lang, title, hint] of [
    ["en", "GTEki failed to start", "Enable hardware acceleration"],
    ["ja", "GTEki を起動できませんでした", "ハードウェアアクセラレーション"],
  ]) {
    await page.goto(`/?lang=${lang}`);
    const message = page.getByRole("alert");
    await expect(message.getByRole("heading")).toHaveText(title!, { timeout: 30_000 });
    await expect(message.locator("p")).toContainText(hint!);
    await expect(message.locator(".startup-error-detail")).toContainText("WebGL");
    messages.push((await message.innerText()).trim());
  }
  recordJ14(info, { noWebGL: { message: messages.join("\n") } });
});

test("Shinjuku episode starts loading after first control @phone", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const card = document.querySelector<HTMLElement>(".cold-open");
      if (!card || card.hidden) return;
      performance.mark("first-control");
      observer.disconnect();
    });
    observer.observe(document, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
  });
  await ready(page, "/?next=1", info);
  const bytes = await page.evaluate(() => {
    const control = performance.getEntriesByName("first-control")[0]!.startTime;
    return (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
      .filter(entry => entry.responseEnd <= control).reduce((sum, entry) => sum + entry.transferSize, 0);
  });
  console.log(`[episode-cold-open] ${info.project.name}: ${bytes} bytes through first control`);
  const episodeStart = await page.waitForFunction(() => {
    const request = performance.getEntriesByType("resource")
      .find(entry => /\/shinjuku-episode(?:-[^/]+)?\.(?:js|ts)$/.test(new URL(entry.name).pathname));
    const control = performance.getEntriesByName("first-control")[0];
    return request && control ? { request: request.startTime, control: control.startTime } : null;
  }, null, { timeout: 10_000 });
  const { request, control } = await episodeStart.jsonValue();
  expect(request, "The episode module must be requested after the opening controls appear").toBeGreaterThan(control);
  await expect.poll(() => page.evaluate(() => {
    const { world } = (window as any).__gteki.scanProbe().explorer;
    return ["episode-commuter", "episode-fruit-owner"].filter(name => world.getObjectByName(name));
  }), { message: "Both episode actors must attach to the loaded world", timeout: 10_000 })
    .toEqual(["episode-commuter", "episode-fruit-owner"]);
});

test("Swat rolls the B1 tangerine out of the walking line @phone", async ({ page }, info) => {
  const phone = info.project.name.startsWith("phone");
  if (phone) await page.setViewportSize({ width: 320, height: 760 });
  await ready(page, "/?next=1", info);
  await page.waitForFunction(() => (window as any).__gteki.scanProbe().explorer.world.getObjectByName("episode-fruit-owner"));
  await page.evaluate(() => (window as any).__gteki.holdFrames(true));
  await page.locator(".cold-open .primary").click({ timeout: 60_000 });

  const readFruit = () => {
    const e = (window as any).__gteki.scanProbe().explorer;
    const owner = e.world.getObjectByName("episode-fruit-owner");
    const fruit = owner.getObjectByName("episode-tangerine");
    const p = fruit.getWorldPosition(e.pos.clone());
    const toward = owner.worldToLocal(e.pos.clone());
    const chest = owner.getObjectByName("chest").rotation.y;
    const head = owner.getObjectByName("head").rotation.y;
    const error = chest + head - Math.atan2(toward.x, toward.z);
    const paw = e.avatar.getObjectByName("forepaw_L").getWorldPosition(e.pos.clone());
    const bag = owner.getObjectByName("episode-bag");
    const front = bag.children.reduce((near: any, piece: any) => piece.position.z > near.position.z ? piece : near);
    front.geometry.computeBoundingBox();
    const face = front.geometry.boundingBox;
    const rim = front.localToWorld(face.max.clone().setX(0));
    const localPaw = front.worldToLocal(paw.clone());
    const knee = owner.getObjectByName("knee").getWorldPosition(e.pos.clone());
    const shoe = owner.getObjectByName("shoe").getWorldPosition(e.pos.clone());
    const inFrame = (point: typeof p) => point.clone().project(e.camera).toArray().every((value: number) => Math.abs(value) < 1);
    let clearance = Infinity;
    const { pts } = e.guide;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (Math.abs(p.y - a.y) > 0.4 || Math.abs(p.y - b.y) > 0.4) continue;
      const segment = b.clone().sub(a).setY(0);
      if (segment.lengthSq() === 0) continue;
      const offset = p.clone().sub(a).setY(0);
      const t = Math.max(0, Math.min(1, offset.dot(segment) / segment.lengthSq()));
      clearance = Math.min(clearance, offset.addScaledVector(segment, -t).length());
    }
    return {
      inBag: fruit.parent.name === "episode-bag",
      x: p.x, z: p.z, height: p.y - e.pos.y, clearance,
      wallSide: p.z > e.pos.z && Math.hypot(p.x - owner.position.x, p.z - owner.position.z) < 0.3,
      inFrame: inFrame(p),
      contactInFrame: inFrame(rim) && inFrame(paw) && inFrame(shoe),
      rimHeight: rim.y - knee.y,
      pawGap: face.distanceToPoint(localPaw),
      shoulderTurn: chest,
      headError: Math.abs(Math.atan2(Math.sin(error), Math.cos(error))),
    };
  };
  const offerSeconds = await page.evaluate(() => {
    const g = (window as any).__gteki;
    const e = g.scanProbe().explorer;
    const offer = document.querySelector<HTMLButtonElement>('[data-verb="swat"]')!;
    // Start on the B1 approach, then walk the last metres through the normal guide.
    g.seekGuide(39);
    for (let i = 0; offer.hidden && i < 300; i++) e.step(1 / 60, e.timer.getElapsed());
    const offeredAt = e.guide.s;
    let frames = 0;
    while (!offer.hidden && frames < 90) {
      e.step(1 / 60, e.timer.getElapsed());
      frames++;
    }
    g.seekGuide(offeredAt);
    e.step(0, e.timer.getElapsed());
    g.simulate(0);
    return frames / 60;
  });
  const swat = page.locator('[data-verb="swat"]');
  await expect(swat, "Swat must appear as the cat reaches the fruit owner").toBeVisible();
  const stillMoving = await page.evaluate(() => {
    const g = (window as any).__gteki;
    const e = g.scanProbe().explorer;
    const offeredAt = e.guide.s;
    g.simulate(0.6);
    return !e.guide.paused && e.guide.s > offeredAt;
  });
  expect(stillMoving, "The guide is still moving after the player has had time to react").toBe(true);
  expect(await swat.isVisible(), "Swat still accepts a click 600 ms after it appears").toBe(true);
  expect(offerSeconds, "Swat stays offered for at least 1.5 seconds along the guide").toBeGreaterThanOrEqual(1.5);
  const before = await page.evaluate(readFruit);
  expect(before.inBag).toBe(true);
  expect(before.inFrame).toBe(true);
  expect(Math.abs(before.rimHeight), "The front rim is level with the owner's knee").toBeLessThan(0.05);
  await swat.click();
  await page.evaluate(() => (window as any).__gteki.simulate(0.45));
  const atStrike = await page.evaluate(readFruit);
  await page.evaluate(() => (window as any).__gteki.simulate(0.05));
  const held = await page.evaluate(readFruit);
  expect(atStrike.inBag && held.inBag, "The tangerine stays in the bag through the paw strike").toBe(true);
  expect(atStrike.contactInFrame, "Basket rim, paw and shoe share the follow frame").toBe(true);
  expect(atStrike.pawGap, "The paw reaches the outside of the basket").toBeLessThan(0.045);
  await page.evaluate(() => (window as any).__gteki.simulate(0.50));
  const rolling = await page.evaluate(readFruit);
  expect(rolling.inBag, "Swat must knock the tangerine out of the bag").toBe(false);
  const reactionOutsideFrame = (frames: number) => {
    const g = (window as any).__gteki;
    const e = g.scanProbe().explorer;
    const owner = e.world.getObjectByName("episode-fruit-owner");
    const head = owner.getObjectByName("head");
    const shoulders = owner.getObjectByName("chest").children.filter((child: any) => child.name === "shoulder");
    const outside = (point: typeof e.pos) => point.project(e.camera).toArray().some((value: number) => Math.abs(value) >= 1);
    const missed = [];
    for (let frame = 1; frame <= frames; frame++) {
      e.step(1 / 60, e.timer.getElapsed());
      const headClipped = head.children.some((mesh: any) => {
        mesh.geometry.computeBoundingBox();
        const { min, max } = mesh.geometry.boundingBox;
        for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
          if (outside(mesh.localToWorld(e.pos.clone().set(x, y, z)))) return true;
        }
        return false;
      });
      if (headClipped || shoulders.some((shoulder: any) => outside(shoulder.getWorldPosition(e.pos.clone())))) missed.push(frame);
    }
    g.simulate(0);
    return missed;
  };
  await page.evaluate(() => (window as any).__gteki.simulate(0.75));
  expect(await page.evaluate(reactionOutsideFrame, 9), "Head and shoulders stay in frame from the start of the turn at 1.76 s").toEqual([]);
  const stopped = await page.evaluate(readFruit);
  if (phone) await expect(page.locator(".minimap"), "The phone minimap yields during the reaction").toBeHidden();
  expect(await page.evaluate(reactionOutsideFrame, 60), "Head and shoulders stay in frame through the turn at 2.90 s").toEqual([]);
  // Read the completed turn before the three-second Swat pose hands motion back to the guide.
  await page.evaluate(() => (window as any).__gteki.simulate(5 / 60));
  const reaction = await page.evaluate(readFruit);
  await page.evaluate(() => (window as any).__gteki.simulate(31 / 60));
  const after = await page.evaluate(readFruit);
  await expect(page.locator(".minimap"), "The minimap is available after the reaction").toBeVisible();
  expect(Math.hypot(stopped.x - rolling.x, stopped.z - rolling.z)).toBeGreaterThan(0.04);
  expect(Math.hypot(after.x - stopped.x, after.z - stopped.z)).toBeLessThan(0.01);
  expect(after.height).toBeCloseTo(0.047, 2);
  expect(after.clearance).toBeGreaterThan(0.18);
  expect(after.wallSide).toBe(true);
  expect(stopped.inFrame).toBe(true);
  expect(before.headError - reaction.headError).toBeGreaterThan(0.6);
  expect(reaction.headError).toBeLessThan(0.1);
  expect(Math.abs(reaction.shoulderTurn - before.shoulderTurn)).toBeGreaterThan(0.15);
});

for (const url of ["/", "/?next=1", "/?open=world"])
test(`${url}: cold open starts a route and guide @phone`, async ({ page }, info) => {
  await page.setViewportSize(info.project.name === "phone-chromium" ? { width: 390, height: 844 } : { width: 1280, height: 800 });
  await page.addInitScript(() => {
    (window as any).__panelSeen = false;
    new MutationObserver(() => {
      const panel = document.querySelector<HTMLElement>(".panel");
      if (panel && getComputedStyle(panel).display !== "none" && (window as any).__gteki?.phase() !== "ready") (window as any).__panelSeen = true;
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await ready(page, url, info);
  await settleFrames(page, "cold open");
  expect(await page.locator("html").getAttribute("data-cold-open")).toBe("1");
  await expect(page.locator(".cold-open")).toBeVisible();
  expect(await page.evaluate(() => (window as any).__panelSeen)).toBe(false);
  expect(await page.locator(".station-select").inputValue()).toBe("shinjuku");
  const state = await page.evaluate(() => {
    const g = (window as any).__gteki;
    return { mode: g.mode(), route: g.route(), endpoints: g.routeEndpoints(), avatar: g.avatar() };
  });
  expect(state.mode).toBe("walk");
  expect(state.route.ok).toBe(true);
  expect(state.endpoints).toMatchObject({ from: "poi:exit:1", to: "poi:platform:oedo" });
  expect(Math.hypot(state.avatar.x - state.endpoints.first.x, state.avatar.y - state.endpoints.first.y, state.avatar.z - state.endpoints.first.z)).toBeLessThan(3);
  await expect(page.locator(".panel")).toBeHidden();
  await expect(page.locator(".minimap")).toBeHidden();
  expect(new URL(page.url()).searchParams.has("from")).toBe(false);
  expect(new URL(page.url()).searchParams.has("to")).toBe(false);
  const overlay = await overlayGrid(page);
  expect(overlay.share, `Top overlays: ${JSON.stringify(overlay.top)}`).toBeLessThanOrEqual(info.project.name === "phone-chromium" ? .30 : .20);
  expect(overlay.cat).toBe(true);
  await page.locator(".cold-open .primary").click({ timeout: 60_000 });
  await expect(page.locator(".minimap")).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__gteki.mode())).toBe("guide");
  await expect.poll(() => page.evaluate(() => (window as any).__gteki.audio().state)).toBe("running");
  await expect(page.locator(".cold-open")).toBeHidden();
  if (url === "/") {
    expect(await page.evaluate(() => Boolean((window as any).__gteki.scanProbe().explorer.world.getObjectByName("episode-fruit-owner")))).toBe(false);
    await expect(page.locator('[data-verb="swat"]')).toBeHidden();
  }
});


for (const url of ["/", "/?next=1"])
test(`${url}: search opens the destination field @phone`, async ({ page }, info) => {
  await page.addInitScript(() => {
    const attach = setInterval(() => {
      const g = (window as any).__gteki;
      const card = document.querySelector<HTMLElement>(".boot-card");
      if (!g || !card) return;
      clearInterval(attach);
      const hold = () => {
        if (!card.hidden) return;
        g.holdFrames(true);
        observer.disconnect();
      };
      const observer = new MutationObserver(hold);
      observer.observe(card, { attributes: true, attributeFilter: ["hidden"] });
      hold();
    }, 50);
  });
  await ready(page, url, info);
  try {
    await page.locator(".cold-open-search").click({ timeout: 60_000 });
    await expect(page.locator(".panel")).toBeVisible();
    await expect(page.locator("#gteki-to")).toBeFocused();
    await expect(page.locator(".cold-open")).toBeHidden();
    expect(await page.evaluate(() => (window as any).__gteki.mode())).toBe("walk");
  } finally {
    await page.evaluate(() => (window as any).__gteki.holdFrames(false));
  }
});


test("other stations and deep links retain their state @phone", async ({ page }, info) => {
  for (const url of ["/?open=search", "/?station=ikebukuro", "/?open=world&station=ikebukuro"]) {
    await ready(page, url, info);
    expect(await page.evaluate(() => (window as any).__gteki.mode())).toBe("overview");
    await expect(page.locator(".panel")).toBeVisible();
    await expect(page.locator(".cold-open")).toBeHidden();
    await expect(page.locator("#cold-open-poster")).toBeHidden();
    expect(await page.evaluate(() => performance.getEntriesByType("resource").some(r => r.name.includes("cold-open/poster-")))).toBe(false);
  }
  for (const flag of ["", "&open=world"]) {
    await ready(page, `/?station=shinjuku&from=poi:gate:1&to=poi:platform:oedo${flag}`, info);
    expect(await page.evaluate(() => (window as any).__gteki.route()?.ok)).toBe(true);
    expect(await page.evaluate(() => (window as any).__gteki.mode())).toBe("overview");
    await expect(page.locator(".cold-open")).toBeHidden();
    await expect(page.locator("#cold-open-poster")).toBeHidden();
    expect(await page.evaluate(() => performance.getEntriesByType("resource").some(r => r.name.includes("cold-open/poster-")))).toBe(false);
  }
});
