import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { expect, it, vi } from "vitest";
import { loadShinjukuBundle } from "../data/bundle.ts";
import { assembleScene } from "./scene.ts";
import { createTrainSound } from "./train-sound.ts";

function audioPort() {
  const sampleRate = 100;
  const param = () => ({
    value: 0,
    setTargetAtTime(value: number) { this.value = value; },
    linearRampToValueAtTime(value: number) { this.value = value; },
  });
  const node = () => ({ connect: (next: unknown) => next, disconnect() {} });
  const starts: { buffer: unknown; offset: number }[] = [];
  const createBuffer = (numberOfChannels: number, length: number, rate: number) => {
    const samples = new Float32Array(length);
    return { numberOfChannels, sampleRate: rate, duration: length / rate, getChannelData: () => samples };
  };
  const destination = node() as unknown as AudioNode;
  const context = {
    sampleRate, destination, currentTime: 0, state: "running",
    listener: { setPosition() {}, setOrientation() {} },
    createBuffer,
    decodeAudioData: async () => createBuffer(1, 60 * sampleRate, sampleRate),
    createBufferSource: () => ({
      ...node(), buffer: null as unknown,
      start(_when = 0, offset = 0) { starts.push({ buffer: this.buffer, offset }); },
      stop() {},
    }),
    createGain: () => ({ ...node(), gain: param() }),
    createBiquadFilter: () => ({ ...node(), frequency: param(), Q: param() }),
    createConvolver: node,
    createOscillator: () => ({ ...node(), frequency: param(), start() {}, stop() {} }),
    createPanner: () => ({ ...node(), positionX: param(), positionY: param(), positionZ: param() }),
  } as unknown as AudioContext;
  return { context, destination, starts };
}

it("plays the station layers after a failed recording fetch and the next zone", async () => {
  const { context, destination } = audioPort();
  const { bundle } = loadShinjukuBundle();
  const canvas = new Proxy({}, {
    get: (_target, key) => (key === "createLinearGradient" || key === "createRadialGradient")
      ? () => ({ addColorStop() {} }) : () => undefined,
  });
  vi.stubGlobal("document", { createElement: () => ({ width: 1, height: 1, getContext: () => canvas }) });
  let fail = true;
  vi.stubGlobal("fetch", async (url: string) => {
    if (fail && url.endsWith("/ic-gate-hatchonawate.opus")) {
      fail = false;
      return new Response(null, { status: 503 });
    }
    return new Response(new Uint8Array(await readFile(new URL(url))));
  });
  const logged = vi.spyOn(console, "error");
  let scene: ReturnType<typeof assembleScene> | undefined;
  try {
    scene = assembleScene({ THREE, bundle, quality: "low", previewNext: true,
      enuToRenderer: ({ x, y, z }) => [x, z, -y],
    } as Parameters<typeof assembleScene>[0]);
    scene.startAudio!({ context, destination });
    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("J11 station audio failed", expect.any(Error)));
    scene.setAcousticZone!("platform");
    const camera = new THREE.PerspectiveCamera();
    await vi.waitFor(() => {
      scene!.update!(0.25, 0, camera);
      const info = scene!.audioInfo!();
      expect(info.ambience?.bedGain).toBeGreaterThan(0);
      expect(info.escalator?.gain).toBeGreaterThan(0);
    });
  } finally {
    scene?.dispose();
    logged.mockRestore();
    vi.unstubAllGlobals();
  }
}, 15_000);

it("initializes station audio after a zone change during the failed recording load", async () => {
  const { context, destination } = audioPort();
  const { bundle } = loadShinjukuBundle();
  const canvas = new Proxy({}, {
    get: (_target, key) => (key === "createLinearGradient" || key === "createRadialGradient")
      ? () => ({ addColorStop() {} }) : () => undefined,
  });
  vi.stubGlobal("document", { createElement: () => ({ width: 1, height: 1, getContext: () => canvas }) });
  let failFirstLoad!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { failFirstLoad = resolve; });
  let first = true;
  vi.stubGlobal("fetch", async (url: string) => {
    if (first && url.endsWith("/ic-gate-hatchonawate.opus")) {
      first = false;
      return pending;
    }
    return new Response(new Uint8Array(await readFile(new URL(url))));
  });
  const logged = vi.spyOn(console, "error");
  let scene: ReturnType<typeof assembleScene> | undefined;
  try {
    scene = assembleScene({ THREE, bundle, quality: "low", previewNext: true,
      enuToRenderer: ({ x, y, z }) => [x, z, -y],
    } as Parameters<typeof assembleScene>[0]);
    scene.startAudio!({ context, destination });
    scene.setAcousticZone!("platform");
    failFirstLoad(new Response(null, { status: 503 }));
    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("J11 station audio failed", expect.any(Error)));
    await vi.waitFor(() => expect(scene!.audioInfo!().ambience).not.toBeNull());
  } finally {
    scene?.dispose();
    logged.mockRestore();
    vi.unstubAllGlobals();
  }
}, 15_000);

it("starts a missed arrival at the current offset when the listener reaches the platform", () => {
  const { context, destination, starts } = audioPort();
  const recorded = context.createBuffer(1, 36 * context.sampleRate, context.sampleRate);
  const sound = createTrainSound({ context, destination, recorded, chimeAt() {} });
  const stop = { x: 0, y: 0, z: 0 };
  const far = { ...stop, x: 41 };
  const track = { tt: 337.75, headway: 360, stop, stopEnds: [stop, stop] as [typeof stop, typeof stop], pos: null };
  try {
    sound.update([track], far);
    sound.update([{ ...track, tt: 338 }], far);
    sound.update([{ ...track, tt: 345 }], far);
    sound.update([{ ...track, tt: 345.25 }], stop);
    sound.update([{ ...track, tt: 345.5 }], stop);
    expect(starts.filter(({ buffer }) => buffer === recorded).map(({ offset }) => offset)).toEqual([7.25]);
  } finally {
    sound.dispose();
  }
});
