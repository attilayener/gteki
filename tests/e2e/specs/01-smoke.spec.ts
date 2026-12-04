import { expect, test } from "@playwright/test";
import { measureLoadBudget } from "../lib/loadBudget.ts";
import { hooks, imageStats, textIf, toasts, labelUiOverlaps, openStation, save, shotPath, STATIONS, watch } from "../lib/gteki.ts";

/** CI's e2e-smoke sets this (.github/workflows/e2e-smoke.yml): under SwiftShader the spec checks flow only and skips screenshots that time out (#76, #118). */
const FLOW_ONLY = !!process.env.GTEKI_GUIDE_FLOW_ONLY;
/**
 * Load budget (ms) for the stairwell cut, greybox and connectors steps together, measured under CI SwiftShader (#650).
 * May only be lowered; never raise it to make a run pass. An over-budget first sample gets one reload and re-measure, with the smaller sample compared to the budget.
 */
const LOAD_BUDGET_MS = 1500;

/** Opening each station from a plain browser URL: no install, real scene, honest banners, no errors. */
for (const key of STATIONS) {
  test(`${key}: opens, renders its scene and states its limits @phone`, async ({ page }, testInfo) => {
    const diag = watch(page);
    const { loadMs, phase } = await openStation(page, key);
    expect(phase).toBe("ready");

    const info = await hooks.sceneInfo(page);
    // Load-time breakdown in the CI log, so every PR shows where opening a station spends its time (#650).
    const steps = (info as { loadTimings?: Record<string, number> }).loadTimings ?? {};
    console.log(`[load-timings] ${key} ${JSON.stringify({ loadMs, steps })}`);
    for (const step of ["scene", "greybox", "stairwellCut", "connectors", "rayTrees", "total"]) expect.soft(Number.isFinite(steps[step]) && steps[step]! >= 0, `load timing ${step}`).toBe(true);
    expect.soft(steps.total ?? 0, "load timing total").toBeGreaterThan(0);
    // Both stations' baked stairwell recipes (#650, #658) replay; a stale one would fall back to live.
    expect(info.greybox?.stairwells?.recipe, `${key}: stairwell cut recipe`).toBe("replayed");
    // A station scene, not the L0 fallback: real geometry, walkable surfaces and colliders.
    expect.soft(info.world.length, "world bounding box").toBe(6);
    expect.soft(info.walkable, "walkable meshes").toBeGreaterThan(0);
    const fallback = await textIf(page, ".toast.show");

    // Honest framing: real-candidate banner with freshness and "no indoor positioning".
    const banner = (await page.locator(".banner").textContent()) ?? "";
    expect.soft(banner).toMatch(/positioning/i);

    // Station selector lists both stations.
    const options = await page.locator(".station-select option").allTextContents();
    expect.soft(options.join("|")).toMatch(/Ikebukuro/);
    expect.soft(options.join("|")).toMatch(/Shinjuku/);

    await page.waitForTimeout(1500);
    const png = FLOW_ONLY ? null : await page.screenshot({ path: shotPath(testInfo, `${key}-01-overview.png`) });
    const stats = png ? await imageStats(page, png) : null;
    const overlaps = await labelUiOverlaps(page);

    // Coverage dialog must list gaps and sources.
    // By label: the top bar also holds the rail-ride button (#240), hidden at most stations and placed first.
    await page.locator(".top-actions button").filter({ hasText: /^(Mapped area|地図の表示範囲)$/ }).click();
    const dialog = page.locator("dialog.coverage");
    await expect(dialog).toBeVisible();
    const coverageText = (await dialog.textContent()) ?? "";
    if (!FLOW_ONLY) await page.screenshot({ path: shotPath(testInfo, `${key}-02-coverage.png`) });
    await dialog.locator("button.close").click();

    // The L0 fallback also has a bounding box and walkable ribbons; its toast is the reliable signal.
    const shown = await toasts(page);
    expect.soft(shown.filter((t) => /L0|network view|経路網表示/.test(t)), "station scene fell back to the L0 network view").toEqual([]);
    expect.soft(diag.console.filter((c) => /scene/i.test(c)), "scene warnings on the console").toEqual([]);
    save(testInfo, `${key}-smoke.json`, { toasts: shown, loadMs, phase, info, fallback, banner, stats, overlaps, quality: await hooks.quality(page), coverageChars: coverageText.length, diag });

    expect.soft(coverageText.length, "coverage dialog content").toBeGreaterThan(200);
    expect.soft(diag.pageErrors, "uncaught page errors").toEqual([]);
    expect.soft(diag.failedRequests, "failed requests").toEqual([]);
    // Labels may overlap UI boxes, but must never paint above controls (they would steal taps/clicks).
    expect.soft(overlaps.uiOverlaps.filter((o) => o.labelOnTop), "POI labels painted over UI controls").toEqual([]);

    // Ratchet: the stairwell cut, greybox and connectors together stay under the budget (#650).
    // Last, so every check above judges the first load and the reload can neither hide nor add to it (#758).
    const cutAndShell = (values: Record<string, number>) => (values.stairwellCut ?? NaN) + (values.greybox ?? NaN) + (values.connectors ?? NaN);
    const { best, samples } = await measureLoadBudget(LOAD_BUDGET_MS, cutAndShell(steps), async () => {
      await page.reload();
      await page.waitForFunction(() => (window as any).__gteki?.phase?.() === "ready", null, { timeout: 120_000, polling: 250 });
      const reloaded = ((await hooks.sceneInfo(page)) as { loadTimings?: Record<string, number> }).loadTimings ?? {};
      console.log(`[load-timings] ${key} reload ${JSON.stringify({ steps: reloaded })}`);
      return cutAndShell(reloaded);
    });
    console.log(`[load-budget] ${key} samples=${JSON.stringify(samples)} budget=${LOAD_BUDGET_MS}`);
    expect(best, `${key}: stairwellCut + greybox + connectors (ms), samples ${samples.join("/")}, budget ${LOAD_BUDGET_MS}`).toBeLessThanOrEqual(LOAD_BUDGET_MS);
  });
}

