---
area: web-explorer
owner: gteki-fa
updated: 2026-11-08 JST
---
# Web explorer (3D station view)

## What it does
The 3D station explorer in the web app. One `Explorer` class (a single file, `apps/web/src/explorer/explorer.ts`, about 2300 lines) owns a three.js renderer, a CSS2D label layer, and three camera modes: overview (orbit), walk (follow camera on the avatar), and guide (paced walk along a route). It loads one station at a time: the station's scene module if it has one, otherwise the L0 graph view built from the routing data. Route ribbons, POI chips, identity boards and the minimap all hang off this one object.
Most helpers in the folder are small pure modules with their own tests (camera math, label declutter, occlusion, guide pacing), so the class mostly wires them together.

## Scene query for Playwright (2026-11-28 JST)

Add `qaSceneQuery=1` to the explorer URL to expose `window.__gteki.sceneQuery` on a dev server or a built QA preview. Wait for station readiness before querying.

```ts
await page.goto("/?qaSceneQuery=1");
await page.waitForFunction(() => (window as any).__gteki?.phase() === "ready");
const hit = await page.evaluate(() => {
  const { left, top, width, height } = document.querySelector("canvas")!.getBoundingClientRect();
  return (window as any).__gteki.sceneQuery.pick({ x: left + width / 2, y: top + height / 2 });
});
```

- `player()` reports the station, current zone, nearest walk node and floor (nearest leg endpoint during a guide), guide leg, camera pose, and the journey's near-clip, void and near-black values.
- `pick({ x, y })` takes viewport CSS pixels. `pick({ origin, direction })` takes a world ray. Both return the first mesh hit or `null`. `near(radiusM)` lists meshes or instances whose CPU geometry intersects the camera sphere.
- Positions and bounds use Three.js world metres. Mesh records include the name, ancestor path, source data ID and known zone, building and floor IDs. The Shinjuku tactile batch reports the source link and its floor at the contact point, or the source floor for platform trim. Missing metadata is `null`.
- The journey records `sceneQuery` at J5/J6 failures, including intermediate J5 samples. `nearClipHits` and `catHits` are actual sampler hits. `centerHit` and `groundHit` show nearby geometry for cases such as voids or an offscreen cat.

