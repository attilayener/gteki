---
area: contexts
owner: gteki-lead
updated: 2026-12-03 JST
---
# Bounded-context ownership

Send changes to a file through its owner. For a feature that crosses contexts, use the exports listed below and ask the file owner to make any integration edit. The hotspot table assigns one owner to each shared file. `gteki-visual` supplies art direction through `docs/visual/direction.md` and sends implementation requests to the code owner.

## Navigation/Schema

- Owner · `gteki-lead`.
- Files · `packages/navigation/**`, `packages/schema/**`, `packages/search/**`, `stations/*/gteki/graph.json`, `stations/*/gteki/pois.json`, `stations/*/scene/rail-registry.ts`, `stations/ikebukuro/scene/rail.ts`.
- Contract · `parseStationFiles` and `validateBundle` validate station data. Consumers use `StationBundle`, `Poi`, `Tenant`, `createRouter`, `Router`, `RouteResult`, and `createSearchIndex`. Station previews contribute graphs and POIs through their bundle adapters.
- **Edge** — a directed or bidirectional graph connection with traversal, evidence and access fields.
- **Connector** — a graph node through which a POI can become a routing destination.

## StationLookV2

- Owner · `gteki-ikebukuro` owns the shared V2 fields and Ikebukuro implementations. `gteki-lead` owns the Shinjuku adapters and explorer look selection.
- Files (`gteki-ikebukuro`) · `stations/shared/station-look-v2*.ts`, `stations/shared/package.json`, `stations/ikebukuro/scene/materials.ts`, `stations/ikebukuro/scene/kit*.ts`, `stations/ikebukuro/scene/kit*.json`, `stations/ikebukuro/scene/kit/**`, `apps/web/kit-sheet.html`, `apps/web/src/kit-sheet/**`, `tools/blender/build_central_kit.py`.
- Files (`gteki-lead`) · `stations/shinjuku/scene/exit-look.ts`, `stations/shinjuku/scene/underground-look.ts`, `stations/shinjuku/scene/textures.ts`, `tools/blender/build_exit1_look.py`, `tools/blender/build_shinjuku_interior.py`, `apps/web/src/explorer/station-look*.ts`.
- Contract · Station adapters supply `StationLookEmitter` and `StationLookSegment` inputs to `buildStationLookFields` and reuse `floorGlossGLSL`, `wallCreaseGLSL`, and `satinSheenGLSL`. Assembly uses `loadExitLook`, `undergroundLook`, and `loadKitCatalog`. The explorer uses `resolveStationLook`.
- **Look** — a station's selected presentation, including its lighting and materials.
- **Bake** — generated geometry or lighting prepared ahead of runtime from authored inputs.

## Depato

- Owner · `gteki-depato`.
- Files · `stations/ikebukuro/scene/depato/**`, `stations/shinjuku/scene/depato.ts`, `stations/shinjuku/scene/department-stores.ts`, `stations/*/data/depato-*.json`, `stations/*/data/depato-tenants/**`, `stations/*/gteki/tenants.json`, `stations/ikebukuro/pipeline/import_tenants.py`, `stations/shinjuku/tools/import-tenants.ts`, `docs/map/depato-interior.md`.
- Contract · `DepatoInput` produces a `DepatoLayout` via `depatoLayout`; `depatoBundle` adds its preview routing data and `buildDepatoInterior` builds its scene. Use `previewBundle` and `buildPilotScene` for the Ikebukuro integration and `buildDepartmentStores` for Shinjuku exteriors.
- **Frontage** — the storefront face presented to a street or aisle.
- **Listing** — a tenant directory record used for search and signs.

## Crowd

