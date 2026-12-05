---
area: index
owner: gteki-fa
updated: 2026-11-03 JST
---
# GT-Eki project map

Read this first, then open the note for your area, then open exactly the files and line ranges it names. Don't scan the repo.

- Symbols: `docs/map/symbols.tsv` lists every exported function, class, type, interface, enum and const, plus every package.json script, as `symbol, kind, path`, with no line numbers, so moving code does not make it stale. Look a name up with grep, e.g. `grep -P '^createRouter\t' docs/map/symbols.tsv`. Regenerate it with `pnpm map:gen`. CI (root-test, `tools/map/map.test.ts`) fails when it's stale, and also when a backtick path or a double-bracket wikilink in `docs/map/` doesn't exist.
- Rule: a PR that moves files or changes the architecture updates the map in the same PR: the note, this index, and `pnpm map:gen`.
- Obsidian: open `docs/map/` as a vault. Its .obsidian folder is git-ignored.

## Areas

One line per area: what it owns · where it lives · its note. "no note yet" means the owning lead hasn't written one.

### Repo root
- Bounded contexts, contracts and shared file ownership · [ownership map](../architecture/bounded-contexts.md)
- Worker rules: what Codex and other workers read first (map first, brief scope, tachi-run, times with zone, no checkout in the shared clone, no big files) · `AGENTS.md` · no note (the file is the rules)
- Private preview deployment: local-only deployment of the private overlay to the Pages `private` branch · `scripts/deploy-private.sh`

### App (`apps/web`)
- Station audio: shared gate taps, chime and speech in `stations/ikebukuro/scene/station-sound.ts`; Shinjuku's train-cycle rumble and cues in `stations/shinjuku/gteki/train-sound.ts` and preview escalator motor/clatter in `stations/shinjuku/gteki/escalator-sound.ts`, routed through zone acoustics. Shinjuku `?next=1` uses the six picked recordings in `apps/web/src/audio/youtube-cc/`, with 250 ms loop crossfades and attribution in the existing credits dialog. Updated 2026-11-21 JST.
- Explorer: the 3D station view. Scene load (including precompressed GLBs), walk/camera, route rendering, POI labels, minimap hookup, model-derived connector guards · `apps/web/src/explorer/` · [[web-explorer]]
- UI shell: app frame, search combobox, minimap, identity/merchant cards, rail travel, live region · `apps/web/src/ui/` · [[web-ui]]
- Field recorder: phone walk, offline notes, public/private receipt JSON and optional private-stop overlay · `apps/web/src/field/` · [[web-field]]
- Merchant form: the merchant submission form and payload · `apps/web/src/merchant/` · [[web-merchant]]
- App root: entry `apps/web/src/main.ts`, station registry `apps/web/src/registry.ts`, hours/credits/i18n/no-path helpers · `apps/web/src/` · covered in [[web-explorer]] and [[web-ui]]

### Packages (`packages/`)
- navigation: `createRouter` over a validated bundle (Dijkstra, or a time-dependent Pareto search when hours matter), polyline + ja/en instructions, no-path explanation, shared snap-only guide assembly. The Shinjuku and Ikebukuro routes run through it · `packages/navigation/` · [[pkg-navigation]]
- search: Japanese-aware name/alias search over one station's POIs and tenant brands; marks hits routable or search-only · `packages/search/` · [[pkg-search]]
- schema: the gteki.station/0.1 data contract. `parseStationFiles` composes station/graph/pois/tenants JSON into a `StationBundle` and fails closed · `packages/schema/` · [[pkg-schema]]
- scene-api: the contract between a station's `buildScene` and its hosts (explorer, walk/replay tools, Godot export): `StationScene`, `WALKER_BODY` · `packages/scene-api/` · [[pkg-scene-api]]
- geo: WGS84 ↔ station ENU ↔ renderer frame conversions · `packages/geo/` · [[pkg-geo]]
- cli: `route.ts` (one route as JSON, also called by Godot) and `export-fixture.ts` (synthetic demo station) · `packages/cli/` · [[pkg-cli]]
- godot: Godot HQ client fed by exported GLB + sidecar snapshots; routes/searches by calling the TS CLIs. `src/*.test.ts` runs in root vitest, the GDScript suites in `packages/godot/tests/` run in no CI · `packages/godot/` · [[pkg-godot]]

