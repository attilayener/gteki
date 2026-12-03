// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
// Start the local web dev server on port 5288, then run this file from the worktree root.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const directory = "/private/tmp/gteki-tenants1127/s5/sheet";
const root = process.cwd();
const { stores } = JSON.parse(readFileSync("stations/shinjuku/data/depato-floors.json", "utf8"));
const firstFloor = id => stores.find(store => store.id === id).floors.find(floor => floor.level === "1F");
const isetan = stores.find(store => store.id === "isetan-shinjuku-main");
const floor = firstFloor(isetan.id);
const names = ["ヴァンドーム青山 プルミエール", "LILY BROWN", "ジバンシイ"];
const tenants = names.map((name, i) =>
  (i === 1 ? firstFloor("lumine-est-shinjuku") : floor).tenants.find(tenant => tenant.ja === name));
const taskName = `Depato sign sheet ${randomUUID()}`;
const sourceSha = execFileSync("rtk", ["git", "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const input = { directory, root, sourceSha, store: { ...isetan, id: "tenant-sign-sheet", floors: [{ ...floor, tenants }] } };

async function capture({ directory, root, sourceSha, store }) {
  const fs = await import("node:fs/promises");
  await fs.mkdir(directory, { recursive: true });
  const page = task.page("p1");
  const receipt = [];
  for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 390, height: 844 }]) {
    const { name, width, height } = viewport;
    await page.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: name === "phone" });
    await page.goto("http://127.0.0.1:5288/?station=shinjuku&next=1&qaCrowd=off&qaTimeBand=morning");
    await page.waitForFunction(() => window.__gteki?.phase() === "ready", undefined, { timeout: 60000 });
    const result = await page.evaluate(async ({ root, store, viewport }) => {
      const station = `/@fs${root}/stations/ikebukuro/scene/depato`;
      const { buildDepatoInterior } = await import(`${station}/interior.ts`);
      const { depatoLayout } = await import(`${station}/layout.ts`);
      const { name, width, height } = viewport;
      const qa = window.__gteki;
      const { explorer } = qa.scanProbe();
      qa.holdFrames(true);
      await document.fonts.load('600 32px "GTEki Sign JP"');
      const threePath = (await fetch("/src/explorer/explorer.ts").then(r => r.text()))
        .match(/import \* as THREE from "([^"]+)"/)[1];
      const THREE = await import(threePath);
      const plan = depatoLayout({
        store, footprint: [[-7, -15], [6, -15], [6, 15], [-7, 15]],
        elevations: { "1F": 0 }, circulation: { aisleX: 0, from: -16, to: -2 },
        entrances: [], poiId: "tenant-sign-sheet", sourceId: "tenant-sign-sheet",
      });
      const x = -3.3, front = x + 0.475;
      plan.counters = [0, 4, 8].map(z => [x, z]);
      const landmark = store.floors[0].tenants[2].ja;
      const signs = { accent: "#1F5D4A", doorZ: -4, zone: { text: "化粧品", z: 2.5 }, landmark };
      const interior = buildDepatoInterior({ THREE, quality: qa.quality() }, plan, undefined, undefined, signs);
      const scene = new THREE.Scene();
      scene.add(interior.root);
      const { renderer } = explorer;
      renderer.setPixelRatio(1);
      renderer.setSize(width, height, false);
      const camera = new THREE.PerspectiveCamera(name === "phone" ? 70 : 50, width / height, 0.05, 50);
      interior.setAvatar({ x: 0, y: 0, z: 0 });
      interior.update(camera);
      // The blade turns across the aisle. Its centre is measured from the same
      // canvas font and padding as the atlas panel.
      const measure = document.createElement("canvas").getContext("2d");
      measure.font = '600 58px "GTEki Sign JP"';
      const bladeX = front + (Math.ceil(measure.measureText(landmark).width) + 16) / 384;
      const samples = [
        ["door", "Store and floor", 0, 3.22, signs.doorZ, 0, -1],
        ["zone", "Zone marker", 0, 3.05, signs.zone.z, 0, -1],
        ["long", "Long Japanese", front, 1.66, 0, 1, 0],
        ["compact", "Latin · compact counter", front, 1.66, 4, 1, 0],
        ["bilingual", "Bilingual", front, 1.66, 8, 1, 0],
        ["blade", "Landmark blade", bladeX, 2.15, 8, 0, -1],
      ];
      const sheet = document.createElement("canvas");
      sheet.width = width; sheet.height = height;
      const ctx = sheet.getContext("2d");
      ctx.fillStyle = "#211f1e"; ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#f3eadc"; ctx.textBaseline = "middle";
      ctx.font = `600 ${name === "phone" ? 15 : 23}px system-ui`;
      ctx.fillText("Tenant sign sheet · 3 m", 12, 18);
      ctx.font = `${name === "phone" ? 11 : 16}px system-ui`;
      const columns = name === "phone" ? 2 : 4;
      const rows = 12 / columns;
      const tileW = width / columns, tileH = (height - 36) / rows;
      const surface = renderer.domElement;
      const frames = [];
      const render = (sample, degrees, distance) => {
        const [key, label, sx, y, z, nx, nz] = sample;
        const angle = degrees * Math.PI / 180;
        camera.position.set(sx + (nx * Math.cos(angle) - nz * Math.sin(angle)) * distance,
          1.62, z + (nz * Math.cos(angle) + nx * Math.sin(angle)) * distance);
        camera.lookAt(sx, y, z);
        renderer.render(scene, camera);
        return { key, label, degrees, distance, camera: camera.position.toArray(), aim: [sx, y, z],
          triangles: renderer.info.render.triangles, draws: renderer.info.render.calls, png: surface.toDataURL("image/png") };
      };
      for (const sample of samples) for (const degrees of [0, 30]) {
        const frame = render(sample, degrees, 3);
        const col = frames.length % columns, row = Math.floor(frames.length / columns);
        const cropH = name === "phone" ? height * 0.66 : height;
        const scale = Math.min((tileW - 4) / width, (tileH - 19) / cropH);
        ctx.drawImage(surface, 0, (height - cropH) / 2, width, cropH,
          col * tileW + (tileW - width * scale) / 2, 36 + row * tileH, width * scale, cropH * scale);
        ctx.fillText(`${frame.label} · ${degrees}°`, col * tileW + 6, 36 + (row + 1) * tileH - 9);
        frames.push(frame);
      }
      frames.push(render(samples.at(-1), Math.asin(-bladeX / 10) * 180 / Math.PI, 10));
      interior.dispose();
      return { sheet: sheet.toDataURL("image/png"), frames, quality: qa.quality() };
    }, { root, store, viewport });
    const save = (file, png) => fs.writeFile(`${directory}/${file}`, Buffer.from(png.split(",")[1], "base64"));
    await save(`${name}.png`, result.sheet);
    for (const { png, ...row } of result.frames) {
      const file = `${name}-${row.key}-${row.distance}m-${Math.round(row.degrees)}deg.png`;
      await save(file, png);
      receipt.push({ file, ...row, quality: result.quality, viewport });
    }
    console.log(`${name} ${width}×${height}, game tier ${result.quality}, ${result.frames.length} frames`);
  }
  const capturedAt = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Tokyo" }) + " JST";
  await fs.writeFile(`${directory}/frames.json`, JSON.stringify({ capturedAt, sourceSha, frames: receipt }, null, 2) + "\n");
}

const ego = script => execFileSync("ego-browser", ["nodejs"], { input: script, stdio: ["pipe", "inherit", "inherit"] });
ego(`const task = await taskSpace(${JSON.stringify(taskName)}); console.log({ taskSpaceId: task.spaceId });
await (${capture})(${JSON.stringify(input)});`);
ego(`const task = await taskSpace(${JSON.stringify(taskName)}); await task.finish({ keep: [] });`);
