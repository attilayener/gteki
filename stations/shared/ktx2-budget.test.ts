import { describe, expect, it } from "vitest";
import {
  auditTextureBudget,
  estimateGpuTextureBytes,
  planZoneTextureStreaming,
  VRAM_TIER_BUDGETS,
  type Ktx2AssetEntry,
} from "./ktx2-budget.js";

type Variant = Ktx2AssetEntry["variants"][number];

function variant(url: string, format: Variant["format"], width = 1024, height = width): Variant {
  return { url, format, width, height };
}

function asset(id: string, priority: Ktx2AssetEntry["priority"], ...variants: Variant[]): Ktx2AssetEntry {
  return { id, priority, variants };
}

describe("shared zone texture budgets", () => {
  it("sets the desktop and phone limits in GPU bytes and pixels", () => {
    expect(VRAM_TIER_BUDGETS).toEqual({
      desktop: { maxGpuTextureBytes: 96 * 1024 ** 2, maxDimension: 2048 },
      phone: { maxGpuTextureBytes: 36 * 1024 ** 2, maxDimension: 1024 },
    });
  });

  it("counts rectangular mip levels and pads partial compressed blocks", () => {
    expect(estimateGpuTextureBytes(5, 3, "ktx2")).toBe(64);
    expect(estimateGpuTextureBytes(5, 3, "rgba")).toBe(72);
    expect(estimateGpuTextureBytes(1024, 1024, "ktx2")).toBe(1_398_128);
    expect(estimateGpuTextureBytes(1024, 1024, "rgba")).toBe(5_592_404);
  });

  it("queues hero signs, then near surfaces, then distant props with stable ID ties", () => {
    const entries = [
      asset("bench", "distant", variant("bench.ktx2", "ktx2")),
      asset("tile", "near", variant("tile.ktx2", "ktx2")),
      asset("north-sign", "hero", variant("north.ktx2", "ktx2")),
      asset("exit-sign", "hero", variant("exit.ktx2", "ktx2")),
    ];
    const plan = planZoneTextureStreaming(entries, "phone", { ktx2: true });
    expect(plan.queue.map(({ id }) => id)).toEqual(["exit-sign", "north-sign", "tile", "bench"]);
    expect(plan.gpuTextureBytes).toBe(5_592_512);
    expect(plan.warnings).toEqual([]);
  });

  it("chooses the largest fitting variant of the preferred format for each tier", () => {
    const entries = [asset("sign", "hero",
      variant("sign-small.ktx2", "ktx2", 512),
      variant("sign-desktop.ktx2", "ktx2", 2048, 1024),
      variant("sign-phone.ktx2", "ktx2", 512, 1024),
      variant("sign.webp", "webp"),
    )];
    const caps = { ktx2: true };
    expect(planZoneTextureStreaming(entries, "desktop", caps).queue[0]?.variant.url).toBe("sign-desktop.ktx2");
    expect(planZoneTextureStreaming(entries, "phone", caps).queue[0]?.variant.url).toBe("sign-phone.ktx2");
  });

  it("uses WebP then PNG as RGBA fallbacks without exceeding either dimension", () => {
    const entries = [
      asset("sign", "hero", variant("sign.ktx2", "ktx2"), variant("sign.png", "png"), variant("sign.webp", "webp")),
      asset("wall", "near", variant("wall.ktx2", "ktx2", 512, 2048), variant("wall.webp", "webp", 512, 2048), variant("wall.png", "png")),
      asset("bench", "distant", variant("bench.ktx2", "ktx2")),
    ];
    const plan = planZoneTextureStreaming(entries, "phone", { ktx2: false });
    expect(plan.queue.map(({ variant: { url }, gpuTextureBytes }) => [url, gpuTextureBytes])).toEqual([
      ["sign.webp", 5_592_404],
      ["wall.png", 5_592_404],
    ]);
    expect(plan.warnings).toEqual([{ kind: "no-compatible-variant", id: "bench" }]);
    expect(planZoneTextureStreaming(entries, "phone", { ktx2: true }).queue[1]?.variant.url).toBe("wall.png");
  });

  it("warns deterministically when a fallback exceeds the remaining VRAM budget", () => {
    const entries = Array.from({ length: 8 }, (_, index) =>
      asset(`sign-${index}`, "hero", variant(`sign-${index}.webp`, "webp")),
    );
    entries.push(asset("bench", "distant", variant("bench.png", "png", 1)));
    const caps = { ktx2: false };
    const plan = planZoneTextureStreaming(entries, "phone", caps);
    expect(plan.queue.map(({ id }) => id)).toEqual([
      "sign-0", "sign-1", "sign-2", "sign-3", "sign-4", "sign-5", "bench",
    ]);
    expect(plan.gpuTextureBytes).toBe(33_554_428);
    expect(plan.warnings).toEqual(["sign-6", "sign-7"].map((id) => ({
      kind: "budget-overflow", id, gpuTextureBytes: 5_592_404, remainingGpuTextureBytes: 4_194_312,
    })));
    expect(planZoneTextureStreaming([...entries].reverse(), "phone", caps)).toEqual(plan);
  });

  it("audits both capability paths and reports the complete demand for overflow", () => {
    const entries = Array.from({ length: 7 }, (_, index) =>
      asset(`sign-${index}`, "hero", variant(`sign-${index}.ktx2`, "ktx2"), variant(`sign-${index}.webp`, "webp")),
    );
    const phone = auditTextureBudget(entries, "phone");
    expect(phone.fits).toBe(false);
    expect(phone.ktx2.warnings).toEqual([]);
    expect(phone.fallback.requestedGpuTextureBytes).toBe(39_146_828);
    expect(phone.fallback.warnings).toMatchObject([{ kind: "budget-overflow", id: "sign-6" }]);
    expect(auditTextureBudget(entries, "desktop").fits).toBe(true);
    expect(auditTextureBudget([asset("sign", "hero", variant("sign.ktx2", "ktx2"))], "desktop").fits).toBe(false);
  });
});
