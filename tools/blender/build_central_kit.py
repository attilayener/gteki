"""Central B1 architecture sheet. Run headless with Blender 5.2.2, one thread."""

import json
import sys
from pathlib import Path

import bpy

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from gteki_assets import ao, contract, materials
from gteki_assets.asset import Asset, reset_scene

ROOT = HERE.parent.parent
OUT = ROOT / "apps/web/src/kit-sheet/assets"
with (ROOT / "stations/ikebukuro/scene/columns.json").open() as stream:
    COLUMNS = {c["id"]: c for c in json.load(stream)["columns"]}
SURVEY = COLUMNS["col_035"]
ROUND_SURVEY = COLUMNS["col_244"]
CEILING = SURVEY["height"]
RECIPE = "tools/blender/build_central_kit.py"
PROVENANCE = "Original procedural geometry and letter meshes by GTEki contributors; apps/web/src/kit-sheet/assets/PROVENANCE.md"

# #1831 Central B1 wall: linearized #dedee0 multiplied by the ceramic tint.
CERAMIC = (.9350, .8254, .6410)

for name, color, roughness in (
    ("ivory", (.80, .77, .69), .32), ("stone", (.22, .21, .20), .50),
    ("ceramic", CERAMIC, .42), ("ceramic_joint", tuple(c * (1 - .58) for c in CERAMIC), .42),
    ("dark", (.16, .15, .14), .46),
    ("bronze", (.48, .33, .22), .32), ("yellow", (1.0, .76, .075), .48),
    ("joint", (.56, .39, .08), .62), ("shelf", (.48, .38, .27), .55),
    ("jade", (.34, .66, .49), .55), ("sienna", (.82, .40, .23), .55),
):
    materials.register("gteki_central_" + name, color=color, rough=roughness)
# Keep this finish out of the mobile palette so both tiers can light it independently.
materials.register("gteki_central_plinth", color=(58/255, 44/255, 32/255), rough=.50, finish=True)
for name, color, strength in (
    ("opal", (.98, .94, .83), .86), ("brand", (1.0, .88, .68), .85),
    ("shop_wash", (.98, .87, .70), 1.25),
):
    materials.register("gteki_central_" + name, color=color, emit=color, emit_strength=strength)
materials.register("gteki_central_glass", color=(.83, .89, .90), rough=.66, alpha=.07)


def mat(name):
    return "gteki_central_" + name


def lettering(part, text, x, y, z, size, material):
    curve = bpy.data.curves.new(text, "FONT")
    curve.body, curve.align_x, curve.size, curve.resolution_u = text, "CENTER", size, 4
    obj = bpy.data.objects.new(text, curve)
    bpy.context.scene.collection.objects.link(obj)
    mesh = obj.to_mesh()
    mesh.calc_loop_triangles()
    for tri in mesh.loop_triangles:
        part.poly([(x + mesh.vertices[i].co.x, y, z + mesh.vertices[i].co.y) for i in tri.vertices], mat(material))
    obj.to_mesh_clear()
    bpy.data.objects.remove(obj, do_unlink=True)


def column(asset):
    x, y = (SURVEY["width"] / 2 + .02, SURVEY["depth"] / 2 + .02)
    trim = asset.part(bevel=.003)
    trim.box((-x+.004, -y+.004, 0), (x-.004, y-.004, .30), mat("plinth"))
    trim.box((-x+.005, -y+.005, .30), (x-.005, y-.005, CEILING-.018), mat("ceramic_joint"))
    trim.box((-x-.004, -y-.004, CEILING-.018), (x+.004, y+.004, CEILING), mat("ceramic_joint"))
    panels = asset.part(bevel=.0025)
    for row in range(4):
        lo = .30 + row * (CEILING-.318) / 4
        hi = .30 + (row+1) * (CEILING-.318) / 4 - .005
        for a, b in ((-x+.006, -.0025), (.0025, x-.006)):
            panels.box((a, -y, lo), (b, -y+.018, hi), mat("ceramic"))
            panels.box((a, y-.018, lo), (b, y, hi), mat("ceramic"))
        panels.box((-x, -y+.006, lo), (-x+.018, y-.006, hi), mat("ceramic"))
        panels.box((x-.018, -y+.006, lo), (x, y-.006, hi), mat("ceramic"))


def round_column(asset):
    radius, height = ROUND_SURVEY["width"] / 2 + .02, ROUND_SURVEY["height"]
    part = asset.part()
    part.cylinder((0, 0, 0), radius-.004, .30, mat("plinth"), caps=(False, True))
    part.cylinder((0, 0, .30), radius-.008, height-.318, mat("ceramic_joint"), caps=(False, False))
    part.cylinder((0, 0, height-.018), radius+.004, .018, mat("ceramic_joint"), caps=(True, False))
    row_height = (height-.318) / 4
    for row in range(4):
        part.cylinder((0, 0, .30 + row * row_height), radius, row_height-.005, mat("ceramic"))


