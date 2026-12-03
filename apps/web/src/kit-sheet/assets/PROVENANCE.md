# Central B1 architectural kit

GTEki contributors authored the ten GLBs in Blender 5.2.2. Each embeds `gteki-asset/0.1` metadata, its recipe and the CC BY 4.0 attribution. Geometry, material swatches and AO are procedural. The sign copy and fictional AURA wordmark are letter meshes made with Blender's bundled Bfont. D17 is the art direction reference.

| Asset | Dimension basis |
| --- | --- |
| Column | Ikebukuro PLATEAU `col_035` in `stations/ikebukuro/scene/columns.json` (0.913 × 0.866 × 2.827 m). The existing column kit adds 20 mm of cladding clearance per face. The panel envelope is 0.953 × 0.906 m and the collar overhangs by another 16 mm per face. |
| Cove | The library linear luminaire is 1,200 × 130 mm. The showcase baffle is 1,500 × 500 × 172 mm and meets the 2.827 m ceiling plane. |
| Lightbox | The library nine-slice frame supplies the 480 mm height and 80 mm housing depth. The sample is 1.92 m wide with its top at 2.45 m and its rod mounts at 2.827 m. Phone rods use six sides. |
| Shopfront | The library shopfront supplies the 2.4 × 2.8 m bay. The 220 mm glass setback and 550 mm surround depth are showcase dimensions. |
| Tactile strip | The library tactile bars use a 300 mm pitch. The sample spans four tiles, 1.2 × 0.3 m, with an 18 mm overall profile. |

Run from the repository root with Blender 5.2.2.

```sh
nice -n 15 blender -b --factory-startup -t 1 --python-exit-code 1 -P tools/blender/build_central_kit.py
tachi-run -- python3 -I tools/blender/validate_glb.py apps/web/src/kit-sheet/assets/{high,low}/*.glb
```

Open `/kit-sheet.html` with `?tier=high` or `?tier=low` to select the GLBs. Both bays use the same metre scale and camera. The tabby reuses the shipped Fripouille model and its 0.345 m station height. Its attribution is in `NOTICE` under Cat protagonist base mesh.