- Owner · `gteki-ikebukuro` owns the shared builder under #1826 and its station adapters. `gteki-lead` integrates Shinjuku and explorer attachment points.
- Files · `stations/ikebukuro/scene/crowd*`, `stations/shinjuku/gteki/explorer-crowd*.ts`, `apps/web/commuter-sheet.html`, `apps/web/src/commuter-sheet.ts`, `apps/web/public/commuter-variants/**`, `tools/blender/character/*commuter*`.
- Contract · Station adapters supply `Lane` inputs to `buildCrowd`. `crowdEdges` selects the Shinjuku graph inputs and `buildTripTable` produces the `TripTable` used for destinations.
- **Lane** — a path along which simulated commuters move.
- **Trip** — a simulated commuter's travel from a starting point to a destination.

## Stray/Episode

- Owner · `gteki-lead`.
- Files · `stations/shinjuku/gteki/shinjuku-episode.ts`, `apps/web/src/explorer/cat*.ts`, `apps/web/src/explorer/avatarSelection*.ts`, `apps/web/src/explorer/interaction.ts`.
- Contract · `buildEpisode` attaches the scenario to Shinjuku. Episodes expose `InteractableSpec` entries to `InteractionController`; the host reads `InteractionState` and uses `createAvatarRig` and `catGait` for the player avatar.
- **Verb** — a player action such as a meow or a swat, offered by the interaction controller.
- **Cue** — an authored trigger for an episode beat or reaction.

## Sunshine landmarks

- Owner · `gteki-ikebukuro` owns the Sunshine scene and its approach. `gteki-depato` owns tenant listings and the reusable interior kit.
- Files · `stations/ikebukuro/scene/sunshine*.ts`.
- Contract · `sunshineBundle` contributes preview routes and POIs; `buildSunshineScene` attaches the geometry using `buildFountainPlaza`. Depato uses `sunshineLayouts` where it selects an active store.
- **Approach** — the modeled walk from a station exit to a landmark entrance.
- **Shell** — the scene geometry enclosing the landmark and its circulation.

## Post-FX