def cove(asset):
    p = asset.part(bevel=.003)
    h = CEILING
    p.box((-.75, -.31, h+.146), (.75, .31, h+.172), mat("dark"))
    wall = [(.27, h-.004), (.31, h-.004), (.31, h+.146), (.105, h+.146)]
    p.extrude_x(wall, -.75, .75, mat("ivory"))
    p.extrude_x([(-y, z) for y, z in reversed(wall)], -.75, .75, mat("ivory"))
    for a, b in ((-.75, -.716), (.716, .75)):
        p.box((a, -.27, h-.004), (b, .27, h+.146), mat("ivory"))
    p.box((-.624, -.088, h+.05), (.624, .088, h+.146), mat("dark"))
    p.box((-.60, -.065, h+.043), (.60, .065, h+.054), mat("opal"))


def lightbox(asset):
    p = asset.part(bevel=.003)
    bottom, top = 1.91, 2.63
    p.box((-.96, -.028, bottom), (.96, .028, top), mat("dark"))
    for a, b in ((-.052, -.028), (.028, .052)):
        p.box((-.96, a, bottom), (.96, b, bottom+.050), mat("dark"))
        p.box((-.96, a, top-.050), (.96, b, top), mat("dark"))
        for x in (-.96, .910):
            p.box((x, a, bottom+.05), (x+.05, b, top-.05), mat("dark"))
    for x in (-.69, .69):
        p.box((x-.044, -.03, top), (x+.044, .03, top+.034), mat("dark"))
        segments = 16 if asset.profile == "full" else 6
        p.cylinder((x, 0, top+.032), .015, CEILING-top-.047, mat("dark"), segments=segments)
        p.cylinder((x, 0, CEILING-.018), .047, .018, mat("dark"), segments=segments)


def shopfront(asset):
    p = asset.part(bevel=.003)
    p.box((-1.20, -.04, 2.25), (1.20, .35, 2.80), mat("bronze"))
    p.box((-1.05, -.049, 2.31), (1.05, -.039, 2.73), mat("dark"))
    p.box((-1.20, -.04, 0), (1.20, .52, .045), mat("stone"))
    for a, b in ((-1.20, -1.067), (1.067, 1.20)):
        p.box((a, -.04, .045), (b, .33, 2.25), mat("bronze"))
    p.box((-2.28, .07, 0), (2.28, 1.46, .015), mat("ivory"))
    p.box((-2.28, .28, 2.21), (2.28, 1.46, 2.27), mat("ivory"))
    p.box((-2.28, 1.42, .015), (2.28, 1.46, 2.21), mat("shop_wash"))
    for x in (-2.28, 2.24):
        p.box((x, .26, .015), (x + .04, 1.42, 2.21), mat("shelf"))
    p.box((-2.18, .78, 2.172), (2.18, .92, 2.20), mat("opal"))

    display = asset.part()
    for centre in (-1.62, 0, 1.62):
        left, right = centre - .42, centre + .42
        display.box((left, .74, .016), (right, 1.34, .45), mat("shelf"))
        for y, level in ((.74, .45), (1.05, .98), (1.05, 1.49)):
            display.box((left, y, level), (right, 1.40, level + .037), mat("ivory"))
            for i, (material, h, w) in enumerate((("jade", .19, .13), ("brand", .26, .10),
                    ("sienna", .15, .17), ("ivory", .29, .12))):
                x = left + .065 + .185 * i
                display.box((x, y + .055 + .021 * (i % 2), level + .037),
                            (x + w, y + .19, level + .037 + h), mat(material))
    for x in (-1.029, 0, 1.029):
        p.box((x-.014, .152, .045), (x+.014, .185, 2.25), mat("bronze"))
    glass = asset.part()
    glass.quad((-2.2, .176, .045), (2.2, .176, .045), (2.2, .176, 2.25), (-2.2, .176, 2.25), mat("glass"))
    lettering(glass, "A U R A", 0, -.052, 2.46, .205, "brand")


def tactile(asset):
    tile = asset.part(bevel=.0015)
    tile.box((-.15, -.60, 0), (.15, .60, .008), mat("joint"))
    for row in range(4):
        y = -.60 + .30*row
        tile.box((-.148, y+.002, .008), (.148, y+.298, .012), mat("yellow"))
        for x in (-.105, -.035, .035, .105):
            tile.box((x-.012, y+.019, .012), (x+.012, y+.281, .018), mat("yellow"))


if __name__ == "__main__":
    ao.SAMPLES = 32
    pieces = (
        ("column", column, {"survey": SURVEY["id"], "cladding_margin_m": .02}),
        ("column-round", round_column, {"survey": ROUND_SURVEY["id"], "cladding_margin_m": .02}),
        ("cove", cove, {"luminaire_m": [1.2, .13], "ceiling_m": CEILING, "ceiling_slot_m": [1.44, .54]}),
        ("lightbox", lightbox, {"width_m": 1.92, "box_m": [.72, .104], "ceiling_m": CEILING}),
        ("shopfront", shopfront, {"bay_m": [2.4, 2.8], "glass_setback_m": .176, "display_depth_m": 1.46}),
        ("tactile", tactile, {"tile_m": .30, "tiles": 4}),
    )
    for tier, profile in (("high", "full"), ("low", "mobile")):
        Asset.profile = profile
        for name, build, params in pieces:
            reset_scene()
            asset = Asset(name, "central_b1", name, params, RECIPE, contract.GENERIC_TYPICAL)
            asset.provenance = PROVENANCE
            build(asset)
            asset.build()
            entry = asset.export(OUT / tier)
            print(f"Central B1 {tier}/{name}: {entry['triangles']} triangles, {entry['bytes']} bytes", flush=True)
