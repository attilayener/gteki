"""Bake the shipped Ikebukuro Central B1 shell and K2 fixtures into a floor atlas."""
import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from oidn import denoise
from texture_budget import gpu_bytes, image_size
from validate_glb import CONTRACT, encode_glb, parse_glb

SIZE = 1024
ASSET = "gteki_ikebukuro_central_b1"
FLOOR = 27.91
ORIGIN, SPAN = (-92, 44), (114, 26)
INSET = 12 / SIZE
ANGLE = math.radians(-20)
COS, SIN = math.cos(ANGLE), math.sin(ANGLE)
station, output = map(Path, sys.argv[sys.argv.index("--") + 1:])
output.mkdir(parents=True, exist_ok=True)


def local(x, y):
    return COS * x + SIN * y, COS * y - SIN * x


def enu(u, v, z):
    return COS * u - SIN * v, SIN * u + COS * v, z


def material(name, color):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = .76
    return mat


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.render.threads_mode = "FIXED"
scene.render.threads = 4
scene.cycles.samples = 12
scene.cycles.seed = 1
scene.cycles.max_bounces = 5
scene.world = bpy.data.worlds.new("Central B1 ambient")
scene.world.use_nodes = True
scene.world.node_tree.nodes["Background"].inputs["Strength"].default_value = .18
scene.view_settings.view_transform = "Standard"
bpy.ops.import_scene.gltf(filepath=str(station / "gteki/assets/ikebukuro_b1_lit.glb"))
shell = {obj["gteki_role"]: obj for obj in bpy.context.selected_objects if "gteki_role" in obj}
placements = json.loads((station / "scene/central-kit-placements.json").read_text())["zones"]
recesses = {(i, j): z for zone in placements.values() for i, j, z in zone["fixtures"]}
columns = {key for zone in placements.values() for key in zone["columns"]}


def fixture(u, v, z, length, width):
    lamp = bpy.data.lights.new("Central troffer", "AREA")
    lamp.shape, lamp.size, lamp.size_y = "RECTANGLE", length, width
    lamp.energy, lamp.color = 38 * length, (1, .92, .79)
    obj = bpy.data.objects.new(lamp.name, lamp)
    scene.collection.objects.link(obj)
    obj.location = enu(u, v, z)
    obj.rotation_euler.z = ANGLE


obj = shell["light_fixtures"]
obj.data.calc_loop_triangles()
triangles = obj.data.loop_triangles
for start in range(0, len(triangles), 12):
    # The shipped fixture mesh batches each 1.2 m box as twelve triangles.
    points = [obj.matrix_world @ obj.data.vertices[i].co
              for tri in triangles[start:start + 12] for i in tri.vertices]
    x, y, z = [(min(p[i] for p in points) + max(p[i] for p in points)) / 2 for i in range(3)]
    u, v = local(x, y)
    if not (ORIGIN[0] - 3 <= u <= ORIGIN[0] + SPAN[0] + 3 and
            ORIGIN[1] - 3 <= v <= ORIGIN[1] + SPAN[1] + 3 and 29.95 <= z <= 31.35):
        continue
    ceiling = recesses.get((round(u / 2.4), round(v / 3)))
    if ceiling is None or abs(z - (ceiling - .05)) >= .035:
        fixture(u, v, z - .05, 1.2, .16)
for (i, j), z in recesses.items():
    fixture(i * 2.4, j * 3, z - .045, 1.38, .36)

cream = material("Central B1 shell", (.56, .53, .48))
for role, obj in shell.items():
    if role in {"ceiling", "wall", "barriers", "doors", "windows"}:
        obj.data.materials.clear()
        obj.data.materials.append(cream)
    else:
        bpy.data.objects.remove(obj, do_unlink=True)

for column in json.loads((station / "scene/columns.json").read_text())["columns"]:
    if column["id"] not in columns:
        continue
    height = column["height"]
    location = (*column["centre"], column["base_z"] + height / 2)
    if column["shape"] == "round":
        bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=(column["width"] + .04) / 2, depth=height,
                                            location=location)
    else:
        bpy.ops.mesh.primitive_cube_add(size=1, location=location)
        bpy.context.object.dimensions = (column["width"] + .04, column["depth"] + .04, height)
        bpy.context.object.rotation_euler.z = math.radians(column["rotation_deg"])
    bpy.context.object.data.materials.append(cream)