test("station switching drops the previous station's state", async ({ page }) => {
  await openStation(page, "ikebukuro", "&from=jr-central-gate-2&to=exit-35");
  expect((await hooks.route(page))?.ok).toBe(true);
  const switchT0 = Date.now();
  await page.locator(".station-select").selectOption("shinjuku");
  // Poll on a timer, not on animation frames (#647): this waits for the station to be ready, and the first frames
  // after it can each take seconds under SwiftShader while shaders compile. The 120 s limit matches the first open
  // (lib/gteki.ts) and the back-and-forth below: this test is about the state reset, not switch speed (#1026).
  // Switch time is logged, not asserted; real-device switch time is on the field-run checklist (#647).
  await page.waitForFunction(() => (window as any).__gteki.phase() === "ready" && (window as any).__gteki.route() === null, null, { timeout: 120_000, polling: 250 });
  const switchReadyMs = Date.now() - switchT0;
  // Log only: how long the first frame after ready takes, so the shader-compile stall stays visible (#647).
  const firstFrameMs = await page.evaluate(() => new Promise<number>((resolve) => { const t = performance.now(); requestAnimationFrame(() => resolve(Math.round(performance.now() - t))); }));
  console.log(`[switch-timings] ${JSON.stringify({ switchReadyMs, readyToFirstFrameMs: firstFrameMs })}`);
  await expect(page.locator("#gteki-from")).toHaveValue("");
  await expect(page.locator("#gteki-to")).toHaveValue("");
  expect(page.url()).toContain("station=shinjuku");
  // Rapid back-and-forth must settle on the last selection.
  await page.locator(".station-select").selectOption("ikebukuro");
  await page.locator(".station-select").selectOption("shinjuku");
  await page.waitForFunction(() => (window as any).__gteki.phase() === "ready", null, { timeout: 120_000 });
  await page.waitForTimeout(1000);
  await expect(page.locator(".station-select")).toHaveValue("shinjuku");
  expect(await hooks.setOrigin(page, "poi:exit:1")).toBe(true);
  expect(await hooks.setOrigin(page, "jr-central-gate-2")).toBe(false);
});