## Main files and functions
- `apps/web/src/explorer/station-look.ts` selects the default Shinjuku V2 exterior when the page opens. Auto selects day from 06:00 through 17:59 JST and night otherwise. `qaTimeBand` pins the exterior for QA, `?look=day` and `?look=night` force it (`anime` and `dusk` are aliases), and `?look=legacy` opts out. Both exteriors share the same underground finish. The `?next=1` rail preview uses the earlier scenery with the V2 exit canopy and platform-door finishes. Updated 2026-12-01 JST.
- `apps/web/src/explorer/postfx.ts` reads emitter coverage from the HDR scene alpha for selective bloom and floor sheen. Stations opt in their opaque emitter materials through `markPostFxEmitter` in `packages/scene-api/src/index.ts`. Shinjuku enables this preset on high tier with `?next=1`. Updated 2026-12-03 JST.
- `apps/web/src/explorer/sceneQuery.ts` — screen and world ray picks, camera-sphere queries and shared near-clip sampling.
- `stations/shinjuku/scene/department-stores.ts` (2026-11-22 JST): `buildDepartmentStores()` adds the eleven names on ten pinned PLATEAU LOD2 building parts only when `previewNext` is true. The original surface batches omit those parts only in that mode. Facade, shut street band and name atlas use three draws per building and reuse Ikebukuro's landmark constants. Existing store POIs have no entrance positions/connectors; this layer does not infer routing or door anchors. The importer reads the already pinned raw tiles and retains geometry only.
- `apps/web/src/explorer/fetchGlb.ts` — shared GLB loader: production `.glb.gz` assets are fetched through the loading manager, decompressed and parsed with the configured resource path; plain development URLs keep `loadAsync`. The station plugin writes deterministic gzip siblings beside all built GLBs, and station/public avatar build URLs select them (#1341).
- `apps/web/src/explorer/interaction.ts` — session-only generic interaction state machine, fed by fictional station interactables and exposed to the HUD. Its state carries `nearKind`, and the explorer keeps each reaction object in a map by interactable id (`interactableInfo().visuals`, plus the station's decorative `gtekiWallProps` mesh as `props`); `packages/scene-api/src/wallProps.ts` builds those neutral vending machines and kiosks as one merged mesh whose appended reaction boxes share its draw (#858 item 12).
- `apps/web/src/explorer/greybox.ts` — detects unmodelled edge runs, builds merged runtime passage meshes and portal openings, and splits walls at openings.
- `apps/web/src/explorer/walkableModel.ts` — `buildWalkableModel()`: the pure per-level walkable union of strip, disc, rect, connector and polygon regions (including holes), and the boundary walls it leaves once connector footprints and caller-accepted attachments are excluded (#645 step 1a). Height-aware flight connector regions open corridor boundaries only within a step; incompatible heights retain guards whose spans clear the flight walker (#694). Flat connector footprints still join connector landings and flights.
- `apps/web/src/explorer/privateLevels.ts` — applies private-overlay selection and emits floor polygons plus explicit exclusion masks independently of the selected footprint; class names stay in private configuration. Only explicit masks cut procedural surfaces/ribbons and close routing (`privateFloorBlockedReason`). The shared `floorExclusionCuts()` applies masks only to same-floor edges: different endpoint levels or a height difference over 0.3 m preserve cross-level passages through openings. Missing membership requires both endpoint heights within 0.3 m of the floor; unselected space and intrinsic gaps do not imply a routing exclusion. Explorer's graph-only path and headless greybox both consume this geometry. Bake/audit provenance hashes the full geometry including masks, rejecting stale bakes. `walkableModel.ts` accepts optional level/elevation exclusion triangles; default unions, height clustering and cut semantics are unchanged.
- `apps/web/src/explorer/greyboxConnectors.ts` — builds runtime vertical connectors, batches their geometry and checks the shared triangle budget.
- `apps/web/src/explorer/portalCut.ts` — `cutRegions()` (the generic CPU triangle cut with a clipping-plane fallback) plus `cutPortals()` for greybox openings.
- `apps/web/src/explorer/stairwellCut.ts` — `stairwellWells()` builds a plan rectangle per straight piece of a traversable stairs/escalator edge (including intermediate landings), `stairwellRegions()` turns them into walking-surface-relative cut regions, `cutStairwells()` runs the CPU cut, adds the 0.30 m edge band into the greybox shell and builds the upper-floor guard rail (mesh + wall segments + colliders). Elevators are not handled yet.
- `apps/web/src/explorer/liveScene.ts` — `buildLiveScene()`: the stairwell cut, the instanced-mesh retarget, the runtime greybox and connector geometry, and the final wall split, in the order `Explorer.loadStation()` applies them (#676). The navmesh bake and audit (`packages/godot/src/navmesh-greybox.ts`) call the same function, so they see the walker's scene; explorer-only side effects (renderer, world, timing, stats) stay in the explorer.
- `apps/web/src/explorer/greyboxScene.ts` — station-only collision probes and runtime greybox legend proximity.
- `apps/web/src/explorer/routeGroundQa.ts` — route ground and vertical connector sampling for the QA hook.
- `apps/web/src/main.ts:1-8` — entry: imports the CSS and constructs `App` on the `#app` element, prints a load failure into the page.
- `apps/web/src/explorer/explorer.ts:50-54` — types ExplorerMode, ExplorerPose, ExplorerOptions.
- `apps/web/src/explorer/explorer.ts:183-2254` — class Explorer (the whole runtime).
- `apps/web/src/explorer/explorer.ts:372-405` — constructor: WebGLRenderer, quality tier from pointer and screen size, OrbitControls, Input, avatar, ResizeObserver, animation loop.
- `apps/web/src/explorer/explorer.ts:822-946` — loadStation(): builds the graph view, fenced LoadingManager for assets, SceneContext, calls buildStationScene, then wires walkable/colliders/camera blockers, sign cut, identity boards, shadows, baked AO, composer, frameAll.
- `apps/web/src/explorer/explorer.ts:948-956` — buildStationScene(): calls the station's buildScene, falls back to the graph view on failure.
- `apps/web/src/explorer/explorer.ts:958-1001` — clearStation(): tears down the previous station's scene.
- `apps/web/src/explorer/explorer.ts:1174-1193` — setMode(): overview / walk / guide switch.
- `apps/web/src/explorer/explorer.ts:1243-1264` — walkFrom(), walkFromNode(): spawn the avatar at a point or node.
- `apps/web/src/explorer/explorer.ts:1287-1313` — showRoute(): route ribbon, chevron texture, occluded line style.
- `apps/web/src/explorer/explorer.ts:1335-1346` — clearRoute().
- `apps/web/src/explorer/explorer.ts:1349-1375` — showPois(): POI chips; each POI is placed at its connector node or its displayPosition.
- `apps/web/src/explorer/explorer.ts:1089-1093` — setMinimap(): hands the minimap element in for overlay sizing.
- `apps/web/src/explorer/explorer.ts:1016-1024` — frameAll(); `1152-1172` fitOverview() keeps the overview in the free area left by the panel, credit line and phone sheet.
- `apps/web/src/explorer/explorer.ts:1703-1718` — startGuide(): begins the paced walk along a polyline with stop points.
- `apps/web/src/explorer/explorer.ts:1725-1737` — seekGuide(); `1749-1751` setGuideTier(); `1763-1767` stopGuide().
- `apps/web/src/explorer/explorer.ts:1770-1776` — focusPoints(): frames a polyline.
- `apps/web/src/explorer/explorer.ts:1463-1507` — updateLabels(): per-frame POI label state (shown, faded, hidden, occluded).
- `apps/web/src/explorer/explorer.ts:1510-1556` — updateIdentityLabels(): identity boards' name chips.
- `apps/web/src/explorer/explorer.ts:1564-1608` — updateDeclutter(); `1616-1694` labelOccluded().
- `apps/web/src/explorer/explorer.ts:485-520` — identity(): projects identity boards for the app's identity card.
- `apps/web/src/explorer/explorer.ts:588-592` — getPose(): the pose the minimap reads each frame.
- `apps/web/src/explorer/explorer.ts:1816-1875` — walkPath(): QA hook, drives the avatar through points.
- `apps/web/src/explorer/explorer.ts:1882-1895` — signClearance(): QA hook, nearest sign by box distance.
- `apps/web/src/explorer/explorer.ts:445-459` — sceneInfo(): QA read-out of counts, camera, lighting, shadows.
- `apps/web/src/explorer/explorer.ts:1929-1961` — step(): per-frame update (route pulse, scene update, mode step, camera, cuts, avatar, shadows).
- `apps/web/src/explorer/explorer.ts:1963-1991` — stepWalk(); `1993-2024` stepGuide().
- `apps/web/src/explorer/explorer.ts:2094-2171` — placeCamera(): follow camera placement, boom and slope.
- `apps/web/src/explorer/explorer.ts:2229-2254` — dispose().
- `apps/web/src/explorer/stationCaches.ts:17-41` — StationCaches: keeps a station's caches when the same station reopens, releases them when leaving.
- `apps/web/src/explorer/streetBackdrop.ts:173-310` — StreetBackdrop: outdoor street context for ground-floor stations.
- `apps/web/src/explorer/guideStops.ts:5-26` — guideStops() and advanceGuide(): stop and progress logic for the guide.
- `apps/web/src/explorer/followCamera.ts:163-171` — followPose(); the camera maths lives in this file.
- `apps/web/src/explorer/raycast.ts:60-69` — explorerTargets(): which meshes are ground, collider, sky, camera and blockers.
- `apps/web/src/explorer/raycast.ts:89-103` — castCamera(), the camera occlusion ray.
- `apps/web/src/explorer/labelDeclutter.ts:56-82` — declutter(): chip placement.
- `apps/web/src/explorer/identityBoards.ts:48-52` — collectIdentityBoards(): finds identity boards in a station scene.
- `apps/web/src/explorer/walker.ts:22-53` — resolveWalls(); `72-86` samplePolyline().
- `apps/web/src/explorer/zones.ts` — zone lighting (#861 slice A): `zoneAnchors()` turns platform and ticket-gate nodes into renderer-space anchors, `classifyZone()` returns outdoor / platform / concourse / passage, the explorer notifies station audio when the classification changes, and `ZONE_LOOK` holds the exposure, fog and hemisphere-tint multipliers the explorer eases to. Art direction, not measured (DR-LT-02).
- `tools/blender/character/build_cat_fripouille.py` — builds the shipped avatar `apps/web/public/avatars/cat.glb` from the checked-in Fripouille base mesh under `assets/library/source/cat-fripouille/` (CC BY 4.0). It repairs the source's centimetre-vs-metre units, axis/yaw, posed-skeleton mismatch and eye placement, keeps the 30-joint topology under the agreed names, and authors the clips and the `extras.gteki_cat.calib` walk/trot/run stride values on node `ARM_cat` (#854). `build_cat.py` stays only as shared helper code and for reference.
- `apps/web/src/explorer/catGlb.test.ts` — parses the shipped cat GLB's JSON chunk with `node:fs` (no Three) and holds its contract: one mesh and primitive, <= 5000 triangles, no images, <= 1.2 MB, the rig node names (`root`, `neck`, `head`, `ear_L`, `ear_R`, `tail_01`-`tail_04`), the locomotion clips and finite positive walk/trot/run calibration (#854).

Crowd sightlines (#1087): `Explorer.placeCamera()` sends the follow look target and, when within 12 m and in front of the camera, the upcoming generated route sign anchor through optional `StationScene.setCameraFocus()`. First person and overview clear it. Both station scenes forward the renderer-space point to `buildCrowd()`, which hides bodies on the rendered-camera-to-focus segment using its existing instance hide path.

Ikebukuro JR gates (#1378): `followCamera.ts:cameraGateConstraint()` uses camera-only scene metadata for cabinet/near-plane clearance. `solveRaisedBoom()` holds an overhead pose and permits up to +75 degrees locally until the nominal boom clears the cabinets; `placeCamera()` validates the smoothed endpoint against that envelope. Other camera paths retain the ordinary solver. CPU replay in `apps/web/src/explorer/test-fixtures/gateCameraReplay.ts` extracts the production walker/camera methods against committed station and gate GLBs.

## Data flow
- Runtime greybox: `Explorer.loadStation()` probes the original station ground and colliders, builds passages and piecewise stairs and escalators from traversable graph edges, then adds their ground and walls to walker and camera targets. Missing connector endpoint floors receive landing pads. Public navmesh guides, route ribbons and minimaps use baked snapped edge and junction paths; missing paths report a route failure. Explicit station-suspect paths retain flagged graph geometry under ruling C and are not a navmesh pass. Stations without baked navmesh data keep connector walk paths. Portal openings split scene wall segments and cut intersecting scene meshes before final ray trees are built; collider filtering is a fallback. `portalView()` samples the opening with an ID mask. Elevators are deferred to a follow-up PR.
- Live scene step: `buildLiveScene()` ([[pkg-godot]]'s navmesh bake and audit call it too) runs `cutStairwells`, retargets the instanced meshes a cut affected, appends greybox and stairwell colliders, builds the connectors and appends theirs, then splits all walls at the openings. `Explorer.loadStation()` wraps it with the renderer, world, timing and stats work.
- Runtime stairwell cut: right after `cutPortals`, `cutStairwells` cuts the horizontal faces over every traversable stairs/escalator footprint (more than 0.3 m above the local walking surface up to upper landing + 0.05 m). It never clips: shared PLATEAU meshes go through the same CPU split with `cutRegions`, and a mesh over `STAIRWELL_VERTEX_LIMIT` is reported in `skipped`. Its wall segments and colliders join `this.walls`/`this.colliders` before the ray trees; stats land in `sceneInfo().greybox.stairwells`.
- Station audio is constructed after the first gesture or route start. The explorer calls the scene's optional `startAudio` hook with its per-station bus; mute, zone updates and disposal keep the same ownership.
- Station data: `apps/web/src/registry.ts` `listStations()` (line 50) reads the Vite virtual module `virtual:gteki-stations` (built by `apps/web/stations-plugin.ts` from the `stations/` folders). `GTEKI_PRIVATE_OVERLAY` can replace contract JSON for matching public station names while scene code and assets stay public; the module exports `privateBuild`, surfaced by `PRIVATE_BUILD` and the UI badge. Each entry's `load()` returns a LoadedStation: the parsed bundle from the schema package, optional `scene` module, `sceneImportError`, and `assetUrls`. The synthetic demo entry is added at the end and has no scene.
- `apps/web/src/ui/app.ts` `openStation()` (283-353) creates the router (`createRouter`) and the search index, then calls `Explorer.loadStation`. The explorer never parses station files itself.
- Route: `app.ts` `computeRoute()` (775-801) calls `routeBetween`, then `Explorer.showRoute` and `minimap.setRoute`. In overview it also calls `focusPoints`.
- Guide: `app.ts` `startGuide()` calls `Explorer.startGuide`; progress and stops come back through the `ExplorerEvents` callbacks (`onMode`, `onGuideProgress`, `onGuideStop`, `onPoiClick`) wired in `app.ts` `start()` (131-161).
- Output to the page: label and identity state go to the DOM through CSS2DRenderer. The minimap reads `getPose()` each frame. QA tests read `window.__gteki` hooks set up by `app.ts` `exposeTestHooks()` (1439-1478), which call `walkFromNode`, `walkPath` and `signClearance`.

## Tests CI runs
- Root test job, from `.github/workflows/root-test.yml`: `pnpm install --frozen-lockfile`, then `pnpm typecheck` and `pnpm vitest run --maxWorkers=2`. Vitest picks up `apps/web/src` tests.
- Local, one area only: `pnpm vitest run apps/web/src/explorer`. Run the full CI command first.
- Locally, through the container: `tachi-run --heavy -- sh -c "pnpm typecheck && pnpm vitest run --maxWorkers=2"`.
- e2e-smoke (`.github/workflows/e2e-smoke.yml`, triggered on every pull request): `pnpm build`, then in `tests/e2e`: `pnpm exec playwright test specs/01-smoke.spec.ts specs/03-guided-walkthrough.spec.ts --project=desktop-chromium --trace=off`.
- QA hook tests: `apps/web/src/explorer/explorerQa.test.ts` covers the QA hooks; `apps/web/src/explorer/rayBvh.heavy.test.ts` is a heavy ray test, check whether the root vitest run includes it before relying on it.

## Pitfalls
- The greybox is built in `loadStation` from the loaded graph and scene, exists only at runtime, and must never be exported or stored as geometry.
- `explorer.ts` is one class. Change one method, not the file. Most of the 2300 lines are private state fields (lines 183-370) and never need to be read in full.
- The camera uses the previous frame's pose for scene `update` (see the comment in `step`). Do not move that call. Low tier prepares Shinjuku's shared escalator-step batch in the scene's render callback, before Three uploads its instance matrices; the mesh callback also sets the per-view draw count. Its callback is paused during station loading so connector coverage reads every run before render-only compaction begins.
- Station scene failure must never hide routing data: `buildStationScene` falls back to the graph view. Keep that when editing `loadStation`.
- Assets are fenced: every station request goes through `fencedUrlResolver` in `apps/web/src/explorer/assetFence.ts`. Do not add a plain URL load.
- A load can be superseded: `loadGeneration` and `cancelPendingLoad` drop a stale load. Check the generation after every await.
- Sign cut vs. collision: a mesh that is both a sign and a camera blocker stays solid (comment in `loadStation`). `cuttableSigns` enforces it.
- Overview framing is in the free area left by the panel and the phone sheet. Changing the panel changes the framing (`setPanel`, `setSheet`).
- Walk mode and guide mode use different camera code paths (`stepWalk` vs `stepGuide`). A fix in one often needs the other.
- QA hooks (`walkPath`, `signClearance`, `sceneInfo`) are read by tests. Keep their return shapes stable.
- Stairwell cuts must stay off the clipping-plane path: a clip volume on a shared slab would cut every clone of that mesh. `cutStairwells` passes `clip: false`; keep it, and remember `packages/godot/src/route-clip-audit.ts` (`cutSceneProbe`) still repeats the cut for its own probe, so a change to the well geometry or rail height changes both the live scene and that probe. The navmesh bake and audit no longer repeat it: they call `buildLiveScene()`.

## Related PRs and issues
- #109 — overview framing: phone overview half the viewport, skip street context; `f5da91f2`, `2bb25ef2`.
- #220 — circular minimap, player-up or north-up, current-floor walk graph (PR #422).
- #292 — follow camera after seeks, boom easing, never inside walls (PR #330).
- #307 — sun-shadow fit and caster mask hardening (PR #349).
- #94 — walker-following sun shadows (PR #119) and baked kit AO per quality tier (PR #134).
- #158 — hide POI labels occluded by signs or far away.
- #276 — load each manifest GLB once per station (PR #300); #278 release a station's caches on leave.
- #342 — identity occlusion checks only the name rect (PR #404); spawn headings.
- #352 — Ikebukuro scene update call kept in place, catalog refs cleared on dispose.
- #385 — phone route sheet sets the overview's free area (`c7c24e43`).
- #400 — POI chips kept off station-name boards and declutter where the identity nudge draws them (`e311178d`, `28537923`, PR #483).
- Guide identity held in view during the guide hold (`0f1f365a`; branch name points at #399).
- #137 — persistent data-credit line (PR #187).
- Stairwells — the slab cut through vertical connectors and the upper-floor guard rail (`stairwellCut.ts`), on top of the #633 `cutRegions` refactor of `portalCut.ts`.
- See also [[web-ui]] for the shell that drives this class, [[pkg-scene-api]] for the scene contract, [[pkg-navigation]] for routes, and [[INDEX]].

Shinjuku J2 prepared-layout bake (#1317): `stations/shinjuku/scene/layout-codec.ts` preserves snapshot identity, property order and special values; `stations/shinjuku/scene/layout-bake.ts` fetches the committed gzip `stations/shinjuku/data/layout-baked.bin` alongside kit loading. `stations/shinjuku/tools/bake-layout.ts` (`bake:layout`) fingerprints inputs and derivation sources. `build-cache.ts` consumes matching text on a reuse miss, adopts restricted access and keeps a pristine snapshot; every build receives its own copy. Releasing station caches drops the decoded snapshot.

Shinjuku rail preview (2026-11-26 JST): `stations/shinjuku/scene/rail-registry.ts` discovers lane JSON in `stations/shinjuku/data/rail/` and attaches public gates to the nearest public B1 walk node before search and routing. Public gate positions and platform entrance points (first centerline point) are station ENU. Connector IDs refer to gate or platform IDs in that file. A same-stem module in `stations/shinjuku/scene/rail/` exports a default scene builder receiving the context and lane data. Its physical meshes load within 24 m of a gate. Lane openings use horizontal unit vectors in ENU and join the preview extension to the existing station shell outside the E27 bake.

Shinjuku episode preview (2026-12-01 JST): cold open starts the scene's optional playable presentation on the animation frame after the controls appear. Other entries start it after the explorer renders in a playable mode. Shinjuku imports `stations/shinjuku/gteki/shinjuku-episode.ts` there for `?next=1`. Its Exit 1 commuter shares crowd geometry and has independent joints and a hand-mounted mat. Ambient walkers use their existing bypass for the staged commuter, who has no ambient responder slot.

Shinjuku department-store preview (2026-11-28 JST): `stations/shinjuku/scene/depato.ts` attaches storefront openings and street walk supports with the base shell. Interior floors and connectors use their own modeled collision and mount within 32 m of the entrance.
