"""Build the render-only Exit 1 kit and both UV1 Cycles lightmaps."""
import ctypes as c
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from validate_glb import CONTRACT, encode_glb, parse_glb

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "stations/shinjuku/gteki/assets/look"
ID = "gteki_shinjuku_exit1"
SIZE = 768

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.render.threads_mode = "FIXED"
scene.render.threads = 4
scene.cycles.samples = 12
scene.cycles.seed = 1
scene.cycles.max_bounces = 5
scene.cycles.transparent_max_bounces = 8
scene.world = bpy.data.worlds.new("Exit 1 sky")
scene.world.use_nodes = True
scene.view_settings.view_transform = "Standard"

groups = {}
receivers = []


def material(name, color, roughness, metal=0, alpha=1, emission=0):
    mat = bpy.data.materials.new("gteki_exit1_" + name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Alpha"].default_value = alpha
    bsdf.inputs["Emission Color"].default_value = (*color, 1)
    bsdf.inputs["Emission Strength"].default_value = emission
    return mat


def part(obj, mat, receiver=False):
    obj.data.materials.append(mat)
    (receivers if receiver else groups.setdefault(mat.name, [])).append(obj)
    return obj


def box(name, xyz, size, mat, bevel=.01, receiver=False):
    bpy.ops.mesh.primitive_cube_add(size=1, location=xyz)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel:
        mod = obj.modifiers.new("Machined radius", "BEVEL")
        mod.width, mod.segments, mod.harden_normals = bevel, 2, True
        bpy.ops.object.modifier_apply(modifier=mod.name)
        for face in obj.data.polygons:
            face.use_smooth = True
        mod = obj.modifiers.new("Face-weighted normals", "WEIGHTED_NORMAL")
        bpy.ops.object.modifier_apply(modifier=mod.name)
    return part(obj, mat, receiver)


def beam(name, a, b, section, mat, bevel=.006):
    a, b = Vector(a), Vector(b)
    obj = box(name, (a + b) / 2, (*section, (b - a).length), mat, bevel)
    obj.rotation_euler = (b - a).to_track_quat("Z", "Y").to_euler()
    return obj


def panel(name, points, mat, receiver=False):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], [(0, 1, 2, 3)])
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    return part(obj, mat, receiver)


def join(name, objects):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.join()
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    obj = bpy.context.object
    obj.name = name
    return obj


stone = material("landing", (.30, .32, .34), .38, .12)
ceramic = material("porcelain", (.23, .25, .27), .57)
stairs = material("tread", (.24, .25, .27), .64)
rear = material("enamel", (.085, .105, .13), .48, .18)
frame = material("steel", (.12, .155, .19), .30, .62)
lip = material("trim", (.22, .28, .32), .32, .52)
rubber = material("nosing", (.047, .057, .067), .72)
glass = material("glass", (.29, .51, .59), .19, 0, .12)
sign = material("sign", (.019, .027, .043), .51)
white = material("led", (1, .83, .58), .32, emission=1.2)
accent = material("stair_led", (1, .40, .48), .32, emission=1.1)

# Canopy-local metres from the Exit 1 surface layout. +Y faces the street.
# The guarded camera landing ends at y=2.9095; the stair descends away from it.
half_width, end = 1.80, 3.0595
mouth, approach = 2.9095, 4.3095
foot, floor = -3.1393, -3.23
box("Porcelain landing and threshold", (0, (mouth + approach)/2, -.025),
    (2.62, approach-mouth+.035, .062), stone, .004, True)

# The first flight matches stairProfile.ts and leaves the existing B1 landing in place.
step_count = 20
tread, rise = (mouth - foot) / step_count, -floor / step_count
for i in range(step_count):
    nosing = foot + i * tread
    top = floor + rise * (i + 1)
    box("Beveled stair tile", (0, nosing + tread/2, top - (rise+.12)/2),
        (2.75, tread+.001, rise+.12), stairs, .005, True)
    box("Inset anti-slip stair edge", (0, nosing+.032, top), (2.59, .037, .006), rubber, .002)

