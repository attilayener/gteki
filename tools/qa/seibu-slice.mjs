// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
// Run from the worktree root after committing: node tools/qa/seibu-slice.mjs <base-sha> <candidate-sha>
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [base, candidate] = process.argv.slice(2);
const git = (...args) => execFileSync("rtk", ["proxy", "git", ...args], { encoding: "utf8" });
if (!base || candidate !== git("rev-parse", "HEAD").trim() || git("status", "--porcelain").trim()) {
  throw new Error("Pass a base commit and the clean candidate HEAD");
}
const output = "/private/tmp/gteki-seibu-proof/slice1";
const root = process.cwd();
const port = 5296;
const url = `http://127.0.0.1:${port}/?station=ikebukuro&next=1&qaCrowd=off&qaTimeBand=morning&qaEscalatorPhase=0`;
const taskName = `Seibu B1 aisle comparison ${randomUUID()}`;
async function ego(input) {
  const child = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "inherit", "inherit"] });
  const exited = once(child, "exit");
  child.stdin.end(input);
  const [code, signal] = await exited;
  if (code !== 0) throw new Error(`ego-browser exited with ${code ?? signal}`);
}

async function capture({ revision, sha, url, output, taskName }) {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const task = await taskSpace(taskName);
  const page = task.page("p1");
  await mkdir(output, { recursive: true });
  await page.cdp("Network.enable");
  await page.cdp("Network.setCacheDisabled", { cacheDisabled: true });
  await page.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: 'localStorage.setItem("gteki.firstRunDone", "1")',
  });
  const frames = [];
  for (const { device, width, height, mobile, pitch } of [
    { device: "desktop", width: 1440, height: 900, mobile: false, pitch: 0.404202 },
    { device: "phone", width: 390, height: 844, mobile: true, pitch: 0.331878 },
  ]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", {
      width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: 1, mobile,
    });
    await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: mobile });
    await page.goto(url, { timeout: 60_000 });
    await page.waitForFunction(() => window.__gteki?.phase() === "ready" && window.__gteki.scanProbe().explorer.navmeshRoutePaths()?.station === "ikebukuro",
      undefined, { timeout: 120_000 });
    if (await page.evaluate(() => document.querySelector(".minimap")?.dataset.collapsed === "false")) {
      await page.click("button.minimap-collapse", { label: "Collapse the station minimap" });
    }
    const pose = await page.evaluate(async ({ pitch, mobile }) => {
      const qa = window.__gteki;
      const { explorer } = qa.scanProbe();
      await document.fonts.load('600 28px "GTEki Sign JP"');
      qa.holdFrames(true);
      if (!explorer.walkFrom({ x: 26.9055, y: -128.1609, z: 27.7 }, 180)) {
        throw new Error("Seibu B1 pose has no walkable ground");
      }
      qa.setCamera({ yaw: 2.881593, pitch, distance: 2.25 });
      for (let i = 0; i < 3; i++) qa.goldenFrame();
      // Match the proposal's projection after the follow camera has solved its boom.
      const requestedFov = mobile ? 65 : 55;
      const lens = explorer.camera;
      lens.zoom = Math.tan(lens.fov * Math.PI / 360) / Math.tan(requestedFov * Math.PI / 360);
      lens.updateProjectionMatrix();
      qa.goldenFrame();
      const avatar = qa.avatar(), quality = qa.quality(), camera = qa.camera();
      const captureFov = lens.getEffectiveFOV();
      if (quality !== (mobile ? "low" : "high") || Math.abs(captureFov - requestedFov) > 0.01 ||
          Math.hypot(avatar.x - 26.9055, avatar.y + 128.1609, avatar.z - 27.7) > 0.01) {
        throw new Error(`Unexpected capture pose: ${JSON.stringify({ avatar, camera, captureFov, quality })}`);
      }
      const seibu = explorer.scene.getObjectByName("depato-interior:seibu-ikebukuro");
      let southmostSignZ = -Infinity;
      seibu.traverseVisible(object => {
        if (object.name !== "retail-tenant-signs-B1") return;
        const positions = object.geometry.getAttribute("position");
        for (let i = 0; i < positions.count; i++) southmostSignZ = Math.max(southmostSignZ, positions.getZ(i));
      });
      return { avatar, camera, captureFov, quality, cameraPosition: lens.position.toArray(), southmostSignZ };
    }, { pitch, mobile });
    for (const hud of mobile ? ["shown", "hidden"] : ["hidden"]) {
      if (hud === "hidden") await page.evaluate(() => {
        const style = document.createElement("style");
        style.textContent = ".app > :not(.viewport), .viewport > :not(canvas) { visibility: hidden !important }";
        document.head.append(style);
      });
      const image = `${revision}-${device}-${hud}.png`;
      await page.screenshot({ path: `${output}/${image}` });
      frames.push({ image, width, height, hud, ...pose });
    }
  }
  await writeFile(`${output}/${revision}.json`, JSON.stringify({
    sha, capturedAt: new Date().toISOString(), timezone: "UTC", frames,
  }, null, 2) + "\n");
}

const baseRoot = mkdtempSync(path.join(tmpdir(), "gteki-seibu-base-"));
git("worktree", "add", "--detach", baseRoot, base);
try {
  for (const [revision, sha, cwd] of [["current", base, baseRoot], ["candidate", candidate, root]]) {
    const app = path.join(cwd, "apps/web");
    const dist = path.join(cwd, "deploy/cloudflare-pages/dist");
    execFileSync("bash", ["deploy/cloudflare-pages/build.sh"], {
      cwd, env: { ...process.env, CF_PAGES_COMMIT_SHA: sha }, stdio: "inherit",
    });
    if (readFileSync(path.join(dist, "version.txt"), "utf8").trim() !== sha) throw new Error(`Wrong Pages SHA for ${revision}`);
    const { preview } = await import(pathToFileURL(path.join(app, "node_modules/vite/dist/node/index.js")));
    const server = await preview({ root: app, build: { outDir: dist }, preview: { host: "127.0.0.1", port, strictPort: true } });
    try {
      await ego(`const capture = ${capture};
        await capture(${JSON.stringify({ revision, sha, url, output, taskName })});`);
    } finally {
      await server.close();
    }
  }
} finally {
  try {
    await ego(`const entry = (await listTaskSpaces()).find(space => space.name === ${JSON.stringify(taskName)});
      if (entry) {
        const task = await taskSpace(entry.id);
        await task.finish({ keep: [] });
      }`);
  } finally {
    git("worktree", "remove", "--force", baseRoot);
  }
}
