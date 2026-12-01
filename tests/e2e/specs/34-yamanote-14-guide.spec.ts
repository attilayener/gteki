// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { hooks, openStation, watch } from "../lib/gteki.ts";
import type yamanoteData from "../../../stations/shinjuku/data/rail/jr-yamanote.json";

const yamanote: typeof yamanoteData = JSON.parse(readFileSync(
  new URL("../../../stations/shinjuku/data/rail/jr-yamanote.json", import.meta.url), "utf8",
));

test.use({ trace: "off", video: "off", screenshot: "off" });

test("Shinjuku next guide reaches Yamanote platform 14 on 1F @phone", async ({ page }) => {
  test.setTimeout(420_000);
  const diagnostics = watch(page);
  await page.addInitScript(() => localStorage.setItem("gteki.guideTier", "fast"));
  await openStation(page, "shinjuku", "&next=1&from=poi:exit:1&to=poi:jreast-platform:14");
  await expect.poll(async () => (await hooks.route(page))?.steps?.at(-1), {
    timeout: 30_000,
  }).toMatchObject({ toNodeId: "rail:jr-yamanote:14", toFloorId: "rail:jr-yamanote:1f" });
  // SwiftShader renders too slowly to finish in this wall-clock budget. In CI,
  // run the same explorer updates at fixed steps and render between batches.
  if (process.env.CI) await page.evaluate(() => (window as any).__gteki.holdFrames(true));
  await page.getByRole("button", { name: "Start guide", exact: true }).press("Enter");

  const consoleErrors = () => diagnostics.console.filter(message => message.startsWith("[error]"));
  const arrived = () => page.evaluate(() => (window as any).__gteki.guideControls().arrived);
  await expect.poll(async () => {
    if (diagnostics.pageErrors.length > 0 || consoleErrors().length > 0 || await arrived()) return true;
    if (process.env.CI) await hooks.simulate(page, 2);
    return false;
  }, {
    timeout: 210_000,
    intervals: [1000],
    message: "The guide should finish the walk to platform 14",
  }).toBe(true);
  expect(diagnostics.pageErrors).toEqual([]);
  expect(consoleErrors()).toEqual([]);
  expect(await arrived()).toBe(true);

  const platform = yamanote.platforms.find(row => row.id === "14")!;
  const [x, y] = platform.centerline[0]!;
  const z = yamanote.levels.find(level => level.id === platform.level)!.z_m;
  const avatar = await hooks.avatar(page);
  expect(Math.hypot(avatar.x - x!, avatar.y - y!, avatar.z - z), "arrival position on platform 14").toBeLessThan(1);
});