# The two formed stair cheeks bridge the street sill and stair tile edges.
for side in (-1, 1):
    x = side * 1.3
    box("Stone parapet coping", (side*1.56, .445, .047), (.47, 4.93, .12), ceramic, .015, True)
    box("Porcelain wall return", (side*1.36, .465, -.17), (.13, 4.90, .36), ceramic, .014, True)
    a, b = (side*1.357, foot+.13, floor+.42), (side*1.357, mouth-.07, .36)
    beam("Recessed stair channel", a, b, (.065, .081), frame)
    beam("Stair LED diffuser", (a[0]-side*.033, a[1], a[2]), (b[0]-side*.033, b[1], b[2]), (.012, .032), accent, .003)
    sx = side * 1.376
    panel("Formed stair wall", [(sx, foot, floor+.93), (sx, mouth, .93),
          (sx, mouth, -.17), (sx, foot, floor-.17)][::side], ceramic, True)
    beam("Rounded stair grab rail", (sx-side*.075, foot, floor+.93),
         (sx-side*.075, mouth, .93), (.042, .048), lip, .012)
    for t in (.09, .43, .77, .96):
        y, z = foot + (mouth-foot)*t, floor*(1-t)
        beam("Wall rail bracket", (sx, y, z+.81), (sx-side*.075, y, z+.92), (.027, .030), frame)

    for along in (-end, end):
        box("Canopy mullion", (side*half_width, along, 1.53), (.067, .078, 3.06), frame, .009)
    beam("Long canopy frame", (side*half_width, -end, 3.04), (side*half_width, end, 3.04), (.084, .12), frame)
    box("Side sill", (side*half_width, 0, .175), (.14, 6.12, .35), ceramic, .015, True)
    beam("Glazing shoe", (side*half_width, -end, .37), (side*half_width, end, .37), (.043, .046), frame)
    for section in range(3):
        a, b = -end + section*end*2/3, -end + (section+1)*end*2/3
        panel("Low-iron side glass", [(side*half_width, a+.007, .385), (side*half_width, b-.007, .385),
              (side*half_width, b-.007, 2.975), (side*half_width, a+.007, 2.975)], glass)
        if section:
            beam("Glazing seam", (side*half_width, a, .37), (side*half_width, a, 2.98), (.027, .036), frame)

    # Five collision-aligned perimeter spans. The front glass spans the whole width.
    beam("Side guard cap", (x, mouth, 1.028), (x, approach, 1.028), (.035, .052), lip)
    beam("Stair mouth guard cap", (side*.70, mouth, 1.028), (x, mouth, 1.028), (.035, .052), lip)
    for y in (mouth, approach):
        box("Guard post", (x, y, .532), (.043, .044, 1.064), frame, .007)
        box("Guard base shoe", (x, y, .022), (.11, .11, .044), lip, .009)
    box("Mouth post", (side*.70, mouth, .52), (.035, .038, 1.04), frame, .006)
    panel("Landing side guard glass", [(x, mouth, .09), (x, approach, .09),
          (x, approach, 1.021), (x, mouth, 1.021)], glass)
    panel("Stair mouth guard glass", [(side*.70, mouth, .09), (x, mouth, .09),
          (x, mouth, 1.021), (side*.70, mouth, 1.021)], glass)

beam("Front guard cap", (-1.3, approach, 1.028), (1.3, approach, 1.028), (.029, .033), lip)
panel("Uninterrupted front glass", [(-1.3, approach, .10), (1.3, approach, .10),
      (1.3, approach, 1.021), (-1.3, approach, 1.021)], glass)
for y in (-end, -1.66, -.24, 1.18, 2.60, end):
    beam("Roof crossbar", (-half_width, y, 3.04), (half_width, y, 3.04), (.067, .091), frame)
    if abs(y) < end:
        beam("Inset ceiling LED", (-1.66, y, 2.987), (1.66, y, 2.987), (.022, .028), white, .004)
panel("Canopy roof glass", [(-half_width, -end, 3.066), (half_width, -end, 3.066),
      (half_width, end, 3.066), (-half_width, end, 3.066)], glass)

box("Rear canopy wall", (0, -end, 1.45), (3.53, .18, 2.93), rear, .022, True)
box("Recessed rear wall liner", (0, -end+.112, 1.48), (2.92, .06, 2.72), rear, .012, True)
box("Formed wall skirting", (0, -end+.15, .18), (3.53, .12, .29), lip, .011)
for x in (-1.55, 1.55):
    box("Vertical reveal", (x, -end+.135, 1.49), (.115, .09, 2.62), frame)
    box("Vertical LED", (x, -end+.185, 1.52), (.024, .021, 2.47), white, .003)