### Stations (`stations/`)
- Department-store interiors: reusable footprint/floor/entrance generator, near-store instanced kit and Ikebukuro B1/1F next preview · `stations/ikebukuro/scene/depato/` · [[depato-interior]] (2026-11-22 JST)
- Shinjuku: E27-derived station data (`stations/shinjuku/gteki/`), scene build (`stations/shinjuku/scene/`), importers (`stations/shinjuku/tools/`), fare/replay tests (`stations/shinjuku/test/`) · data generation and raw-data runs: [[data-stations]]; vertical kit and shared stair profile: [[shinjuku-kit]]; prepared-layout bake and explorer integration: [[web-explorer]]; other scene areas: no note yet (station lead)
- Shinjuku rail preview (`?next=1`, 2026-11-26 JST): graph registry and approach-loaded lane scene modules in `stations/shinjuku/scene/rail-registry.ts` · [[web-explorer]]
- Shinjuku episode preview (`?next=1`, 2026-12-01 JST): the Exit 1 commuter and mat in `stations/shinjuku/gteki/shinjuku-episode.ts` load after first control · [[web-explorer]]
- Hero-zone lightmaps (2026-12-03 JST): approach-loaded preview GLBs and UV1 lightmaps · [streaming contract](../assets/hero-zone-streaming.md) · [[pkg-scene-api]]
- Shinjuku V2 look (2026-11-29 JST): default presentation from Exit 1 to the Oedo platform in `stations/shinjuku/scene/exit-look.ts`, with `?look=legacy` as the opt-out · [[shinjuku-kit]]
- StationLookV2 (2026-12-03 JST): station-coordinate fixture fill and wall contact fields, crease sampling and satin sheen in `stations/shared/station-look-v2.ts` · [[shinjuku-kit]]. Ikebukuro Central B1 derives its preview fill and contact from the lit GLB, fitted signs and column footprints in `stations/ikebukuro/scene/central-look.ts`.
- Shared station wear kit (2026-12-05 JST) · PBR wall, column and steel wear with instanced conduits, vents, poster frames and stair nosings · `stations/shared/station-wear-kit.ts`.
- Shinjuku department-store exteriors (2026-11-22 JST): `stations/shinjuku/scene/department-stores.ts`, `stations/shinjuku/data/department-stores.json`, `stations/shinjuku/tools/import-department-stores.ts`; nearest-exit evidence in `tests/e2e/specs/31-shinjuku-department-stores.spec.ts` · [[web-explorer]]. Entrance mappings remain with the data lead.
- Ikebukuro: data (`stations/ikebukuro/gteki/`), scene (`stations/ikebukuro/scene/`), pipeline (`stations/ikebukuro/pipeline/`), lane docs (`stations/ikebukuro/docs/`), entry point `stations/ikebukuro/README.md` · data generation and receipts: [[data-stations]]; scene: no note yet (station lead)
- Ikebukuro rail preview (2026-11-26 JST): next-only rail data and approach-loaded scene lanes · `stations/ikebukuro/scene/rail.ts` · [[ikebukuro-rail]]
- Street ambience (#861): synthesized traffic bed and pedestrian-signal chirp, crossfaded by acoustic zone and wired into both explorer stations · `stations/ikebukuro/scene/street-ambience.ts` · no note yet (station lead)
- Shinjuku explorer crowd (#938): the graph's verified walk, stairs, ramp and gate edges adapted for Ikebukuro's `buildCrowd`, wired into the explorer scene as instanced commuters; no escalator or lift riders, no gate queues here · `stations/shinjuku/gteki/explorer-crowd.ts` · no note yet (station lead)

### Tools (`tools/`)
- Field-run ingest: recorder JSON validation, dry run and station importer dispatch · `tools/field-ingest/ingest.ts` · [[data-stations]]
- Store data age: public store/mall hours, tenant and verified entrance read dates, oldest first; Markdown or JSON (`pnpm data:age`) · `tools/data-age/report.ts` · this index
- Coverage matrix: hand-kept public row ownership, derived POI/tenant counts, router reachability and report-only Markdown drift (`pnpm coverage:matrix --check`) · `tools/coverage-matrix/rows.ts`, `tools/coverage-matrix/report.ts` · this index
- GIS: its own pnpm workspace. Source acquisition, CRS conversion, S03 nav graph, publish path into the stations · `tools/gis/` · [[gis]]
- Map generator: `tools/map/gen-symbols.mjs` and its test `tools/map/map.test.ts` · this index
- Private overlay builder: `tools/private-overlay/build-overlay.ts` · builds station contract overlays from private additions for local builds/dev only
- S03 private seam drape: `packages/godot/src/drape-edges.ts` · optional second generator stage snaps nodes and routes walk edges over the scene floor.
- Route clip audit: `packages/godot/src/route-clip-audit.ts` · headless check of a private build's added edges against the real station scene (floor within ±0.3 m, no wall crossing); `--route <from> <to>` audits one route
- Navmesh floor splits: `packages/godot/src/navmesh-floors.ts` partitions bundle and physical scene inputs for `navmesh-bake.ts` / `navmesh-audit.ts`; `--split-plan` prints floor groups without baking · [[pkg-godot]]
- Greybox stats: `packages/godot/src/greybox-stats.ts` · headless runtime passage statistics for public stations or local private overlays; JSON is printed to stdout.
- QA: L2 acceptance pack, avatar baseline, recognition and Shinjuku B checks · `tools/qa/` · no note yet (visual lead); the protocol is in `docs/qa/protocol.md`
- Blender: asset build, GLB validation, texture budget, Godot import · `tools/blender/` · no note yet (visual lead); start at `tools/blender/README.md`
- Fonts: the sign-font subset (`pnpm fonts:subset`) · `tools/fonts/` · no note yet
- Test box: `tools/test-box.mjs` (`pnpm test:heavy:box`) and `tools/box-idle.mjs` · no note yet

### Tests
- E2E: Playwright smoke and guided walkthrough, run against the built app · `tests/e2e/` · [[e2e]]
- Unit: co-located `*.test.ts`, collected by the root `vitest.config.ts`. `*.heavy.test.ts` runs only under `pnpm test:heavy`.

### Docs, CI, deploy
- Architecture and product: `docs/architecture.md`, `docs/product-vision.md`, `docs/acceptance.md`, `docs/ci-limits.md`
- Plan and acceptance: canonical `docs/release/plan.yaml`, generated journey and mobile /plan page · `tools/plan/build.mjs`, `tools/plan/page.html`; schema and editing: `docs/release/plan-schema.md`
- Release journey: the v1.0 acceptance table (rows J1–J14, in playhead order) and the working method; a PR names the row it moves · `docs/release/journey.md`
- Core contracts: `docs/core/contract.md`, `docs/core/merchant-submission-format.md`
- GIS records (acquisitions, decisions, rights, S03): `docs/gis/`; start at `docs/gis/README.md` · data-lane view: [[data-gis]]
- Research and source register: `docs/research/`; start at `docs/research/source-register.md` · lines, gap table, field run and receipts (#533): [[data-research-lines]]
- Data rights: OD-34 precedents and per-source rights classes · `docs/research/owner-decisions-pending.md` · [[data-rights]]
- Assets and visual: `docs/assets/`, `docs/visual/`, `assets/`
- CI: `.github/workflows/root-test.yml` (typecheck + root vitest, the merge gate together with `test`), `.github/workflows/gis-test.yml`, `.github/workflows/e2e-smoke.yml`, `.github/workflows/reuse.yml`, `.github/workflows/deploy-pages.yml`
- Deploy: `deploy/cloudflare-pages/`
- Player feedback (J14): menu form, automatic game snapshot, Pages Function/KV and local triage command · `apps/web/src/ui/feedback.ts`, `functions/api/feedback.ts`, `tools/feedback/list.mjs` · setup: `deploy/cloudflare-pages/feedback.md`
- Licensing: `REUSE.toml`, `LICENSES/`, `NOTICE`

## Common commands
- Full root CI locally: `tachi-run --heavy -- sh -c "pnpm typecheck && pnpm vitest run --maxWorkers=2"`
- GIS CI: in `tools/gis/`, `pnpm typecheck` and `pnpm test`
- Dev server: `pnpm dev`. Build: `pnpm build`
- Regenerate symbols: `pnpm map:gen`
