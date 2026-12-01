// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
// Run with ego-browser nodejs against the production builds prepared by the capture runner.
const fs = await import("node:fs/promises");
const assert = (await import("node:assert/strict")).default;
const out = "/private/tmp/gteki-1774-poi";
const { main, head, baseline, candidate } = JSON.parse(await fs.readFile(out + "/r4-revisions.json", "utf8"));
const spaceName = "Shinjuku B1 POI labels #1774";
const existing = (await listTaskSpaces()).find(space => space.name === spaceName);
const task = !existing ? await taskSpace(spaceName)
  : existing.ownership === "user" ? await claimTaskSpace(existing.id)
  : existing.ownership === "agentDelegatedToUser" ? await takeOverTaskSpace(existing.id)
  : await taskSpace(existing.id);
await fs.writeFile(out + "/ego-space.txt", String(task.spaceId));
const page = (await task.pages())[0] ?? await task.adopt((await task.tabs())[0].page);
const results = [];
const validations = [];
const clips = [];

for (const [width, height] of [[390, 844], [824, 1678]]) {
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: 1, mobile: true, screenWidth: width, screenHeight: height,
  });
  await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  for (const next of [false, true]) {
    const key = `${width}x${height}-${next ? "next" : "default"}`;
    for (const [revision, origin] of [["main", main], ["head", head]]) {
      const slug = `r4-${key}-${revision}`;
      await page.goto(`${origin}/?lang=ja&qaTimeBand=morning&qaCrowdSeed=1774${next ? "&next=1" : ""}`, { timeout: 90_000, waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__gteki?.phase() === "ready" && window.__gteki.route()?.ok, undefined, { timeout: 120_000 });
      await page.waitForSelector(".cold-open .primary", { state: "visible", timeout: 120_000 });
      await page.evaluate(() => window.__gteki.holdFrames(true));
      await page.click(".cold-open .primary", { label: "Start Shinjuku guided walk" });
      const replay = await page.evaluate(() => {
        const qa = window.__gteki;
        const { explorer } = qa.scanProbe();
        const T = window.__poiMaskThree;
        explorer.setGuidePaused(true);
        const { pts, cum } = explorer.guide;
        const paths = explorer.navmeshPaths;
        const floor = "toei-nwd-m1";
        const legs = qa.route().steps.filter(step => step.fromFloorId === floor && step.toFloorId === floor)
          .map(step => paths?.edges[step.edgeId]?.[step.reversed ? "reverse" : "forward"])
          .filter(path => path?.slice(1, -1).some(([x, y, z]) =>
            pts.some(point => Math.hypot(point.x - x, point.y - z, point.z + y) < 1e-6)));
        if (paths?.station !== "shinjuku" || !legs.length) throw Error("No active baked B1 navmesh waypoints");
        const b1 = explorer.station.bundle.floors.find(f => f.id === floor);
        const level = cum.filter((_, i) => Math.abs(pts[i].y - b1.renderElevationM) <= 0.65);
        const { renderer, scene, camera } = explorer;
        const gl = renderer.getContext();
        const debug = gl.getExtension("WEBGL_debug_renderer_info");

        // Use the original shaders and depth-tested scene, marking only surviving jacket and cat fragments.
        const crowd = scene.getObjectByName("crowd_low");
        const part = crowd.geometry.getAttribute("part");
        let torsoEnd = 0;
        while (part.getX(torsoEnd) === 0) torsoEnd++;
        if (!torsoEnd || part.getY(torsoEnd) !== 1) throw Error("Expected jacket indices before the shirt");
        function marked(material, id, vertexCode = "") {
          const replacement = material.clone();
          replacement.customProgramCacheKey = () => "r3-mask:" + material.customProgramCacheKey() + id;
          replacement.onBeforeCompile = (shader, r) => {
            material.onBeforeCompile(shader, r);
            if (vertexCode) {
              shader.vertexShader = "flat out int r3Id;\n" + shader.vertexShader.replace("void main() {", "void main() {\n" + vertexCode);
              shader.fragmentShader = "flat in int r3Id;\n" + shader.fragmentShader;
            }
            const marker = `if (${id} > 0) gl_FragColor = vec4(251.0, float(${id}), 247.0, 255.0) / 255.0;`;
            const end = shader.fragmentShader.lastIndexOf("}");
            shader.fragmentShader = shader.fragmentShader.slice(0, end) + marker + "\n}";
          };
          return replacement;
        }
        const markedCrowd = marked(crowd.material, "r3Id", `r3Id = gl_VertexID < ${torsoEnd} ? gl_InstanceID + 1 : 0;`);
        const cats = [];
        const size = renderer.getDrawingBufferSize(new T.Vector2());
        const target = new T.WebGLRenderTarget(size.x, size.y);
        const data = new Uint8Array(size.x * size.y * 4);
        const frame = renderer.domElement.getBoundingClientRect();
        function mask() {
          const oldTarget = renderer.getRenderTarget();
          const shadows = renderer.shadowMap.autoUpdate;
          const oldCrowd = crowd.material;
          if (!cats.length) explorer.avatar.traverseVisible(mesh => {
            if (mesh.isMesh) {
              const old = mesh.material;
              cats.push([mesh, old, Array.isArray(old) ? old.map(m => marked(m, "254")) : marked(old, "254")]);
            }
          });
          try {
            renderer.shadowMap.autoUpdate = false;
            crowd.material = markedCrowd;
            for (const [mesh, , material] of cats) mesh.material = material;
            renderer.setRenderTarget(target);
            renderer.render(scene, camera);
            renderer.readRenderTargetPixels(target, 0, 0, size.x, size.y, data);
          } finally {
            for (const [mesh, material] of cats) mesh.material = material;
            crowd.material = oldCrowd;
            renderer.setRenderTarget(oldTarget);
            renderer.shadowMap.autoUpdate = shadows;
          }
          const boxes = new Map();
          for (let y = 0, j = 0; y < size.y; y++) for (let x = 0; x < size.x; x++, j += 4) {
            if (data[j] !== 251 || data[j + 2] !== 247) continue;
            const id = data[j + 1];
            if (id !== 254 && (id < 1 || id > crowd.count)) continue;
            let box = boxes.get(id);
            if (!box) boxes.set(id, box = { x0: x, y0: y, x1: x + 1, y1: y + 1, pixels: 0 });
            box.x0 = Math.min(box.x0, x); box.y0 = Math.min(box.y0, y);
            box.x1 = Math.max(box.x1, x + 1); box.y1 = Math.max(box.y1, y + 1);
            box.pixels++;
          }
          return [...boxes].filter(([, b]) => b.pixels >= 2).map(([id, b]) => ({
            kind: id === 254 ? "cat" : "commuter", instance: id === 254 ? -1 : id - 1, pixels: b.pixels,
            box: { x0: b.x0 / size.x * frame.width, x1: b.x1 / size.x * frame.width,
              y0: (size.y - b.y1) / size.y * frame.height, y1: (size.y - b.y0) / size.y * frame.height },
          }));
        }
        function visible() {
          return explorer.poiLabels.flatMap(({ obj, poiId }) => {
            const el = obj.element;
            const style = getComputedStyle(el);
            const box = el.getBoundingClientRect();
            if (!el.isConnected || style.display === "none" || style.visibility !== "visible" || Number(style.opacity) <= 0 ||
              box.right <= frame.left || box.left >= frame.right || box.bottom <= frame.top || box.top >= frame.bottom) return [];
            return [{ id: poiId, name: el.textContent, box: {
              x0: box.left - frame.left, x1: box.right - frame.left, y0: box.top - frame.top, y1: box.bottom - frame.top,
            } }];
          });
        }
        const intersects = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
        window.r3Probe = {
          sample(distance, warmUp, compareBoxes, checkGate) {
            qa.seekGuide(distance);
            explorer.subjectLabelHold?.clear();
            explorer.simulate(warmUp ? 1 : 0.25);
            // Finish the normal label sightline sweep at this fixed pose, independent of the frame budget.
            while (explorer.labelSweep.pending) {
              const label = explorer.poiLabels[explorer.labelSweep.take(explorer.poiLabels.length)];
              label.occluded = label.selected ? "none" : explorer.labelOccluded(label);
            }
            explorer.labelSweepDoneAt = performance.now();
            explorer.subjectLabelHold?.clear();
            explorer.simulate(0);
            const pixels = mask();
            const labels = visible();
            const overlaps = labels.flatMap(label => pixels.filter(s => intersects(s.box, label.box))
              .map(s => ({ id: label.id, label: label.name, subject: s.kind, instance: s.instance })));
            const projected = compareBoxes ? explorer.poiSubjects() : undefined;
            let hiddenGate;
            if (checkGate && !labels.some(l => l.id === "poi:gate:2")) {
              // Reveal the same pill at the same head pose with only subject protection disabled.
              const poiSubjects = explorer.poiSubjects;
              explorer.poiSubjects = () => [];
              explorer.subjectLabelHold.clear();
              explorer.simulate(0);
              const gate = visible().find(l => l.id === "poi:gate:2");
              explorer.poiSubjects = poiSubjects;
              explorer.simulate(0);
              const covered = [];
              if (gate) for (const subject of pixels.filter(s => intersects(s.box, gate.box))) {
                const id = subject.kind === "cat" ? 254 : subject.instance + 1;
                let count = 0;
                for (let y = 0; y < size.y; y++) {
                  const cy = (1 - (y + 0.5) / size.y) * frame.height;
                  if (cy < gate.box.y0 || cy >= gate.box.y1) continue;
                  for (let x = 0; x < size.x; x++) {
                    const cx = (x + 0.5) / size.x * frame.width;
                    if (cx < gate.box.x0 || cx >= gate.box.x1) continue;
                    const j = (y * size.x + x) * 4;
                    if (data[j] === 251 && data[j + 1] === id && data[j + 2] === 247) count++;
                  }
                }
                if (count) covered.push({ kind: subject.kind, instance: subject.instance, pixels: count });
              }
              hiddenGate = { pill: gate ?? null, covered };
            }
            return { distance, labels, overlaps, hiddenGate, ...(projected && { pixels, projected }) };
          },
          beginClip(distance) {
            qa.seekGuide(distance);
            explorer.subjectLabelHold?.clear();
            explorer.simulate(0.5);
            explorer.setGuidePaused(false);
            this.tick = 0;
            this.time = explorer.timer.getElapsed();
          },
          frame() {
            const visibility = [];
            for (let i = 0; i < 4; i++) {
              explorer.step(1 / 60, this.time + ++this.tick / 60);
              if (i % 2 === 1) {
                explorer.render(1 / 30);
                visibility.push({ seconds: this.tick / 60, distance: explorer.guide.s, labels: visible().map(l => l.id) });
              }
            }
            return visibility;
          },
        };
        return { start: level[0], end: level.at(-1), viewport: [innerWidth, innerHeight],
          touch: matchMedia("(pointer: coarse)").matches, gpu: debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL),
          bakedEdges: Object.keys(paths.edges).length, bakedB1Legs: legs.length };
      });
      assert.deepEqual(replay.viewport, [width, height]);
      assert(replay.touch && replay.end > replay.start, `${key}: expected touch emulation and a B1 walk`);
      assert(replay.gpu && !/swiftshader|llvmpipe|software/i.test(replay.gpu), `Expected GPU WebGL, got ${replay.gpu}`);
      const samples = [];
      for (let i = 0; i < 13; i++) {
        const distance = replay.start + (replay.end - replay.start) * (i + 1) / 14;
        const still = ({ 0: "early", 6: "middle", 12: "late" })[i];
        const compareBoxes = revision === "head" && width === 824 && next && [0, 4, 8].includes(i);
        const checkGate = revision === "head" && key === "390x844-default" && i === 1;
        const sample = await page.evaluate(({ distance, i, compareBoxes, checkGate }) =>
          window.r3Probe.sample(distance, i === 0, compareBoxes, checkGate),
        { distance, i, compareBoxes, checkGate });
        samples.push(sample);
        if (still) await page.screenshot({ path: `${out}/${slug}-${still}.png` });
        else if (compareBoxes) await page.screenshot({ path: `${out}/${slug}-mask-${i}.png` });
        if (sample.projected) {
          const delta = (p, m) => Math.max(...["x0", "y0", "x1", "y1"].map(edge => Math.abs(p.box[edge] - m.box[edge])));
          const pairs = sample.projected.flatMap(p => {
            const m = sample.pixels.find(m => m.kind === p.kind && m.instance === p.instance);
            return m ? [{ kind: p.kind, instance: p.instance, projected: p.box, pixels: m.box, delta: delta(p, m) }] : [];
          });
          // Report every comparison, including subjects with no counterpart.
          validations.push({ pose: i + 1, pairs, projected: sample.projected, pixels: sample.pixels });
        }
      }
      const visibleSamples = samples.filter(s => s.labels.length).length;
      const cleanVisibleSamples = samples.filter(s => s.labels.some(l => !s.overlaps.some(o => o.id === l.id))).length;
      const overlaps = samples.flatMap(s => s.overlaps);
      results.push({ revision, sha: revision === "main" ? baseline : candidate, key, ...replay, visibleSamples, cleanVisibleSamples, overlaps, samples });
      await fs.writeFile(out + "/r4-overlap.json", JSON.stringify({ capturedAt: new Date().toISOString(), results, validations }, null, 2) + "\n");
      console.log(`${new Date().toISOString()} ${slug}: ${visibleSamples}/13 visible, ${cleanVisibleSamples}/13 with a clear pill, ${overlaps.length} overlaps, ${replay.bakedEdges} edges and ${replay.bakedB1Legs} B1 legs`);

      if (width === 824) {
        const dir = `${out}/${slug}-frames`;
        if (revision === "head") await fs.mkdir(dir, { recursive: true });
        await page.evaluate(distance => window.r3Probe.beginClip(distance), replay.start + (replay.end - replay.start) / 14);
        const frames = [];
        for (let i = 0; i < 150; i++) {
          frames.push(...await page.evaluate(() => window.r3Probe.frame()));
          if (revision === "head") {
            const { data } = await page.cdp("Page.captureScreenshot", { format: "jpeg", quality: 88, captureBeyondViewport: false });
            await fs.writeFile(`${dir}/${String(i).padStart(4, "0")}.jpg`, Buffer.from(data, "base64"));
          }
        }
        const changes = {};
        const pills = new Set(frames.flatMap(f => f.labels));
        for (const id of pills) {
          const toggles = [];
          let shown = frames[0].labels.includes(id);
          for (const frame of frames.slice(1)) {
            const next = frame.labels.includes(id);
            if (next !== shown) toggles.push({ seconds: frame.seconds, shown: next });
            shown = next;
          }
          changes[id] = toggles;
        }
        clips.push({ revision, key, first: frames[0].distance, last: frames.at(-1).distance, changes, frames });
        await fs.writeFile(out + "/r4-toggles.json", JSON.stringify({ capturedAt: new Date().toISOString(), clips }, null, 2) + "\n");
      }
    }
  }
}

