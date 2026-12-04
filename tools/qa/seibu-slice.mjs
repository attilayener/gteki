// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
// Run from the worktree root after committing: node tools/qa/seibu-slice.mjs <base-sha> <candidate-sha>
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import path from "node:path";

const [base, candidate] = process.argv.slice(2);
const git = (...args) => execFileSync("rtk", ["proxy", "git", ...args], { encoding: "utf8" });
if (!base || candidate !== git("rev-parse", "HEAD").trim() || git("status", "--porcelain").trim()) {
  throw new Error("Pass a base commit and the clean candidate HEAD");
}
const output = "/private/tmp/gteki-seibu-proof/slice1";
const web = path.resolve("apps/web");
const port = 5296;
const url = `http://127.0.0.1:${port}/?station=ikebukuro&next=1&qaCrowd=off&qaTimeBand=morning&qaEscalatorPhase=0`;
const taskName = `Seibu B1 aisle comparison ${randomUUID()}`;
const ego = input => execFileSync("ego-browser", ["nodejs"], { input, stdio: ["pipe", "inherit", "inherit"] });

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
    await page.waitForFunction(() => window.__gteki?.phase() === "ready", undefined, { timeout: 120_000 });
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
      return { avatar, camera, captureFov, quality, cameraPosition: lens.position.toArray() };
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

try {
  for (const [revision, sha] of [["current", base], ["candidate", candidate]]) {
    // Serve the pinned base versions of the edited scene modules in place.
    const modules = revision === "current" ? Object.fromEntries(
      git("diff", "--name-only", "--diff-filter=M", base, candidate, "--", "stations/ikebukuro/scene/depato")
        .trim().split("\n").map(file => [path.resolve(file), git("show", `${base}:${file}`)]),
    ) : {};
    const server = spawn(process.execPath, ["--input-type=module", "-e", `
      import { createServer } from "vite";
      const modules = ${JSON.stringify(modules)};
      const server = await createServer({
        plugins: [{ name: "seibu-capture-base", enforce: "pre", load: id => modules[id] }],
        server: { host: "127.0.0.1", port: ${port}, strictPort: true },
      });
      await server.listen();
      console.log("Seibu capture server ready");
    `], { cwd: web, env: { ...process.env, CF_PAGES_COMMIT_SHA: sha }, detached: true, stdio: ["ignore", "pipe", "inherit"] });
    const exited = once(server, "exit");
    try {
      await Promise.race([
        new Promise(resolve => server.stdout.on("data", chunk => {
          process.stdout.write(chunk);
          if (String(chunk).includes("Seibu capture server ready")) resolve();
        })),
        exited.then(([code]) => { throw new Error(`Vite exited ${code}`); }),
      ]);
      ego(`const capture = ${capture};
        await capture(${JSON.stringify({ revision, sha, url, output, taskName })});`);
    } finally {
      if (server.exitCode === null && server.signalCode === null) process.kill(-server.pid, "SIGTERM");
      await exited;
    }
  }
} finally {
  ego(`const entry = (await listTaskSpaces()).find(space => space.name === ${JSON.stringify(taskName)});
    if (entry) {
      const task = await taskSpace(entry.id);
      await task.finish({ keep: [] });
    }`);
}
