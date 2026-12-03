import type { Box3 } from "three";
import type { SceneContext, StationScene } from "./index.ts";

export interface HeroZone {
  /** Renderer-space approach volume. Keep the cold-open pose outside it. */
  approachBounds: Box3;
  /** Start the transfers here. Keep the station playable until mount(). */
  load(): Promise<{ mount(): void; dispose(): void }>;
}

/** Preview presentation streamed by the host's existing walker approach hook. */
export function streamHeroZones(ctx: Pick<SceneContext, "previewNext">, scene: StationScene, zones: readonly HeroZone[]): StationScene {
  if (!ctx.previewNext) return scene;
  const pending = new Set(zones);
  const loaded: { dispose(): void }[] = [];
  let disposed = false;
  return {
    ...scene,
    approach(position) {
      scene.approach?.(position);
      for (const zone of pending) {
        if (!zone.approachBounds.containsPoint(position)) continue;
        pending.delete(zone);
        void zone.load().then(presentation => {
          if (disposed) { presentation.dispose(); return; }
          loaded.push(presentation);
          presentation.mount();
        }).catch(error => console.error("[gteki] hero zone failed", error));
      }
    },
    dispose() {
      disposed = true;
      for (const presentation of loaded) presentation.dispose();
      scene.dispose();
    },
  };
}