assert(results.some(r => r.revision === "main" && r.overlaps.length), "Main must reproduce a genuine overlap");
for (const base of results.filter(r => r.revision === "main")) {
  const fixed = results.find(r => r.revision === "head" && r.key === base.key);
  const gateSample = fixed.key === "390x844-default" ? fixed.samples[1] : undefined;
  const genuineOverlap = gateSample && !gateSample.labels.length && gateSample.hiddenGate?.covered.length;
  if (fixed.overlaps.length || fixed.visibleSamples + Number(Boolean(genuineOverlap)) < base.cleanVisibleSamples ||
      (gateSample?.hiddenGate && !gateSample.hiddenGate.covered.length)) {
    console.error(`${fixed.key}: overlap or visibility threshold failed`);
    process.exitCode = 1;
  }
  if (gateSample?.hiddenGate) console.log(`${fixed.key} pose 2 at ${gateSample.distance.toFixed(3)} m:`, JSON.stringify(gateSample.hiddenGate));
}
for (const frame of validations) {
  // Choose the least interrupted jacket silhouette from the independent pixel pass.
  // The measurement does not select a torso based on its agreement with the projection.
  const fill = ({ box, pixels }) => pixels / ((box.x1 - box.x0) * (box.y1 - box.y0));
  const torso = frame.pixels.filter(p => p.kind === "commuter" && p.pixels >= 100).sort((a, b) => fill(b) - fill(a))[0];
  frame.torso = frame.pairs.find(p => p.kind === "commuter" && p.instance === torso?.instance);
  frame.cat = frame.pairs.find(p => p.kind === "cat");
  if (!frame.torso || frame.torso.delta > 6 || !frame.cat || frame.cat.delta > 6) {
    console.error(`Pose ${frame.pose}: cat or reference commuter differs from the pixel mask by more than 6 CSS pixels`);
    process.exitCode = 1;
  }
}
await fs.writeFile(out + "/r4-overlap.json", JSON.stringify({ capturedAt: new Date().toISOString(), results, validations }, null, 2) + "\n");
const early = results.find(r => r.revision === "head" && r.key === "824x1678-next").samples[0];
if (!early.labels.some(l => l.name === "新宿駅（都営大江戸線）ホーム")) {
  console.error("The clear platform pill next to the cat is absent in the early wide-phone preview");
  process.exitCode = 1;
}
for (const clip of clips.filter(c => c.revision === "head")) {
  if (clip.last - clip.first < 3) {
    console.error(`${clip.key}: the clip did not traverse the B1 hall`);
    process.exitCode = 1;
  }
  for (const [id, events] of Object.entries(clip.changes)) {
    if (events.some((e, i) => !e.shown && events[i + 1]?.shown && events[i + 2] && events[i + 2].seconds - e.seconds <= 0.5)) {
      console.error(`${clip.key} ${id}: hide–show–hide inside 0.5 s`);
      process.exitCode = 1;
    }
  }
}
console.log(process.exitCode ? "R4 acceptance failed. See r4-overlap.json and r4-toggles.json." : "R4 overlap, label counts and clip flicker checks passed.");