- Owner · `gteki-lead` owns the effect mechanism (#1823). Station leads supply emitter materials and request station-specific tuning through that owner.
- Files · `apps/web/src/explorer/postfx*.ts`, `apps/web/src/explorer/floorReflectionPass.ts`.
- Contract · The host uses `PostFx`, `PostFxSettings`, and `FloorReflectionPass`. Station materials opt into selective bloom through `markPostFxEmitter` from scene-api.
- **Emitter** — a material whose coverage contributes to selective bloom.
- **Preset** — a named group of effect settings selected by the host for a scene or quality tier.

## Explorer and station assembly

- Owner · `gteki-lead` integrates the web host, the scene API, and Shinjuku. `gteki-ikebukuro` integrates Ikebukuro's station entry, scene and street context.
- Files (`gteki-lead`) · `apps/web/src/explorer/explorer.ts`, `apps/web/src/explorer/followCamera*.ts`, `apps/web/src/explorer/portalCut*.ts`, `apps/web/src/explorer/stairwellCut*.ts`, `apps/web/src/explorer/liveScene.ts`, `apps/web/src/explorer/walkableModel.ts`, `apps/web/src/ui/app.ts`, `apps/web/src/styles.css`, `apps/web/src/i18n.ts`, `apps/web/src/registry.ts`, `apps/web/stations-plugin.ts`, `apps/web/vite.config.ts`, `packages/scene-api/src/index.ts`, `stations/shinjuku/gteki/scene.ts`, `stations/shinjuku/scene/build.ts`, `stations/shinjuku/scene/layout-bake.ts`, `stations/shinjuku/data/layout-bake*`, `stations/shinjuku/data/surface-baked.json`.
- Files (`gteki-ikebukuro`) · `stations/ikebukuro/gteki/scene.ts`, `stations/ikebukuro/scene/scene.ts`, `stations/ikebukuro/scene/context.ts`.
- Contract · Station entries implement `BuildScene` over `SceneContext` and return `StationScene`; optional preview data is declared through `StationSceneModule` and consumed via `StationEntry`. The host exposes `Explorer` and `ExplorerEvents`; `buildWalkableModel` and `buildLiveScene` assemble walk surfaces at load time.
- **Assembly** — the station entry's composition of feature builders into one scene.
- **Walk surface** — scene geometry used to place and move the player on a floor or connector.

## Shared hotspots

Evidence covers 2026-11-19 JST through origin/main at `c5182e413` on 2026-12-03 JST. Each row cites separate PR diffs on main and names the contexts that touched the file. Context labels describe the work in those PRs. To reproduce, use `git log --since=2026-11-19 --name-only origin/main` and match each PR's squash subject to its changed paths. The table focuses on files where keeping one writer affects integration.

| File | PRs from different contexts | Single owner | Integration rule |
| --- | --- | --- | --- |
| `apps/web/src/explorer/explorer.ts` | #1789 Stray/Episode, #1822 Sunshine, #1827 Post-FX | `gteki-lead` | Send host wiring through the owner; use `StationScene` for station contributions. |
| `apps/web/src/ui/app.ts` | #1814 Ikebukuro exit search, #1782 Stray/Episode | `gteki-lead` | Send screen state and event wiring through the owner. |
| `apps/web/src/styles.css` | #1814 Ikebukuro phone search, #1789 Stray/Episode | `gteki-lead` | Send shared shell styling through the owner. |
| `apps/web/src/i18n.ts` | #1623 Depato, #1794 Explorer | `gteki-lead` | Send shared strings through the owner. |
| `apps/web/src/explorer/followCamera.ts` | #1727 Stray, #1783 StationLookV2 | `gteki-lead` | Send camera changes through the owner using the `FollowPose` contract. |
| `apps/web/src/explorer/stairwellCut.ts` | #1621 Depato, #1580 Ikebukuro assembly | `gteki-lead` | Use `StairwellOptions`; send changes to the cutter through the owner. |
| `apps/web/src/explorer/catSound.ts` | #1723 Stray, #1500 Explorer audio | `gteki-lead` | Send cat sound wiring through the owner; reuse `playCatMeow` and `playPawStep`. |
| `apps/web/src/registry.ts` | #1510 Depato, #1759 StationLookV2 | `gteki-lead` | Use the station module's `previewBundle` hook. The owner makes loader changes. |
| `apps/web/stations-plugin.ts` | #1649 Depato tenants, #1602 Navigation | `gteki-lead` | Send build-time bundle wiring through the owner. |
| `apps/web/vite.config.ts` | #1828 Crowd, #1829 StationLookV2 kit | `gteki-lead` | Feature leads keep sheet code in their modules and send entry registration through the owner. |
| `apps/web/src/explorer/postfx.ts` | #1822 Sunshine, #1827 Post-FX | `gteki-lead` | Use `markPostFxEmitter` in station materials; ask the owner to adjust presets or pass logic. |
| `apps/web/src/explorer/floorReflectionPass.ts` | #1539 Depato, #1827 Post-FX | `gteki-lead` | Send changes to the shared reflection pass through the owner. |
| `packages/scene-api/src/index.ts` | #1623 Depato, #1782 Stray/Episode, #1827 Post-FX | `gteki-lead` | Use existing scene exports; send contract changes through the owner. |
| `stations/shinjuku/gteki/scene.ts` | #1795 Crowd, #1789 Stray/Episode, #1759 StationLookV2 | `gteki-lead` | Send attachments through the owner using `buildCrowd`, `buildEpisode`, or the look adapters. |
| `stations/shinjuku/scene/build.ts` | #1802 Explorer startup, #1783 StationLookV2, #1540 Depato | `gteki-lead` | Send composition and ordering changes through the owner. |
| `stations/shinjuku/scene/exit-look.ts` | #1727 Stray, #1783 StationLookV2, #1827 Post-FX | `gteki-lead` | Send changes to the Shinjuku adapter through the owner. |
| `stations/shinjuku/scene/underground-look.ts` | #1801 shared StationLookV2, #1827 Post-FX | `gteki-lead` | Use `buildStationLookFields` for shared fields and `markPostFxEmitter` for bloom. The owner connects them. |
| `stations/shinjuku/data/layout-baked.bin` | #1623 Depato, #1802 Explorer startup, #1827 Post-FX | `gteki-lead` | Send authored inputs through their owners; the assembly owner regenerates the bake and key together. |
| `stations/shinjuku/data/layout-bake-key.json` | #1623 Depato, #1802 Explorer startup, #1827 Post-FX | `gteki-lead` | Regenerate with the layout bake through the same owner. |
| `stations/shinjuku/data/surface-baked.json` | #1606 Navigation, #1727 Stray, #1712 StationLookV2 | `gteki-lead` | Send source changes through the corresponding owner; assembly regenerates the surface. |
| `stations/shinjuku/gteki/station.json` | #1606 Navigation, #1540 Depato, #1697 StationLookV2 | `gteki-lead` | Send manifest updates through the owner with the changed bundle or asset references. |
| `stations/ikebukuro/gteki/station.json` | #1541 Depato, #1512 Sunshine skyline | `gteki-ikebukuro` | Send manifest updates through Ikebukuro assembly. |
| `stations/ikebukuro/gteki/scene.ts` | #1510 Depato, #1597 Sunshine, #1602 Navigation | `gteki-ikebukuro` | Supply scene and preview bundle exports; the owner wires them into the entry. |
| `stations/ikebukuro/scene/scene.ts` | #1767 Ikebukuro assembly, #1588 Depato, #1827 Post-FX | `gteki-ikebukuro` | Use feature builders and emitter opt-in; send composition changes through the owner. |
| `stations/ikebukuro/scene/crowd.ts` | #1795 Crowd, #1757 Stray | `gteki-ikebukuro` | Call `buildCrowd`; send shared simulation or renderer changes through the Crowd owner. |
| `stations/ikebukuro/scene/depato/interior.ts` | #1621 Depato, #1797 Sunshine | `gteki-depato` | Reuse `buildDepatoInterior`; send shared kit changes through the Depato owner. |
| `stations/ikebukuro/scene/sunshine.ts` | #1623 Depato, #1797 Sunshine | `gteki-ikebukuro` | Use `sunshineLayouts` for store selection; send Sunshine scene changes through the landmark owner. |
| `docs/map/depato-interior.md` | #1588 Depato, #1797 Sunshine | `gteki-depato` | Send updates affecting the shared interior contract through the owner. |
| `docs/map/INDEX.md` | #1801 StationLookV2, #1500 Explorer audio | `gteki-lead` | Area owners update their notes and send index edits through the map owner. |
| `docs/map/symbols.tsv` | #1801 StationLookV2, #1782 Stray/Episode, #1797 Sunshine | `gteki-lead` | Regenerate from the merged exports with `pnpm map:gen` through the map owner. |
| `REUSE.toml` | #1828 Crowd, #1829 StationLookV2 kit, #1500 Explorer audio | `gteki-lead` | Asset owners supply provenance and license entries for the merge lane to integrate. |
| `tests/e2e/specs/30-journey.spec.ts` | #1727 Stray, #1783 StationLookV2, #1658 Explorer diagnostics | `gteki-lead` | Send journey coverage needs to the journey owner. |

Combined diffs of recent merges from main show paths changed relative to both parents. Examples include explorer in `ccb586becc` (episode) and `fff2c8b537` (post-FX), app UI in `72c9ce5534` (Ikebukuro search) and `1c1c706fe6` (guide speed), Ikebukuro scene assembly in `7b08de4b40` (rail) and `50094df692` (Lumine), and the generated symbol index in `d85fae6916` (StationLookV2) and `fff2c8b537` (post-FX). The reported `mainfix-*` routing case #1806 also touched the explorer, app UI, styles and generated Shinjuku bakes. The table counts merged PRs only.
