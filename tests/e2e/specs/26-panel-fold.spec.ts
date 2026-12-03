import { expect, test } from "@playwright/test";
import { chooseBySearch, hooks, openStation, shotPath } from "../lib/gteki.ts";

test("search panel folds while walking @phone", async ({ page }, info) => {
  const phone = info.project.name.startsWith("phone");
  const tier = phone ? "phone" : "desktop";
  await openStation(page, "ikebukuro");
  const panel = page.locator(".panel"), entry = page.locator(".panel-entry");
  await expect(panel).toBeVisible();
  expect(await hooks.walkFromNode(page, "x35")).toBe(true);
  if (!phone) await expect(panel).toBeVisible();
  await hooks.simulate(page, 0.2, ["KeyW"]);
  await expect(panel).toBeHidden();
  await expect(entry).toBeVisible();
  await expect(page.locator(".greybox-legend")).toBeVisible();
  const rects = await Promise.all([entry.boundingBox(), page.locator(".minimap").boundingBox(), page.locator(".topbar").boundingBox()]);
  console.log(`[panel-fold] ${new Date().toISOString()} ${tier} entry/minimap/topbar ${JSON.stringify(rects)}`);
  const [a, b, c] = rects;
  expect(a).not.toBeNull(); expect(b).not.toBeNull(); expect(c).not.toBeNull();
  const overlap = (x: NonNullable<typeof a>, y: NonNullable<typeof a>) => x.x < y.x + y.width && x.x + x.width > y.x && x.y < y.y + y.height && x.y + x.height > y.y;
  expect(overlap(a!, b!)).toBe(false); expect(overlap(a!, c!)).toBe(false);
  const legend = await page.locator(".greybox-legend").boundingBox();
  const hudButtons = await page.locator(".hud button:visible").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }));
  console.log(`[panel-fold] ${new Date().toISOString()} ${tier} legend/hudButtons ${JSON.stringify({ legend, hudButtons })}`);
  expect(legend).not.toBeNull();
  expect(hudButtons.length).toBeGreaterThan(0);
  for (const button of hudButtons) expect(overlap(legend!, button)).toBe(false);
  await page.screenshot({ path: shotPath(info, `${tier}-folded.png`) });
  if (phone) await entry.tap(); else await entry.click();
  await expect(panel).toBeVisible();
  await expect(panel.locator('.banner')).toContainText('From open data; desk-checked only, not verified on site');
  await page.screenshot({ path: shotPath(info, `${tier}-open.png`) });
  await page.locator('#gteki-to').blur();
  await hooks.simulate(page, 0.1, []);
  await hooks.simulate(page, 0.2, ["KeyW"]);
  await expect(panel).toBeHidden();
  if (!phone) {
    await page.keyboard.press('/');
    await expect(panel).toBeVisible();
    await expect(page.locator('#gteki-to')).toBeFocused();
  }
});

test("greybox badge clears the guide HUD @phone", async ({ page }, info) => {
  await openStation(page, "ikebukuro");
  await chooseBySearch(page, "from", "中央2", /JR 中央2改札/);
  await chooseBySearch(page, "to", "35", /^Exit 35$/);
  await page.locator(".sheet .card.route button.primary").click();
  await expect.poll(() => hooks.mode(page)).toBe("guide");

  const check = async (phase: string) => {
    const badge = page.locator(".greybox-legend");
    await expect(badge).toBeVisible();
    await expect(page.locator(".hud-instruction")).toBeVisible();
    let sample: { legend: { x: number; y: number; width: number; height: number } | null; instruction: { x: number; y: number; width: number; height: number } | null; hud: { element: string; x: number; y: number; width: number; height: number }[]; viewport: { width: number; height: number } } | null = null;
    try {
      await expect.poll(async () => {
        sample = await page.evaluate(() => {
          const rect = (e: Element | null) => {
            if (!e || !e.getClientRects().length || getComputedStyle(e).visibility === "hidden") return null;
            const r = e.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          };
          const hud = Array.from(document.querySelectorAll(".hud > *, .hud button")).flatMap((e) => {
            const box = rect(e);
            return box ? [{ element: e.className || e.tagName, ...box }] : [];
          });
          return { legend: rect(document.querySelector(".greybox-legend")), instruction: rect(document.querySelector(".hud-instruction")), hud, viewport: { width: innerWidth, height: innerHeight } };
        });
        const { legend, instruction, hud, viewport } = sample;
        if (!legend || !instruction || !hud.length) return "missing geometry";
        if (legend.x < 0 || legend.y < 0 || legend.x + legend.width > viewport.width || legend.y + legend.height > viewport.height) return "badge outside viewport";
        const overlaps = (rect: NonNullable<typeof legend>) => legend.x < rect.x + rect.width && legend.x + legend.width > rect.x && legend.y < rect.y + rect.height && legend.y + legend.height > rect.y;
        if (overlaps(instruction)) return "badge overlaps HUD instruction";
        const overlapping = hud.find(overlaps);
        return overlapping ? `badge overlaps HUD ${overlapping.element}` : "clear";
      }, { timeout: 3_000 }).toBe("clear");
    } finally {
      console.log(`[panel-fold] ${new Date().toISOString()} ${info.project.name} ${phase} ${JSON.stringify(sample)}`);
    }
  };

  await check("initial");
  const instruction = await page.locator(".hud-instruction").textContent();
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && await page.locator(".hud-instruction").textContent() === instruction) {
    await hooks.simulate(page, 1);
  }
  await expect(page.locator(".hud-instruction")).not.toHaveText(instruction!);
  await check("advanced");
});
