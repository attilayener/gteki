import { expect, test, type Page } from "@playwright/test";
import { hooks } from "../lib/gteki";

test.use({
  viewport: { width: 1280, height: 800 },
  screen: { width: 1280, height: 800 },
  trace: "off",
  video: "off",
  screenshot: "off",
});

async function jumpFromColdOpen(page: Page, landmark: string, next = false) {
  await page.goto(next ? "/?lang=en&next=1" : "/?lang=en");
  await expect(page.getByRole("button", { name: "Walk to the platform", exact: true })).toBeVisible({ timeout: 120_000 });
  await page.locator(".top-more > summary").click();
  const picker = page.getByRole("navigation", { name: "Choose a place" });
  await expect(picker).toBeVisible();
  if (!next) await expect(picker.getByRole("link", { name: "Sunshine City", exact: true })).toHaveCount(0);
  await picker.getByRole("link", { name: landmark, exact: true }).click();
  await page.waitForFunction(() => {
    const game = (window as any).__gteki;
    const cat = game?.scanProbe().explorer.catScreenBox();
    return game?.phase() === "ready" && game.mode() === "walk" &&
      cat && cat.left >= 0 && cat.right <= innerWidth && cat.top >= 0 && cat.bottom <= innerHeight;
  }, null, { timeout: 120_000, polling: 250 });
}

async function expectCatCanWalk(page: Page) {
  const start = await hooks.avatar(page);
  await page.keyboard.down("w");
  try {
    await expect.poll(async () => {
      const now = await hooks.avatar(page);
      return Math.hypot(now.x - start.x, now.y - start.y);
    }).toBeGreaterThan(0.15);
  } finally {
    await page.keyboard.up("w");
  }
}

test("jumps to the Shinjuku Exit 1 cold open", async ({ page }) => {
  await jumpFromColdOpen(page, "Shinjuku · Ōedo Line Exit 1");
  await expect(page).toHaveURL(/\?station=shinjuku&lang=en$/);
  await expect(page.getByRole("button", { name: "Walk to the platform", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__gteki.openingFrame().shot)).toBe(true);
  await expectCatCanWalk(page);
});

test("jumps to the Ikebukuro Central Passage", async ({ page }) => {
  await jumpFromColdOpen(page, "Ikebukuro Station · Central Passage");
  await expect(page).toHaveURL(/\?station=ikebukuro&jump=central&lang=en$/);
  const { x, y } = await hooks.avatar(page);
  expect(Math.hypot(x - (-14), y - 71.5)).toBeLessThan(2);
  expect(await page.evaluate(() => {
    const frame = (window as any).__gteki.openingFrame();
    return frame.cat.y1 - frame.cat.y0;
  })).toBeGreaterThanOrEqual(0.2);
  await expect(page.locator(".hint")).toBeHidden();
  await expectCatCanWalk(page);
});

test("jumps to the Sunshine City west plaza", async ({ page }) => {
  await jumpFromColdOpen(page, "Sunshine City", true);
  await expect(page).toHaveURL(/\?station=ikebukuro&next=1&jump=sunshine&lang=en$/);
  const { x, y } = await hooks.avatar(page);
  expect(Math.hypot(x - 599, y - 26)).toBeLessThan(2);
  await expect(page.locator(".hint")).toBeHidden();
  await expectCatCanWalk(page);
});
