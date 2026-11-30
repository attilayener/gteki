import { expect, it } from "vitest";
import { resolveStationLook } from "./station-look.ts";

const resolve = (query: string, instant: string) => resolveStationLook(new URLSearchParams(query), new Date(instant));
const beforeDawn = "2026-11-28T20:59:00Z";
const dawn = "2026-11-28T21:00:00Z";

it("defaults to the Tokyo 06:00–17:59 day window", () => {
  expect(resolve("", beforeDawn)).toBe("night");
  expect(resolve("", dawn)).toBe("day");
  expect(resolve("", "2026-11-29T08:59:00Z")).toBe("day");
  expect(resolve("", "2026-11-29T09:00:00Z")).toBe("night");
  expect(resolve("look=v2", beforeDawn)).toBe("night");
  expect(resolve("look=auto", "2026-11-29T08:59:00Z")).toBe("day");
});

it("leaves the rail preview on its own camera and scenery setup", () => {
  expect(resolve("station=shinjuku&next=1", beforeDawn)).toBeUndefined();
  expect(resolve("next=1&look=day", dawn)).toBeUndefined();
});

it("uses a pinned QA band unless look explicitly overrides it", () => {
  for (const band of ["morning", "midday", "day", "afternoon"]) {
    expect(resolve(`qaTimeBand=${band}`, beforeDawn)).toBe("day");
  }
  for (const band of ["night", "evening", "dusk"]) {
    expect(resolve(`qaTimeBand=${band}`, dawn)).toBe("night");
  }
  expect(resolve("qaTimeBand=night&look=day", beforeDawn)).toBe("day");
  expect(resolve("qaTimeBand=morning&look=night", dawn)).toBe("night");
  expect(resolve("qaTimeBand=morning&look=legacy", dawn)).toBeUndefined();
  expect(resolve("look=anime", beforeDawn)).toBe("day");
  expect(resolve("look=dusk", dawn)).toBe("night");
});
