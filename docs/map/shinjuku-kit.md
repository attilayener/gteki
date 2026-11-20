---
area: shinjuku-kit
owner: vertical-kit
updated: 2026-11-03 JST
---
# Shinjuku vertical kit

- `tools/blender/build_exit1_look.py` builds the render-only Exit 1 canopy and stairs, long escalator bank finishes, and B7 platform doors and wall bases with UV1 Cycles lightmaps. `stations/shinjuku/scene/exit-look.ts` loads the selected exterior bake and uses neutralized shared escalator and platform bakes on both quality tiers. Updated 2026-11-29 JST.
- `stations/shinjuku/scene/underground-look.ts` passes Shinjuku's grid bounds, mounted troffers and signs, and ordered wall, corner and run segments to `stations/shared/station-look-v2.ts`. The shared module rasterizes fixture fill and pitched wall contacts and supplies the crease and satin sheen GLSL. Shinjuku applies them in its porcelain and tile shaders alongside its S2/S3 atlases. Updated 2026-12-02 JST.
- `tools/blender/build_shinjuku_interior.py` exports one render-only dressing mesh per level for B1 and B7. `stations/shinjuku/scene/exit-look.ts` supplies their shared graphic atlas, and `stations/shinjuku/gteki/scene.ts` attaches both meshes to their floor groups. Updated 2026-11-30 JST.
- `stations/shinjuku/scene/stairProfile.ts` shares visible tread dimensions and the nosing-line walk surface between the scene builder and stair proxies. Updated 2026-11-17 JST.
- `stations/shinjuku/scene/kit/swap.ts` collects anchors, plans resident placements, builds batches and atomically removes the replaced static finishes.
- `stations/shinjuku/scene/kit/place.ts` keeps the 3 MB geometry / 8 MB texture guards station-wide; vertical triangles and draws are admitted at runtime.
- `stations/shinjuku/scene/kit/lod.ts` groups vertical runs by 96 m horizontal spatial cell (a bounded 2×2 merge of 48 m cells). Kit meshes retain floor/material batches; fallback finishes share their original materials across floors. Within each cell, kit and procedural finish groups are complementary. Enter at 24 m from the three-dimensional run bounds, leave at 32 m; nearest cells spend the 60k triangle / 30 draw budget first.
- `stations/shinjuku/scene/kit/ledger.ts` copies exactly the tagged procedural triangles for each fallback before hiding them in the original shared meshes.
- `stations/shinjuku/scene/build.ts` forwards the existing ENU viewer position to LOD, keeps fallback finishes out of the static merge and hides animated steps only beneath the landing plates. The shared profile in `packages/scene-api/src/escalatorProfile.ts` gives treads, trusses, procedural rails/panels, fitted kit dressing and guide ride height the same 0.80 m flats and eased transitions. Collision and layout are unchanged.
- `stations/shinjuku/test/kit-lod.test.ts` covers clustering, paired visibility, hysteresis and budget admission; `stations/shinjuku/test/kit-bundle.test.ts` exercises the shipped GLB and physical-list parity.

Far runs retain procedural steps and balustrades. The default kit still dresses escalators only; opt-in stair nosings use the same mechanism. No Ikebukuro assets or scene code are changed. Fallback finishes use explicit complete index draw ranges: the existing static cutter excludes these, preserving the procedural geometry and preventing the alternate representation from generating extra slab bands or guard colliders. Near kit meshes keep their existing cut behavior. LOD finishes remain plain meshes, avoiding extracted one-instance copies. The existing viewer hook updates before animation so comb trimming follows the active representation.

The camera-only overhead query in `stations/shinjuku/gteki/scene.ts` supplements the existing attributed ceiling proxy through `apps/web/src/explorer/meshBvh.ts`. It reads actual roof faces only for queries steeper than 45 degrees upward. Physical buffers, blocker membership, native mesh raycasts, static proximity BVHs and default follow-boom queries remain unchanged; kit on/off keeps the same lists.

Pitched shaft ceilings are on by default; `pitchedCeilings: false` serves only the parity test. Qualifying escalator shafts have a separate render ceiling view in `stations/shinjuku/scene/layout.ts`; `stations/shinjuku/scene/build.ts` draws its pitched planes and mounts lights there. Original layout arrays preserve physics and camera-blocker inputs; camera-only overhead queries read the rendered roofs. The off build has no preview fields. `stations/shinjuku/test/pitched-shaft-ceiling.test.ts` checks full-width rays, mouths, clearance and physical parity. Updated 2026-11-13 JST.
