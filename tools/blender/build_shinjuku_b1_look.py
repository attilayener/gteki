"""Bake the exported Shinjuku B1 render shell. See docs/assets/hero-zone-streaming.md."""
import json
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from oidn import denoise
from texture_budget import gpu_bytes, image_size
from validate_glb import CONTRACT, encode_glb, parse_glb

SIZE = 1024
ASSET = "gteki_shinjuku_b1"
source, output = map(Path, sys.argv[sys.argv.index("--") + 1:])
data = json.loads(source.read_text())
output.mkdir(parents=True, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.render.threads_mode = "FIXED"
scene.render.threads = 4
scene.cycles.samples = 12
scene.cycles.seed = 1
scene.cycles.max_bounces = 5
scene.world = bpy.data.worlds.new("Concourse ambient")
scene.world.use_nodes = True
scene.world.node_tree.nodes["Background"].inputs["Strength"].default_value = .12
scene.view_settings.view_transform = "Standard"

root = bpy.data.objects.new(ASSET, None)
scene.collection.objects.link(root)
image = bpy.data.images.new("B1 UV1 Cycles bake", SIZE, SIZE, alpha=False, float_buffer=True)
receivers = []
ceiling_band = [data["floor"] + 2, data["ceiling"] + .45]
for surface in data["surfaces"]:
    name = surface["name"]
    ceiling = name == "mat.ceiling"
    vertices, indices = surface["vertices"], surface["indices"]
    faces = [indices[i:i+3] for i in range(0, len(indices), 3)]
    # World-planar charts interpolate across the explorer's subsequent stairwell cuts.
    # The steep returns stay on the procedural ceiling in the explorer.
    if ceiling:
        faces = [f for f in faces if all(ceiling_band[0] <= vertices[i][2] <= ceiling_band[1] for i in f)
                 and (Vector(vertices[f[1]]) - Vector(vertices[f[0]])).cross(
                     Vector(vertices[f[2]]) - Vector(vertices[f[0]])).normalized().z < -.7]
        if not faces:
            continue
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    obj = bpy.data.objects.new("VIS_" + name.removeprefix("mat."), mesh)
    scene.collection.objects.link(obj)
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (.56, .53, .48, 1) if ceiling or name == "mat.wall" else (.32, .30, .27, 1)
    bsdf.inputs["Roughness"].default_value = .76
    mesh.materials.append(mat)
    if name == "mat.wall":
        continue
    node = mat.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    mat.node_tree.nodes.active = node
    obj.parent = root
    receivers.append(obj)

# One floor chart and one ceiling chart. Their shared ENU bounds come from the rendered shell.
points = [obj.data.vertices[loop.vertex_index].co for obj in receivers for loop in obj.data.loops]
lo = [min(p[i] for p in points) for i in range(2)]
span = [max(p[i] for p in points) - lo[i] for i in range(2)]
for obj in receivers:
    ceiling = obj.data.materials[0].name.startswith("mat.ceiling")
    tile = .5 if ceiling else 0
    inset = 12 / SIZE
    base = obj.data.uv_layers.new(name="Surface")
    uv = obj.data.uv_layers.new(name="Lightmap")
    for loop in obj.data.loops:
        x, y, _ = obj.data.vertices[loop.vertex_index].co
        base.data[loop.index].uv = (x / 2.4, y / 2.4)
        uv.data[loop.index].uv = (tile + inset + (x - lo[0]) / span[0] * (.5 - 2 * inset),
                                 inset + (y - lo[1]) / span[1] * (1 - 2 * inset))

for i, fixture in enumerate(data["lights"]):
    a, b = Vector(fixture["a"]), Vector(fixture["b"])
    light = bpy.data.lights.new(f"B1 troffer {i}", "AREA")
    light.shape, light.size, light.size_y = "RECTANGLE", (b - a).length, .16
    light.energy, light.color = 38 * light.size, (1, .93, .81)
    obj = bpy.data.objects.new(light.name, light)
    scene.collection.objects.link(obj)
    obj.location = (a + b) / 2
    obj.rotation_euler.z = np.arctan2(b.y - a.y, b.x - a.x)

bpy.ops.object.select_all(action="DESELECT")
for obj in receivers:
    obj.select_set(True)
bpy.context.view_layer.objects.active = receivers[0]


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
pixels[:, :3] = np.clip(rgb * 1.8 / (1 + rgb * .68), 0, 1)
pixels[:, 3] = 1
image.pixels.foreach_set(pixels.ravel())
image.update()
scene.render.image_settings.file_format = "JPEG"
scene.render.image_settings.color_mode = "RGB"
scene.render.image_settings.quality = 87
atlas = output / "b1-lightmap.jpg"
image.save_render(str(atlas), scene=scene)

for obj in receivers:
    mat = obj.data.materials[0]
    mat.node_tree.nodes.remove(mat.node_tree.nodes.active)
    obj.data.uv_layers.active_index = 0
root.select_set(True)
model = output / f"{ASSET}.glb"
bpy.ops.export_scene.gltf(filepath=str(model), export_format="GLB", use_selection=True)
doc, binary = parse_glb(model.read_bytes())
primitives = [p for mesh in doc["meshes"] for p in mesh["primitives"]]
positions = [doc["accessors"][p["attributes"]["POSITION"]] for p in primitives]
bounds = {key: [fn(a[key][i] for a in positions) for i in range(3)] for key, fn in (("min", min), ("max", max))}
triangles = sum(doc["accessors"][p["indices"]]["count"] // 3 for p in primitives)
doc["nodes"][doc["scenes"][0]["nodes"][0]]["extras"] = {
    "projection": {"origin": lo, "span": span, "inset": inset, "ceilingBand": ceiling_band},
    "gteki": {
        "contract": CONTRACT, "id": ASSET, "family": "concourse", "variant": "b1", "version": "0.1.0",
        "generator": "tools/blender/build_shinjuku_b1_look.py", "params": {"allow_below_floor": True},
        "bounds_m": bounds, "triangles": triangles, "dimension_basis": "Shinjuku station layout",
        "fidelity": "original interpretation", "navigation": "render-only",
        "provenance": "Existing Shinjuku B1 scene geometry and original Cycles bake", "license": "CC-BY-4.0",
    },
}
model.write_bytes(encode_glb(doc, binary))
download = model.stat().st_size + atlas.stat().st_size
gpu = gpu_bytes(*image_size(atlas.read_bytes()))
if download > 1_000_000 or gpu > 6 * 1024**2:
    raise RuntimeError(f"B1 budget FAIL: {download} download bytes, {gpu:.0f} lightmap GPU bytes")
print(f"B1 budget PASS: {download} download bytes, {gpu:.0f} lightmap GPU bytes, {triangles} triangles")
