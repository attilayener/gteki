import { expect, it, vi } from "vitest";
import { Explorer } from "./explorer.ts";

it("starts station audio after the first ready overview frame on a non-cold-open entry", () => {
  const startPlayableAudio = vi.fn();
  const startPlayablePresentation = vi.fn();
  const render = vi.fn();
  const explorer = Object.assign(Object.create(Explorer.prototype), {
    coldOpenStreet: false,
    phase: "composer",
    mode: "overview",
    stationScene: { startPlayableAudio, startPlayablePresentation },
    timer: { update() {}, getDelta: () => 0, getElapsed: () => 0 },
    step() {},
    render,
  });

  explorer.frame();
  expect(startPlayableAudio).not.toHaveBeenCalled();
  render.mockClear();

  explorer.phase = "ready";
  explorer.frame();
  expect(startPlayableAudio).toHaveBeenCalledAfter(render);
  expect(startPlayablePresentation).not.toHaveBeenCalled();
  explorer.frame();
  expect(startPlayableAudio).toHaveBeenCalledTimes(1);
});
