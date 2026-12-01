// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: GTEki contributors
// Loaded by cold-open-posters.mjs inside the ego-browser Node runtime.
const { mkdir, writeFile } = await import("node:fs/promises");
const { out, profiles, mode, cdpPort } = settings;
const task = await taskSpace(`GTEki cold-open ${mode}`);
const page = task.page("p1");
const receipts = [];

try {
  await page.cdp("Network.enable");
  await page.cdp("Network.setCacheDisabled", { cacheDisabled: true });
  if (mode === "art") {
    await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${() => {
      new MutationObserver((_, observer) => {
        if (!document.querySelector("#cold-open-poster.lifting")) return;
        observer.disconnect();
        window.__gteki.holdFrames(true);
        const style = document.createElement("style");
        style.textContent = ".app > :not(.viewport), .viewport > :not(canvas) { visibility: hidden !important }";
        document.head.append(style);
        window.__posterFrame = true;
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ["class"] });
    }})()` });
  }

  for (const profile of mode === "art" ? profiles : profiles.filter(({ night }) => night)) {
    const { name, device, width, height, url } = profile;
    const mobile = device === "phone";
    await page.cdp("Emulation.setDeviceMetricsOverride", {
      width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: 2, mobile,
    });
    await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: mobile });
    console.log(name, mode, url);

    if (mode === "art") {
      await page.goto(url, { timeout: 30_000 });
      await page.waitForFunction(() => window.__posterFrame, undefined, { timeout: 120_000 });
      const state = await page.evaluate(() => {
        const g = window.__gteki;
        const e = g.scanProbe().explorer;
        const gl = e.renderer.getContext();
        const info = gl.getExtension("WEBGL_debug_renderer_info");
        return {
          renderer: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
          root: e.stationScene?.root?.name, phase: g.phase(), mode: g.mode(), quality: g.quality(),
          frame: g.openingFrame(), look: e.look, viewport: [innerWidth, innerHeight, devicePixelRatio],
        };
      });
      if (state.root !== "shinjuku-e27" || state.phase !== "ready" || !state.frame.shot ||
          !/ANGLE.*Metal/i.test(state.renderer) || String(state.viewport) !== String([width, height, 2])) {
        throw new Error(`${name}: ${JSON.stringify(state)}`);
      }
      const { data } = await page.cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      const image = Buffer.from(data, "base64");
      if (image.readUInt32BE(16) !== width * 2 || image.readUInt32BE(20) !== height * 2) {
        throw new Error(`${name}: incorrect screenshot dimensions`);
      }
      await writeFile(`${out}/${name}.png`, image);
      receipts.push({ name, ...state });
      continue;
    }

    const dir = `${out}/${name}-transition`;
    await mkdir(dir, { recursive: true });
    // The Ego wrapper reserves sessionId for routing; screencast ACK uses it as a frame number.
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const socket = new WebSocket(targets.find(({ id }) => id === page.targetId).webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    const frames = [];
    let id = 0;
    const send = (method, params) => socket.send(JSON.stringify({ id: ++id, method, params }));
    socket.addEventListener("message", ({ data: message }) => {
      const { method, params } = JSON.parse(message);
      if (method !== "Page.screencastFrame") return;
      const { sessionId, data, metadata } = params;
      send("Page.screencastFrameAck", { sessionId });
      const time = metadata.timestamp * 1000;
      frames.push({ time, data });
      while (frames[0].time < time - 2200) frames.shift();
    });
    let lift;
    try {
      send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: width * 2, maxHeight: height * 2 });
      await page.goto(url, { timeout: 30_000 });
      await page.waitForFunction(() => performance.now() >= (performance.getEntriesByName("boot-lift")[0]?.startTime ?? Infinity) + 1250,
        undefined, { timeout: 120_000 });
      lift = await page.evaluate(() => performance.timeOrigin + performance.getEntriesByName("boot-lift")[0].startTime);
    } finally {
      socket.close();
    }
    if (!frames.length) throw new Error(`${name}: no screencast frames`);

    const nearest = (ms) => frames.reduce((a, b) => Math.abs(a.time - lift - ms) <= Math.abs(b.time - lift - ms) ? a : b);
    const samples = [];
    for (const ms of [0, 250, 500, 1000]) {
      const frame = nearest(ms);
      if (Math.abs(frame.time - lift - ms) > 100) throw new Error(`${name}: no frame within 100 ms of ${ms}ms`);
      samples.push({ requestedMs: ms, capturedMs: Math.round(frame.time - lift) });
    }
    for (let i = 0; i < 36; i++) {
      await writeFile(`${dir}/frame-${i}.jpg`, Buffer.from(nearest(-250 + i * 1000 / 24).data, "base64"));
    }
    const bytes = await page.evaluate(() => performance.getEntriesByType("resource")
      .filter(({ name }) => name.includes("/cold-open/poster-"))
      .map(({ name, encodedBodySize }) => ({ file: new URL(name).pathname, encodedBodySize })));
    if (bytes.length !== 1 || bytes[0].file !== `/cold-open/${name}.webp` ||
        bytes[0].encodedBodySize <= 0 || bytes[0].encodedBodySize > profile.cap) {
      throw new Error(`${name}: unexpected poster transfer ${JSON.stringify(bytes)}`);
    }
    // Full-resolution capture can block past the next sample deadline. Use one fresh load per still.
    const stills = [];
    for (const ms of [0, 250, 500, 1000]) {
      await page.goto(url, { timeout: 30_000 });
      await page.waitForFunction(() => performance.getEntriesByName("boot-walk").length > 0,
        undefined, { timeout: 120_000 });
      const requestedAtMs = await page.evaluate(async (offset) => {
        const existing = performance.getEntriesByName("boot-lift")[0];
        const lift = existing ?? await new Promise((done) => {
          const observer = new PerformanceObserver((list) => {
            const mark = list.getEntriesByName("boot-lift")[0];
            if (!mark) return;
            observer.disconnect();
            done(mark);
          });
          observer.observe({ type: "mark", buffered: true });
        });
        const start = lift.startTime;
        const remaining = start + offset - performance.now();
        if (remaining > 0) await new Promise((done) => setTimeout(done, remaining));
        return Math.round(performance.now() - start);
      }, ms);
      const { data } = await page.cdp("Page.captureScreenshot", {
        format: "jpeg", quality: 95, captureBeyondViewport: false,
      });
      await writeFile(`${dir}/${ms}ms.jpg`, Buffer.from(data, "base64"));
      stills.push({ targetMs: ms, requestedAtMs });
    }
    receipts.push({ name, stills, screencastSamples: samples, bytes });
  }
  const time = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Tokyo" }) + " JST";
  await writeFile(`${out}/${mode}.json`, JSON.stringify({ time, receipts }, null, 2) + "\n");
} finally {
  await task.finish({ keep: [] });
}
