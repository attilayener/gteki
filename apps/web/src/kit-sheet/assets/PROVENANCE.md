# Central B1 architectural kit

GTEki contributors authored the GLBs in Blender 5.2.2. Each embeds `gteki-asset/0.1` metadata, its recipe and the CC BY 4.0 attribution. Geometry, material swatches and AO are procedural. The fictional AURA wordmark is a letter mesh made with Blender's bundled Bfont. The bilingual diffuser uses an original layout drawn in `../pieces.ts` with the shipped, OFL-licensed GTEki Sign JP font. The same source draws the procedural light wash. D17 is the art direction reference.

| Asset | Dimension basis |
| --- | --- |
| Column | Ikebukuro PLATEAU `col_035` in `stations/ikebukuro/scene/columns.json` (0.913 × 0.866 × 2.827 m). The panel envelope is 0.953 × 0.906 m and the slim collar overhangs by 4 mm per face. The ceramic and 300 mm plinth use the Central B1 wall palette from #1831. |
| Round column | Ikebukuro PLATEAU `col_244` (0.613 m diameter × 2.345 m high), the same ceramic, joints, crown and plinth as the rectangular kit. |
| Cove | The library linear luminaire is 1,200 × 130 mm. The 1,500 × 620 mm baffle folds above a 1,440 × 540 mm slot at the ceiling plane. |
| Lightbox | The 1.92 m sample has a 720 mm high, 104 mm deep housing, its top at 2.63 m and its rod mounts at 2.827 m. Phone rods use six sides. |
| Shopfront | The library shopfront supplies the 2.4 × 2.8 m bay. The clear glass is set back 176 mm. The 1.46 m deep room includes three original display racks and procedural product boxes behind the main portal and both side windows. |
| Tactile strip | The library tactile bars use a 300 mm pitch. The sample spans four tiles, 1.2 × 0.3 m, with an 18 mm overall profile. |

Run from the repository root with Blender 5.2.2.

```sh
nice -n 15 blender -b --factory-startup -t 1 --python-exit-code 1 -P tools/blender/build_central_kit.py
tachi-run -- python3 -I tools/blender/validate_glb.py apps/web/src/kit-sheet/assets/{high,low}/*.glb
```

Open `/kit-sheet.html` with `?tier=high` or `?tier=low` to select the GLBs. Both bays use the same metre scale and camera. The tabby reuses the shipped Fripouille model and its 0.345 m station height. Its attribution is in `NOTICE` under Cat protagonist base mesh.

Central B1 preview contains the placements in `stations/ikebukuro/scene/central-kit-placements.json`. PLATEAU supplies the surveyed column footprints and shop opening through the station's existing extraction files. Ceiling recesses reuse the baked fixture grid and measured ceiling heights. The bands retain the exits and gates from the authored signs, with surveyed rod mounts and a 12° turn to point the lateral arrows along the concourse. The original station tactile pattern in `stations/ikebukuro/scene/central-tactile.ts` follows an orthogonal route between the surveyed B1 landings for exits 13 and 36 and the two JR Central gates.