for x in (-.93, .93):
    box("Enamel panel joint", (x, -end+.145, 1.51), (.010, .012, 2.60), frame, .002)
box("Illuminated wayfinding case", (0, -end+.202, 2.35), (1.49, .125, .36), sign, .032)
box("Street fascia", (0, end, 2.89), (3.53, .092, .20), frame, .015)

body = join("VIS_illuminated_surfaces", receivers)
# Keep a planar UV0 in metres for the landing joints. UV1 belongs to the bake.
for layer in list(body.data.uv_layers):
    body.data.uv_layers.remove(layer)
base = body.data.uv_layers.new(name="Surface")
for loop in body.data.loops:
    x, y, _ = body.data.vertices[loop.vertex_index].co
    base.data[loop.index].uv = (x, y)
uv = body.data.uv_layers.new(name="Lightmap")
body.data.uv_layers.active = uv
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.uv.smart_project(island_margin=.012, angle_limit=math.radians(72), area_weight=.1)
bpy.ops.object.mode_set(mode="OBJECT")
fittings = [join("VIS_" + name.removeprefix("gteki_exit1_"), objects) for name, objects in groups.items()]

# Glass is transparent to the bake. The actual strip positions drive direct
# light and bounce via area emitters, with a world and directional sky source.
def area(name, p, target, width, height):
    light = bpy.data.lights.new(name, "AREA")
    light.shape, light.size, light.size_y = "RECTANGLE", width, height
    obj = bpy.data.objects.new(name, light)
    scene.collection.objects.link(obj)
    obj.location, obj.rotation_euler = p, (Vector(target) - Vector(p)).to_track_quat("-Z", "Y").to_euler()
    return light


ceiling_lights = [area("Ceiling strip", (0, y, 2.96), (0, y, 0), 3.32, .06) for y in (-1.66, -.24, 1.18, 2.60)]
vertical_lights = [area("Wall reveal", (x, -end+.20, 1.52), (x*.35, 0, 1.52), .055, 2.45) for x in (-1.55, 1.55)]
stair_lights = []
for side in (-1, 1):
    for t in (.17, .50, .83):
        y, z = foot + (mouth-foot)*t, floor*(1-t)
        stair_lights.append(area("Recessed stair strip", (side*1.26, y, z+.38),
                                 (0, y, z-.14), 1.88, .075))
sun = bpy.data.lights.new("Sunset", "SUN")
sun.angle = math.radians(10)
sun_obj = bpy.data.objects.new("Sunset", sun)
scene.collection.objects.link(sun_obj)
sun_obj.rotation_euler = Vector((-.52, -.76, -.38)).to_track_quat("-Z", "Y").to_euler()

image = bpy.data.images.new("UV1 Cycles bake", SIZE, SIZE, alpha=False, float_buffer=True)
nodes = []
for mat in body.data.materials:
    node = mat.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    mat.node_tree.nodes.active = node
    nodes.append((mat, node))
bpy.ops.object.select_all(action="DESELECT")
body.select_set(True)
bpy.context.view_layer.objects.active = body
for obj in fittings:
    # Bake shadows from the framing and shoes. Area lights already represent the diffusers.
    if obj.name in ("VIS_glass", "VIS_led", "VIS_stair_led"):
        obj.hide_render = True


def bake(kind):
    bpy.ops.object.bake(type=kind, uv_layer="Lightmap", margin=8)
    pixels = np.empty(SIZE * SIZE * 4, dtype=np.float32)
    image.pixels.foreach_get(pixels)
    return pixels.reshape((-1, 4))


