import { expect, it, vi } from "vitest";
import { Explorer } from "./explorer.ts";

it("starts station audio after the first ready overview frame on a non-cold-open entry", () => {
  const startAudio = vi.fn();
  const startPlayablePresentation = vi.fn();
  const render = vi.fn();
  const explorer = Object.assign(Object.create(Explorer.prototype), {
    coldOpenStreet: false,
    previewNext: true,
    station: { key: "shinjuku" },
    phase: "composer",
    mode: "overview",
    audio: { context: {} },
    stationAudio: {},
    stationAudioDeferred: true,
    stationScene: { startAudio, startPlayablePresentation },
    timer: { update() {}, getDelta: () => 0, getElapsed: () => 0 },
    step() {},
    render,
  });

  explorer.startStationAudio();
  expect(startAudio).not.toHaveBeenCalled();
  explorer.frame();
  expect(startAudio).not.toHaveBeenCalled();
  render.mockClear();

  explorer.phase = "ready";
  explorer.frame();
  expect(startAudio).toHaveBeenCalledAfter(render);
  expect(startPlayablePresentation).not.toHaveBeenCalled();
  explorer.frame();
  expect(startAudio).toHaveBeenCalledTimes(1);
});
