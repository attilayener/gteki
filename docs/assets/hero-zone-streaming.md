# Hero-zone streaming

Updated 2026-12-03 JST for #1825 (J2 and J12).

- Put the GLB and its UV1 sRGB lightmap under the station's `gteki/assets/hero-zones/<zone>/` and declare both in `gteki/station.json`. The explorer resolves these URLs on the first request in `?next=1`. They are outside the cold-open preload set.
- Use `streamHeroZones(ctx, scene, zones)` from `@gteki/scene-api/hero-zones`. Each `HeroZone` has a renderer-space approach box that excludes the cold-open pose and gives the assets time to arrive while walking. Its asynchronous `load()` can start `ctx.loadGlb()` and `ctx.loadTexture(jpeg, { flipY: false })` together. For a conventional lightmap, assign channel 1 and set it on the GLB's receiving materials.
- Keep the base scene playable during transfer and decode. `load()` returns a small synchronous `mount()` and a `dispose()` that releases its resources even if the scene closes before mounting. Use the station's existing navigation and collision. Each zone is requested once per scene. Keep presentation within the mobile texture and draw budgets.
- Journey evidence should record transfer size at the ready frame in default and next (J2 ≤ 6 MB), and observe long tasks while the zone arrives on the guided walk (none over 1 s). Check J12 on a GPU profile.

## Reproduce Shinjuku B1

From the repo root with workspace dependencies installed:

```sh
mkdir -p /private/tmp/gteki-1825
nice -n 15 pnpm exec tsx stations/shinjuku/tools/export-b1-bake.ts /private/tmp/gteki-1825/b1-input.json
tachi-run --heavy --host --cpu --est 5m -- blender -b --factory-startup --python-exit-code 1 -P tools/blender/build_shinjuku_b1_look.py -- /private/tmp/gteki-1825/b1-input.json /private/tmp/gteki-1825/b1
python3 -I tools/blender/validate_glb.py /private/tmp/gteki-1825/b1/gteki_shinjuku_b1.glb
```

The bake uses the existing B1 floor, walls, roof and troffer locations. Cycles bakes direct and indirect diffuse light plus AO, then OIDN denoises the UV1 JPEG. The GLB carries the world-to-UV1 projection so the runtime uses it on the live floor and overhead ceiling, including its cut geometry. The bake checks a 1 MB combined transfer cap and a 6 MiB lightmap GPU cap.
