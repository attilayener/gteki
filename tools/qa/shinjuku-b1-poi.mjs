// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
// Run with ego-browser nodejs under the GPU window. See the capture runner in the issue evidence.
const fs = await import("node:fs/promises");
const assert = (await import("node:assert/strict")).default;
const out = "/private/tmp/gteki-1774-poi";
const { main, head, baseline, candidate } = JSON.parse(await fs.readFile(out + "/revisions.json", "utf8"));
const task = await taskSpace("Shinjuku B1 POI labels #1774");
await fs.writeFile(out + "/ego-space.txt", String(task.spaceId));
const page = task.page("p1");
const results = [];
const checkpoints = new Map();

for (const [revision, origin] of [["main", main], ["head", head]]) {
  for (const [width, height] of [[390, 844], [824, 1678]]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", {
      width, height, deviceScaleFactor: 1, mobile: true, screenWidth: width, screenHeight: height,
    });
    await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    for (const next of [false, true]) {
      const key = `${width}x${height}-${next ? "next" : "default"}`;
      await page.goto(`${origin}/?lang=ja&qaTimeBand=morning&qaCrowdSeed=1774${next ? "&next=1" : ""}`, { timeout: 90_000, waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__gteki?.phase() === "ready" && window.__gteki.route()?.ok, undefined, { timeout: 120_000 });
      await page.waitForSelector(".cold-open .primary", { state: "visible", timeout: 120_000 });
      await page.evaluate(() => window.__gteki.holdFrames(true));
      await page.click(".cold-open .primary", { label: "Start Shinjuku guided walk" });
      const replay = await page.evaluate(() => {
        const qa = window.__gteki;
        const { explorer } = qa.scanProbe();
        explorer.setGuidePaused(true);
        const { pts, cum } = explorer.guide;
        const b1 = explorer.station.bundle.floors.find(floor => floor.id === "toei-nwd-m1");
        const level = cum.filter((_, i) => Math.abs(pts[i].y - b1.renderElevationM) <= 0.65);
        const gl = explorer.renderer.getContext();
        const debug = gl.getExtension("WEBGL_debug_renderer_info");
        return {
          viewport: [innerWidth, innerHeight], touch: matchMedia("(pointer: coarse)").matches,
          start: level[0], end: level.at(-1), gpu: debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL),
        };
      });
      assert.deepEqual(replay.viewport, [width, height]);
      assert(replay.touch && replay.end > replay.start, `${key}: expected touch emulation and a B1 walk`);
      assert(replay.gpu && !/swiftshader|llvmpipe|software/i.test(replay.gpu), `Expected GPU WebGL, got ${replay.gpu}`);

      const samples = [];
      let middle = revision === "main" ? 6 : checkpoints.get(key);
      let capturedCollision = false;
      for (let i = 0; i <= 12; i++) {
        const distance = replay.start + (replay.end - replay.start) * (i + 1) / 14;
        const sample = await page.evaluate(({ distance, warmUp }) => {
          const qa = window.__gteki;
          const { explorer } = qa.scanProbe();
          qa.seekGuide(distance);
          explorer.simulate(warmUp ? 1 : 0.25);
          explorer.simulate(0); // Measure the attached CSS2D labels before reading their painted boxes.
          const crowd = explorer.scene.getObjectByName("crowd_low");
          const { position, part } = crowd.geometry.attributes;
          const p = explorer.camera.position.clone();
          const lo = p.clone().setScalar(Infinity), hi = p.clone().setScalar(-Infinity);
          // The merged low-tier mesh starts with the jacket geometry, followed by the shirt (part tag 1).
          for (let j = 0; j < position.count && part.getY(j) === 0; j++) {
            p.fromBufferAttribute(position, j);
            lo.min(p);
            hi.max(p);
          }
          const matrix = crowd.matrixWorld.clone();
          const frame = explorer.renderer.domElement.getBoundingClientRect();
          const subjects = [];
          for (let j = 0; j < crowd.count; j++) {
            crowd.getMatrixAt(j, matrix);
            if (matrix.elements[5] === 0) continue;
            matrix.premultiply(crowd.matrixWorld).premultiply(explorer.camera.matrixWorldInverse);
            const corners = [];
            for (let k = 0; k < 8; k++) {
              p.set(k & 1 ? hi.x : lo.x, k & 2 ? hi.y : lo.y, k & 4 ? hi.z : lo.z).applyMatrix4(matrix);
              corners.push(p.clone());
            }
            const near = -explorer.camera.near;
            const points = corners.filter(point => point.z <= near);
            for (let k = 0; k < 8; k++) for (const bit of [1, 2, 4]) {
              if (k & bit) continue;
              const a = corners[k], b = corners[k | bit];
              if ((a.z < near) !== (b.z < near)) points.push(a.clone().lerp(b, (near - a.z) / (b.z - a.z)));
            }
            if (!points.length) continue;
            for (const point of points) point.applyMatrix4(explorer.camera.projectionMatrix);
            const x = points.map(point => frame.left + (1 + point.x) * frame.width / 2);
            const y = points.map(point => frame.top + (1 - point.y) * frame.height / 2);
            subjects.push({ kind: "commuter", left: Math.min(...x), right: Math.max(...x), top: Math.min(...y), bottom: Math.max(...y) });
          }
          const cat = explorer.catScreenBox();
          if (cat) subjects.push({ kind: "cat", ...cat });
          const visible = [...document.querySelectorAll(".poi-label")].filter(el => {
            const style = getComputedStyle(el);
            return style.display !== "none" && style.visibility === "visible" && Number(style.opacity) > 0;
          });
          const overlaps = visible.flatMap(el => {
            const box = el.getBoundingClientRect();
            return subjects.filter(s =>
              Math.max(s.left, box.left, frame.left) < Math.min(s.right, box.right, frame.right) &&
              Math.max(s.top, box.top, frame.top) < Math.min(s.bottom, box.bottom, frame.bottom)
            ).map(s => ({ label: el.textContent, subject: s.kind }));
          });
          return { distance, floorY: explorer.pos.y, labels: visible.length, commuters: subjects.length - Number(Boolean(cat)), cat: Boolean(cat), overlaps };
        }, { distance, warmUp: i === 0 });
        samples.push(sample);
        if (revision === "main" && !capturedCollision && i > 0 && i < 12 && sample.overlaps.length) {
          middle = i;
          capturedCollision = true;
        }
        const still = i === 0 ? "early" : i === 12 ? "late" : i === middle ? "middle" : null;
        if (still) await page.screenshot({ path: `${out}/${key}-${still}-${revision}.png` });
      }
      if (revision === "main") checkpoints.set(key, middle);
      results.push({ revision, sha: revision === "main" ? baseline : candidate, key, gpu: replay.gpu, middle, samples });
      await fs.writeFile(out + "/overlap.json", JSON.stringify({ capturedAt: new Date().toISOString(), results }, null, 2) + "\n");
      console.log(`${new Date().toISOString()} ${revision} ${key}: ${samples.reduce((n, s) => n + s.overlaps.length, 0)} overlaps across ${samples.length} B1 poses`);
    }
  }
}
const mainOverlaps = results.filter(r => r.revision === "main").flatMap(r => r.samples.flatMap(s => s.overlaps));
assert(mainOverlaps.length > 0, "The fixed Shinjuku B1 replay must reproduce the POI overlap on main");
for (const run of results.filter(r => r.revision === "head")) {
  assert(run.samples.some(s => s.labels && s.commuters && s.cat), `${run.key}: expected labels, commuters and the cat in the replay`);
  assert.deepEqual(run.samples.flatMap(s => s.overlaps), [], `${run.key}: B1 pills overlap the cat or commuters`);
}
console.log("PASS: main reproduces the overlap and head clears it in both phone sizes and modes");
