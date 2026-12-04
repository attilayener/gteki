import { parseStationFiles, type StationIdentity, type StationBundle, type ValidationIssue } from "@gteki/schema";
import type { StationLook, StationSceneModule } from "@gteki/scene-api";
import { stations as discovered, privateBuild } from "virtual:gteki-stations";
import { identityNamesOf } from "./ui/identityCard.ts";
import type { PolygonRegion } from "./explorer/privateLevels.ts";
import { createDemoFiles } from "./demo.ts";

export const PRIVATE_BUILD = privateBuild;

/** A station the explorer can open. Everything station-specific comes from its files. */
export interface StationEntry {
  key: string;
  label: string;
  synthetic: boolean;
  identity?: StationIdentity;
  load(previewNext?: boolean, look?: StationLook): Promise<LoadedStation>;
  loadDirectory(): Promise<StationBundle>;
}

export interface LoadedStation {
  key: string;
  bundle: StationBundle;
  baseBundle?: StationBundle;
  issues: ValidationIssue[];
  scene: StationSceneModule | null;
  /** Why the optional scene module could not be imported; routing data is still usable (L0 view). */
  sceneImportError: string | null;
  assetUrls: Map<string, string>;
  lazyAssetUrls?: Map<string, () => Promise<string>>;
  privateRegions?: PolygonRegion[];
}

export class StationLoadError extends Error {
  constructor(readonly key: string, readonly issues: ValidationIssue[]) {
    super(`Station ${key} failed validation (${issues.filter((i) => i.level === "error").length} errors)`);
  }
}

/** Label a manifest before it is validated: any shape is tolerated here, since parsing comes later. */
export function nameOf(manifest: unknown, fallback: string): { label: string; synthetic: boolean } {
  const station = (manifest as { station?: unknown } | null)?.station as { names?: unknown; synthetic?: unknown } | undefined;
  const names = Array.isArray(station?.names) ? (station.names as unknown[]) : [];
  const text = (lang: string) => {
    const hit = names.find((n): n is { lang: string; text: string } =>
      typeof n === "object" && n !== null && (n as { lang?: unknown }).lang === lang && typeof (n as { text?: unknown }).text === "string");
    return hit?.text;
  };
  const ja = text("ja");
  const en = text("en");
  return { label: ja && en ? `${ja} · ${en}` : ja ?? en ?? fallback, synthetic: station?.synthetic === true };
}

function isSceneModule(m: unknown): m is StationSceneModule {
  return typeof (m as { buildScene?: unknown })?.buildScene === "function";
}

export async function listStations(): Promise<StationEntry[]> {
  const entries: StationEntry[] = [];
  for (const s of discovered) {
    // One unreadable station is listed but refused on load; it never takes the explorer down.
    let manifest: unknown;
    try {
      manifest = await s.manifest();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      entries.push({ key: s.dir, label: `⚠ ${s.dir}`, synthetic: false, loadDirectory: () => Promise.reject(new Error(`station.json could not be read: ${message}`)), load: () => Promise.reject(new Error(`station.json could not be read: ${message}`)) });
      continue;
    }
    const { label, synthetic } = nameOf(manifest, s.dir);
    entries.push({
      key: s.dir,
      label,
      synthetic,
      identity: identityNamesOf(manifest),
      async loadDirectory() {
        const [graph, pois, tenants] = await Promise.all([
          s.graph(), s.pois(), s.tenants ? s.tenants() : Promise.resolve(undefined),
        ]);
        const parsed = parseStationFiles(manifest, graph, pois, tenants, { privateTier: privateBuild });
        if (!parsed.ok) throw new StationLoadError(s.dir, parsed.issues);
        return parsed.bundle;
      },
      async load(previewNext = false, look) {
        // The scene module is optional presentation: its failure must never block valid routing data.
        let sceneImportError: string | null = null;
        const scenePromise = s.scene
          ? s.scene().catch((err: unknown) => { sceneImportError = err instanceof Error ? err.message : String(err); return null; })
          : Promise.resolve(null);
        // `tenants` is optional (#419): undefined = the station ships no brand directory. A file whose content is
        // null or not an object is passed through and refused by `parseStationFiles`, never read as absent.
        const [graph, pois, tenants, sceneModule] = await Promise.all([
          s.graph(), s.pois(), s.tenants ? s.tenants() : Promise.resolve(undefined), scenePromise,
        ]);
        const parsed = parseStationFiles(manifest, graph, pois, tenants, { privateTier: privateBuild });
        if (!parsed.ok) throw new StationLoadError(s.dir, parsed.issues);
        if (sceneModule !== null && !isSceneModule(sceneModule)) sceneImportError = "scene module does not export buildScene(ctx)";
        const activeLook = s.dir === "shinjuku" && !previewNext ? look : undefined;
        const assetUrls = new Map<string, string>();
        const lazyAssetUrls = new Map<string, () => Promise<string>>();
        const exitBake = activeLook === "day" ? "assets/look/exit1-anime.webp" : "assets/look/exit1-dusk.webp";
        await Promise.all(Object.entries(s.assets).map(async ([uri, url]) => {
          if (uri.startsWith("assets/hero-zones/")) {
            if (previewNext) lazyAssetUrls.set(uri, url);
            return;
          }
          if (s.dir === "shinjuku" && uri.startsWith("assets/look/")) {
            if (previewNext && !/^assets\/look\/(?:gteki_shinjuku_(?:exit1_preview|platform|escalator)\.glb|exit1-(?:anime|dusk)\.webp|(?:platform|escalator)-dusk\.webp)$/.test(uri)) return;
            if (!previewNext && uri === "assets/look/gteki_shinjuku_exit1_preview.glb") return;
            if (!previewNext && !activeLook) return;
            if (!previewNext && uri.endsWith(".webp") && uri !== exitBake &&
                (uri.startsWith("assets/look/exit1-") || !uri.endsWith("-dusk.webp"))) return;
          }
          assetUrls.set(uri, await url());
        }));
        const privateRegions = privateBuild && s.privateRegions ? await s.privateRegions() : undefined;
        const preview = (sceneModule as (StationSceneModule & { previewBundle?: (bundle: StationBundle) => Promise<StationBundle> }) | null)?.previewBundle;
        const bundle = previewNext && preview ? await preview(parsed.bundle) : parsed.bundle;
        return { ...(privateRegions ? { privateRegions } : {}), key: s.dir, bundle, ...(bundle !== parsed.bundle ? { baseBundle: parsed.bundle } : {}), issues: parsed.issues, scene: isSceneModule(sceneModule) ? sceneModule : null, sceneImportError, assetUrls, ...(lazyAssetUrls.size ? { lazyAssetUrls } : {}) };
      },
    });
  }
  // The core's own synthetic demo — clearly labelled; never a real station.
  entries.push({
    key: "_synthetic-demo",
    label: "Synthetic demo (not a real station)",
    synthetic: true,
    async loadDirectory() {
      const parsed = parseStationFiles(...createDemoFiles());
      if (!parsed.ok) throw new StationLoadError("_synthetic-demo", parsed.issues);
      return parsed.bundle;
    },
    async load() {
      const [m, g, p] = createDemoFiles();
      const parsed = parseStationFiles(m, g, p);
      if (!parsed.ok) throw new StationLoadError("_synthetic-demo", parsed.issues);
      return { key: "_synthetic-demo", bundle: parsed.bundle, issues: parsed.issues, scene: null, sceneImportError: null, assetUrls: new Map() };
    },
  });
  return entries;
}