def denoise(rgb):
    library = Path(bpy.app.binary_path).parents[1] / "Resources/lib/libOpenImageDenoise.dylib"
    oidn = c.CDLL(str(library))

    def api(name, result, *args):
        fn = getattr(oidn, "oidn" + name)
        fn.restype, fn.argtypes = result, args
        return fn

    ptr, string, size = c.c_void_p, c.c_char_p, c.c_size_t
    device = api("NewDevice", ptr, c.c_int)(1)  # OIDN_DEVICE_TYPE_CPU
    api("SetDeviceInt", None, ptr, string, c.c_int)(device, b"numThreads", scene.render.threads)
    api("CommitDevice", None, ptr)(device)
    lightmap = api("NewFilter", ptr, ptr, string)(device, b"RT")
    api("SetFilterBool", None, ptr, string, c.c_bool)(lightmap, b"hdr", True)
    set_image = api("SetSharedFilterImage", None, ptr, string, ptr, c.c_int,
                    size, size, size, size, size)
    for channel in (b"color", b"output"):
        set_image(lightmap, channel, rgb.ctypes.data, 3, SIZE, SIZE, 0, 0, 0)  # OIDN_FORMAT_FLOAT3
    api("CommitFilter", None, ptr)(lightmap)
    api("ExecuteFilter", None, ptr)(lightmap)
    message = string()
    code = api("GetDeviceError", c.c_int, ptr, c.POINTER(string))(device, c.byref(message))
    error = message.value
    if code:
        raise RuntimeError(f"OpenImageDenoise: {error!r}")
    api("ReleaseFilter", None, ptr)(lightmap)
    api("ReleaseDevice", None, ptr)(device)
    return rgb


ao = bake("AO")[:, :1]
for look in ("dusk", "anime"):
    dusk = look == "dusk"
    background = scene.world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = (.24, .38, .73, 1) if dusk else (.67, .47, .32, 1)
    background.inputs["Strength"].default_value = .34 if dusk else .67
    sun.color, sun.energy = ((.40, .59, 1), .28) if dusk else ((1, .65, .36), 1.32)
    for light in ceiling_lights + vertical_lights:
        light.color, light.energy = ((1, .76, .48), 40 if light in ceiling_lights else 32) if dusk else ((1, .93, .77), 27 if light in ceiling_lights else 19)
    for light in stair_lights:
        light.color, light.energy = ((1, .31, .44), 16) if dusk else ((.23, .71, 1), 24)
    scene.render.bake.use_pass_color = False
    scene.render.bake.use_pass_direct = True
    scene.render.bake.use_pass_indirect = True
    pixels = bake("DIFFUSE")
    rgb = denoise(np.ascontiguousarray(pixels[:, :3])) * (.55 + .45 * np.clip(ao, 0, 1))
    # Keep highlights within the JPEG while preserving the soft light-pool tails.
    pixels[:, :3] = np.clip(rgb * 1.8 / (1 + rgb * .68), 0, 1)
    pixels[:, 3] = 1
    image.pixels.foreach_set(pixels.ravel())
    image.update()
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.quality = 91
    image.save_render(str(OUT / f"exit1-{look}.jpg"), scene=scene)

for mat, node in nodes:
    mat.node_tree.nodes.remove(node)
root = bpy.data.objects.new(ID, None)
scene.collection.objects.link(root)
for obj in [body, *fittings]:
    obj.hide_render = False
    obj.parent = root
    obj.select_set(True)
root.select_set(True)
body.data.uv_layers.active = base
path = OUT / f"{ID}.glb"
bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", use_selection=True)
doc, binary = parse_glb(path.read_bytes())
prims = [p for mesh in doc["meshes"] for p in mesh["primitives"]]
positions = [doc["accessors"][p["attributes"]["POSITION"]] for p in prims]
triangles = sum(doc["accessors"][p["indices"]]["count"] // 3 for p in prims)
doc["nodes"][doc["scenes"][0]["nodes"][0]]["extras"] = {"gteki": {
    "contract": CONTRACT, "id": ID, "family": "entrance", "variant": "exit1", "version": "0.1.0",
    "generator": "tools/blender/build_exit1_look.py", "params": {"allow_below_floor": True},
    "bounds_m": {key: [fn(a[key][i] for a in positions) for i in range(3)] for key, fn in (("min", min), ("max", max))},
    "triangles": triangles, "dimension_basis": "Shinjuku surface layout", "fidelity": "original interpretation",
    "navigation": "render-only", "provenance": "Original procedural Blender art", "license": "CC-BY-4.0",
}}
path.write_bytes(encode_glb(doc, binary))
