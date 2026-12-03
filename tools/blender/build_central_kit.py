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
    SURVEY = next(c for c in json.load(stream)["columns"] if c["id"] == "col_035")
CEILING = SURVEY["height"]
RECIPE = "tools/blender/build_central_kit.py"
PROVENANCE = "Original procedural geometry and letter meshes by GTEki contributors; apps/web/src/kit-sheet/assets/PROVENANCE.md"

for name, color, roughness in (
    ("ivory", (.80, .77, .69), .32), ("stone", (.22, .21, .20), .50),
    ("trim", (.39, .36, .31), .31), ("dark", (.16, .15, .14), .46),
    ("bronze", (.48, .33, .22), .32), ("yellow", (1.0, .76, .075), .48),
    ("joint", (.56, .39, .08), .62), ("shelf", (.69, .52, .36), .46),
):
    materials.register("gteki_central_" + name, color=color, rough=roughness)
for name, color, strength in (
    ("opal", (.98, .94, .83), 2.0), ("sign_white", (.95, .92, .80), .55),
    ("sign_yellow", (1.0, .81, .29), .55), ("brand", (1.0, .88, .68), .85),
):
    materials.register("gteki_central_" + name, color=color, emit=color, emit_strength=strength)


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
    trim.box((-x+.042, -y+.042, 0), (x-.042, y-.042, .148), mat("stone"))
    trim.box((-x+.012, -y+.012, .127), (x-.012, y-.012, CEILING-.048), mat("dark"))
    trim.box((-x+.026, -y+.026, CEILING-.10), (x-.026, y-.026, CEILING-.027), mat("stone"))
    trim.box((-x-.016, -y-.016, CEILING-.031), (x+.016, y+.016, CEILING), mat("trim"))
    panels = asset.part(bevel=.0025)
    for row in range(4):
        lo = .145 + row * (CEILING-.254) / 4
        hi = .145 + (row+1) * (CEILING-.254) / 4 - .006
        for a, b in ((-x+.008, -.003), (.003, x-.008)):
            panels.box((a, -y, lo), (b, -y+.018, hi), mat("ivory"))
            panels.box((a, y-.018, lo), (b, y, hi), mat("ivory"))
        panels.box((-x, -y+.008, lo), (-x+.018, y-.008, hi), mat("ivory"))
        panels.box((x-.018, -y+.008, lo), (x, y-.008, hi), mat("ivory"))


def cove(asset):
    p = asset.part(bevel=.003)
    h = CEILING
    p.box((-.75, -.25, h-.034), (.75, .25, h), mat("dark"))
    wall = [(.216, h-.172), (.25, h-.172), (.25, h-.034), (.101, h-.034), (.101, h-.073)]
    p.extrude_x(wall, -.75, .75, mat("ivory"))
    p.extrude_x([(-y, z) for y, z in reversed(wall)], -.75, .75, mat("ivory"))
    for a, b in ((-.75, -.63), (.63, .75)):
        p.box((a, -.212, h-.172), (b, .212, h-.034), mat("ivory"))
    p.box((-.624, -.088, h-.131), (.624, .088, h-.033), mat("dark"))
    p.box((-.60, -.065, h-.138), (.60, .065, h-.129), mat("opal"))


def lightbox(asset):
    p = asset.part(bevel=.003)
    bottom, top = 1.97, 2.45
    p.box((-.96, -.028, bottom), (.96, .028, top), mat("dark"))
    for a, b in ((-.04, -.028), (.028, .04)):
        p.box((-.96, a, bottom), (.96, b, bottom+.034), mat("dark"))
        p.box((-.96, a, top-.034), (.96, b, top), mat("dark"))
        for x in (-.96, .926):
            p.box((x, a, bottom+.034), (x+.034, b, top-.034), mat("dark"))
    for a, b in ((-.034, -.027), (.027, .034)):
        p.box((-.925, a, bottom+.037), (-.17, b, top-.037), mat("sign_yellow"))
        p.box((-.163, a, bottom+.037), (.925, b, top-.037), mat("sign_white"))
    for x in (-.69, .69):
        p.box((x-.044, -.03, top), (x+.044, .03, top+.034), mat("dark"))
        segments = 16 if asset.profile == "full" else 6
        p.cylinder((x, 0, top+.032), .015, CEILING-top-.047, mat("dark"), segments=segments)
        p.cylinder((x, 0, CEILING-.018), .047, .018, mat("dark"), segments=segments)
    ink = asset.part()
    lettering(ink, "WEST EXIT", -.49, -.036, 2.176, .109, "dark")
    lettering(ink, "CENTRAL B1", .38, -.036, 2.171, .132, "dark")
    ink.poly([(-.876,-.036,2.211),(-.81,-.036,2.27),(-.81,-.036,2.229),
              (-.77,-.036,2.229),(-.77,-.036,2.193),(-.81,-.036,2.193),(-.81,-.036,2.153)], mat("dark"))


def shopfront(asset):
    p = asset.part(bevel=.003)
    p.box((-1.20, -.04, 2.25), (1.20, .51, 2.80), mat("bronze"))
    p.box((-1.05, -.049, 2.31), (1.05, -.039, 2.73), mat("dark"))
    p.box((-1.20, -.04, 0), (1.20, .51, .057), mat("stone"))
    for a, b in ((-1.20, -1.067), (1.067, 1.20)):
        p.box((a, -.04, .057), (b, .51, 2.25), mat("bronze"))
    p.box((-1.067, .46, .057), (1.067, .51, 2.25), mat("shelf"))
    p.box((-.98, .33, 2.211), (.98, .421, 2.25), mat("brand"))
    for x in (-.61, 0, .61):
        p.box((x-.15, .29, .058), (x+.15, .458, .31+abs(x)*.30), mat("shelf"))
    for x in (-1.029, 0, 1.029):
        p.box((x-.019, .152, .057), (x+.019, .208, 2.25), mat("dark"))
    glass = asset.part()
    glass.quad((-1.029, .18, .057), (1.029, .18, .057), (1.029, .18, 2.25), (-1.029, .18, 2.25), "gteki_glass_clear")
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
        ("cove", cove, {"luminaire_m": [1.2, .13], "ceiling_m": CEILING}),
        ("lightbox", lightbox, {"width_m": 1.92, "box_m": [.48, .08], "ceiling_m": CEILING}),
        ("shopfront", shopfront, {"bay_m": [2.4, 2.8], "glass_setback_m": .22}),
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