# A planar UV1 receiver follows the Central B1 floor datum. The runtime projects
# this same chart onto its live floor mesh and fades the atlas at the outer edges.
corners = [(0, 0), (1, 0), (1, 1), (0, 1)]
mesh = bpy.data.meshes.new("Central B1 floor chart")
mesh.from_pydata([enu(ORIGIN[0] + x * SPAN[0], ORIGIN[1] + y * SPAN[1], FLOOR) for x, y in corners],
                 [], [(0, 1, 2, 3)])
mesh.update()
floor = bpy.data.objects.new("VIS_central_floor_chart", mesh)
scene.collection.objects.link(floor)
mat = material("gteki_central_b1_floor", (.32, .30, .27))
mesh.materials.append(mat)
image = bpy.data.images.new("Central B1 UV1 Cycles", SIZE, SIZE, alpha=False, float_buffer=True)
node = mat.node_tree.nodes.new("ShaderNodeTexImage")
node.image = image
mat.node_tree.nodes.active = node
base = mesh.uv_layers.new(name="Surface")
uv = mesh.uv_layers.new(name="Lightmap")
for loop in mesh.loops:
    x, y = corners[loop.vertex_index]
    base.data[loop.index].uv = (x, y)
    uv.data[loop.index].uv = (INSET + x * (1 - 2 * INSET), INSET + y * (1 - 2 * INSET))
bpy.ops.object.select_all(action="DESELECT")
floor.select_set(True)
bpy.context.view_layer.objects.active = floor


def bake(kind):
    bpy.ops.object.bake(type=kind, uv_layer="Lightmap", margin=8)
    pixels = np.empty(SIZE * SIZE * 4, dtype=np.float32)
    image.pixels.foreach_get(pixels)
    return pixels.reshape((-1, 4))


ao = bake("AO")[:, :1]
scene.render.bake.use_pass_color = False
scene.render.bake.use_pass_direct = True
scene.render.bake.use_pass_indirect = True
pixels = bake("DIFFUSE")
rgb = denoise(np.ascontiguousarray(pixels[:, :3]), SIZE, scene.render.threads) * (.55 + .45 * np.clip(ao, 0, 1))
rgb = np.maximum(rgb, 0)
pixels[:, :3] = rgb * .55 / (1 + rgb * .58)
pixels[:, 3] = 1
image.pixels.foreach_set(pixels.ravel())
image.update()
scene.render.image_settings.file_format = "JPEG"
scene.render.image_settings.color_mode = "RGB"
scene.render.image_settings.quality = 87
atlas = output / "central-b1-lightmap.jpg"
image.save_render(str(atlas), scene=scene)

mat.node_tree.nodes.remove(node)
mesh.uv_layers.active_index = 0
root = bpy.data.objects.new(ASSET, None)
scene.collection.objects.link(root)
floor.parent = root
root.select_set(True)
model = output / f"{ASSET}.glb"
bpy.ops.export_scene.gltf(filepath=str(model), export_format="GLB", use_selection=True)
doc, binary = parse_glb(model.read_bytes())
primitive = doc["meshes"][0]["primitives"][0]
position = doc["accessors"][primitive["attributes"]["POSITION"]]
triangles = doc["accessors"][primitive["indices"]]["count"] // 3
doc["nodes"][doc["scenes"][0]["nodes"][0]]["extras"] = {
    "projection": {"origin": ORIGIN, "span": SPAN, "inset": INSET, "axis": [COS, SIN]},
    "gteki": {
        "contract": CONTRACT, "id": ASSET, "family": "concourse", "variant": "central-b1", "version": "0.1.0",
        "generator": "tools/blender/build_ikebukuro_central_b1_look.py", "params": {},
        "bounds_m": {key: position[key] for key in ("min", "max")}, "triangles": triangles,
        "dimension_basis": "Shipped Ikebukuro B1 shell and Central K2 fixture and column placements",
        "fidelity": "original interpretation", "navigation": "render-only",
        "provenance": "GTEki Cycles lighting on the PLATEAU-derived Ikebukuro scene",
        "license": "LicenseRef-PLATEAU-site-policy AND CC-BY-4.0",
    },
}
model.write_bytes(encode_glb(doc, binary))
download = model.stat().st_size + atlas.stat().st_size
gpu = gpu_bytes(*image_size(atlas.read_bytes()))
if download > 1_000_000 or gpu > 6 * 1024**2:
    raise RuntimeError(f"Central B1 budget FAIL: {download} download bytes, {gpu:.0f} lightmap GPU bytes")
print(f"Central B1 budget PASS: {model.stat().st_size} GLB + {atlas.stat().st_size} JPEG bytes, {gpu:.0f} lightmap GPU bytes")
