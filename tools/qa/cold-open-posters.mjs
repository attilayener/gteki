// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { resolve } from "node:path";

const out = resolve(process.argv[2] ?? "/private/tmp/gteki-1772");
const evidenceOnly = process.argv[3] === "--evidence-only";
const assets = resolve("apps/web/public/cold-open");
const dist = resolve("apps/web/dist/cold-open");
const origin = "http://127.0.0.1:5288";
const serverName = `gteki-posters-${process.pid}`;
const profiles = [];
for (const [device, width, height, cap] of [["desktop", 1440, 900, 49096], ["phone", 412, 839, 36620]]) {
  for (const next of [false, true]) {
    for (const night of [false, true]) {
      const name = `poster-${device}${next ? "-next" : ""}${night ? "-night" : ""}`;
      const query = new URLSearchParams({ qaTimeBand: night ? "evening" : "midday" });
      if (next) query.set("next", "1");
      profiles.push({ name, device, width, height, cap, next, night, url: `${origin}/?${query}` });
    }
  }
}
const run = (program, args) => execFileSync(program, args, { stdio: "inherit" });
mkdirSync(out, { recursive: true });
run("pnpm", ["build"]);
const server = spawn("pnpm", ["--dir", "apps/web", "exec", "vite", "preview", "--host", "127.0.0.1", "--port", "5288", "--strictPort"], {
  detached: true, stdio: ["ignore", "pipe", "inherit"],
});
const ego = spawn("/Applications/ego lite.app/Contents/MacOS/ego lite", [
  "--headless", "--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=metal",
  `--ego-server-name=${serverName}`, `--user-data-dir=${out}/${serverName}`, "--remote-debugging-port=0",
], { stdio: ["ignore", "ignore", "pipe"] });

async function ready(child, stream, expected) {
  const timer = setTimeout(() => child.kill(), 30_000);
  try {
    await Promise.race([
      new Promise((done) => stream.on("data", (chunk) => {
        process.stderr.write(chunk);
        if (chunk.toString().includes(expected)) done();
      })),
      once(child, "exit").then(([code, signal]) => { throw new Error(`Startup for ${expected} exited ${code ?? signal}`); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function browser(mode) {
  const cdpPort = Number(readFileSync(`${out}/${serverName}/DevToolsActivePort`, "utf8").split("\n")[0]);
  const child = spawn("ego-browser", [`--ego-server-name=${serverName}`, "nodejs"], {
    stdio: ["pipe", "inherit", "inherit"],
  });
  child.stdin.end(`const settings = ${JSON.stringify({ out, profiles, mode, cdpPort })};\n${readFileSync(new URL("./cold-open-browser.mjs", import.meta.url), "utf8")}`);
  const [code, signal] = await once(child, "exit");
  if (code !== 0) throw new Error(`ego-browser ${mode} exited ${code ?? signal}`);
}

try {
  await Promise.all([
    ready(server, server.stdout, origin),
    ready(ego, ego.stderr, "DevTools listening"),
  ]);
  if (!evidenceOnly) {
    await browser("art");

    const files = {};
    for (const { name, cap } of profiles) {
      const source = `${out}/${name}.png`;
      const encoded = `${out}/${name}.webp`;
      let bytes;
      for (let target = cap; target > 0; target -= 1000) {
        run("cwebp", ["-quiet", "-m", "6", "-pass", "10", "-size", String(target), source, "-o", encoded]);
        bytes = statSync(encoded).size;
        if (bytes <= cap) break;
      }
      if (bytes > cap) throw new Error(`${name}: ${bytes} bytes exceeds ${cap}`);
      copyFileSync(encoded, `${dist}/${name}.webp`);
      files[`${name}.webp`] = { source: `${name}.png`, bytes };
    }

    const encodedAt = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Tokyo" }) + " JST";
    const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    for (const name of Object.keys(files)) copyFileSync(`${out}/${name}`, `${assets}/${name}`);
    writeFileSync(`${assets}/provenance.json`, JSON.stringify({
      what: "Shinjuku Exit 1 live opening frames at boot-lift, without UI",
      sourceCommit, encodedAt,
      how: "tools/qa/cold-open-posters.mjs (ego-lite GPU, DPR 2, cwebp per-device byte cap)",
      budget: "Desktop at most 49,096 bytes, phone at most 36,620 bytes per response (J2: 6 MB to ready)",
      files,
    }, null, 2) + "\n");
    console.log(encodedAt, JSON.stringify(files));
  }

  await browser("transition");
  for (const { name, width, height } of profiles.filter(({ night }) => night)) {
    const dir = `${out}/${name}-transition`;
    for (const ms of [0, 250, 500, 1000]) {
      const size = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height", "-of", "csv=p=0:s=x", `${dir}/${ms}ms.jpg`], { encoding: "utf8" }).trim();
      if (size !== `${width * 2}x${height * 2}`) throw new Error(`${name} ${ms}ms: unexpected capture size ${size}`);
    }
    run("ffmpeg", ["-loglevel", "error", "-y", "-threads", "1", "-framerate", "24", "-i", `${dir}/frame-%d.jpg`,
      "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", `${dir}/lift.mp4`]);
  }
} finally {
  for (const child of [server, ego]) {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) continue;
    if (child === server) process.kill(-child.pid, "SIGTERM");
    else child.kill();
  }
}
