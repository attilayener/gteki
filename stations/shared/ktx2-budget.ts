type TextureFormat = "ktx2" | "webp" | "png";
type TextureTier = "desktop" | "phone";
type TexturePriority = "hero" | "near" | "distant";

interface TextureVariant {
  url: string;
  format: TextureFormat;
  width: number;
  height: number;
}

export interface Ktx2AssetEntry {
  id: string;
  priority: TexturePriority;
  variants: readonly TextureVariant[];
}

export interface VramTierBudget {
  readonly maxGpuTextureBytes: number;
  readonly maxDimension: number;
}

export type TextureFallbackPolicy = readonly TextureFormat[];

type TextureBudgetWarning =
  | { kind: "no-compatible-variant"; id: string }
  | { kind: "budget-overflow"; id: string; gpuTextureBytes: number; remainingGpuTextureBytes: number };

export interface StreamingPlan {
  queue: { id: string; variant: TextureVariant; gpuTextureBytes: number }[];
  gpuTextureBytes: number;
  requestedGpuTextureBytes: number;
  warnings: TextureBudgetWarning[];
}

const MIB = 1024 ** 2;

export const VRAM_TIER_BUDGETS: Readonly<Record<TextureTier, VramTierBudget>> = {
  desktop: { maxGpuTextureBytes: 96 * MIB, maxDimension: 2048 },
  phone: { maxGpuTextureBytes: 36 * MIB, maxDimension: 1024 },
};

const PRIORITY: Record<TexturePriority, number> = { hero: 0, near: 1, distant: 2 };

/** Estimate a full mip chain for a 2D texture using a 16-byte GPU block for KTX2 transcodes. */
export function estimateGpuTextureBytes(width: number, height: number, format: "ktx2" | "rgba"): number {
  let bytes = 0;
  while (true) {
    bytes += format === "ktx2"
      ? Math.ceil(width / 4) * Math.ceil(height / 4) * 16
      : width * height * 4;
    if (width === 1 && height === 1) return bytes;
    width = Math.max(1, Math.floor(width / 2));
    height = Math.max(1, Math.floor(height / 2));
  }
}

/** Plan residency for the supplied zone manifest, with one entry per logical texture. */
export function planZoneTextureStreaming(
  entries: readonly Ktx2AssetEntry[],
  tier: TextureTier,
  caps: { ktx2: boolean },
): StreamingPlan {
  const { maxGpuTextureBytes, maxDimension } = VRAM_TIER_BUDGETS[tier];
  const formats: TextureFallbackPolicy = caps.ktx2 ? ["ktx2", "webp", "png"] : ["webp", "png"];
  const ordered = [...entries].sort((a, b) =>
    PRIORITY[a.priority] - PRIORITY[b.priority] || (a.id < b.id ? -1 : Number(a.id > b.id)),
  );
  const plan: StreamingPlan = { queue: [], gpuTextureBytes: 0, requestedGpuTextureBytes: 0, warnings: [] };

  for (const { id, variants } of ordered) {
    const [variant] = variants
      .filter(({ format, width, height }) => formats.includes(format) && Math.max(width, height) <= maxDimension)
      .sort((a, b) => formats.indexOf(a.format) - formats.indexOf(b.format) || b.width * b.height - a.width * a.height);
    if (!variant) {
      plan.warnings.push({ kind: "no-compatible-variant", id });
      continue;
    }

    const gpuTextureBytes = estimateGpuTextureBytes(variant.width, variant.height, variant.format === "ktx2" ? "ktx2" : "rgba");
    plan.requestedGpuTextureBytes += gpuTextureBytes;
    const remainingGpuTextureBytes = maxGpuTextureBytes - plan.gpuTextureBytes;
    if (gpuTextureBytes > remainingGpuTextureBytes) {
      plan.warnings.push({ kind: "budget-overflow", id, gpuTextureBytes, remainingGpuTextureBytes });
      continue;
    }
    plan.queue.push({ id, variant, gpuTextureBytes });
    plan.gpuTextureBytes += gpuTextureBytes;
  }

  return plan;
}

/** A tier passes when all requested assets can load with or without KTX2 support. */
export function auditTextureBudget(entries: readonly Ktx2AssetEntry[], tier: TextureTier) {
  const ktx2 = planZoneTextureStreaming(entries, tier, { ktx2: true });
  const fallback = planZoneTextureStreaming(entries, tier, { ktx2: false });
  return { fits: ktx2.warnings.length === 0 && fallback.warnings.length === 0, ktx2, fallback };
}
