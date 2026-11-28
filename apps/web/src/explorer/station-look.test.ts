import { expect, it } from "vitest";
import { resolveStationLook } from "./station-look.ts";

it("uses Tokyo's 06:00–17:59 day window unless the URL forces the exterior or enables next", () => {
  const resolve = (query: string, instant: string) => resolveStationLook(new URLSearchParams(query), new Date(instant));
  const beforeDawn = "2026-11-28T20:59:00Z";
  const dawn = "2026-11-28T21:00:00Z";
  expect(resolve("look=v2", beforeDawn)).toBe("night");
  expect(resolve("look=v2", dawn)).toBe("day");
  expect(resolve("look=auto", "2026-11-29T08:59:00Z")).toBe("day");
  expect(resolve("look=v2", "2026-11-29T09:00:00Z")).toBe("night");
  expect(resolve("look=day", beforeDawn)).toBe("day");
  expect(resolve("look=night", dawn)).toBe("night");
  expect(resolve("look=anime", beforeDawn)).toBe("day");
  expect(resolve("look=dusk", dawn)).toBe("night");
  expect(resolve("next=1&look=v2", dawn)).toBeUndefined();
  expect(resolve("", dawn)).toBeUndefined();
});
