"""Build the render-only Exit 1 and long escalator kits with UV1 Cycles lightmaps."""
import ctypes as c
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from validate_glb import CONTRACT, encode_glb, parse_glb
from bundle_kit import Builder

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "stations/shinjuku/gteki/assets/look"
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
    mat = bpy.data.materials.new(name)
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


def beam(name, a, b, section, mat, bevel=.006, receiver=False):
    a, b = Vector(a), Vector(b)
    obj = box(name, (a + b) / 2, (*section, (b - a).length), mat, bevel, receiver)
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


# Glass is transparent to the bake. The actual strip positions drive direct
# light and bounce via area emitters, with a world and directional sky source.
def area(name, p, target, width, height):
    light = bpy.data.lights.new(name, "AREA")
    light.shape, light.size, light.size_y = "RECTANGLE", width, height
    obj = bpy.data.objects.new(name, light)
    scene.collection.objects.link(obj)
    obj.location, obj.rotation_euler = p, (Vector(target) - Vector(p)).to_track_quat("-Z", "Y").to_euler()
    return light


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


def write_exit_preview(doc, binary, path):
    # The preview uses the procedural stair flight, so ship only the visible part of the kit.
    omitted = {"gteki_exit1_tread", "gteki_exit1_nosing"}
    root_index = doc["scenes"][0]["nodes"][0]
    root = doc["nodes"][root_index]
    children, primitives = [], []
    for index in root["children"]:
        mesh = doc["meshes"][doc["nodes"][index]["mesh"]]
        mesh["primitives"] = [p for p in mesh["primitives"] if doc["materials"][p["material"]]["name"] not in omitted]
        if mesh["primitives"]:
            children.append(index)
            primitives.extend(mesh["primitives"])
    root["children"] = children
    root["name"] = path.stem
    meta = root["extras"]["gteki"]
    meta["id"] = path.stem
    meta["variant"] = "exit1-preview"
    meta["triangles"] = sum(doc["accessors"][p["indices"]]["count"] // 3 for p in primitives)
    positions = [doc["accessors"][p["attributes"]["POSITION"]] for p in primitives]
    meta["bounds_m"] = {key: [fn(a[key][i] for a in positions) for i in range(3)] for key, fn in (("min", min), ("max", max))}
    builder = Builder()
    builder.doc["scenes"][0]["nodes"] = [builder.copy_asset(doc, binary, root_index)]
    path.write_bytes(builder.encode())


def output(label, family, asset_id, prefix, apply_lighting):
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
    fittings = [join("VIS_" + name.removeprefix(prefix), objects) for name, objects in groups.items()]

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
        if any(term in obj.name for term in ("glass", "led")):
            obj.hide_render = True


    def bake(kind):
        bpy.ops.object.bake(type=kind, uv_layer="Lightmap", margin=8)
        pixels = np.empty(SIZE * SIZE * 4, dtype=np.float32)
        image.pixels.foreach_get(pixels)
        return pixels.reshape((-1, 4))


    ao = bake("AO")[:, :1]
    for look in ("dusk", "anime"):
        apply_lighting(look)
        scene.render.bake.use_pass_color = False
        scene.render.bake.use_pass_direct = True
        scene.render.bake.use_pass_indirect = True
        pixels = bake("DIFFUSE")
        rgb = denoise(np.ascontiguousarray(pixels[:, :3])) * (.55 + .45 * np.clip(ao, 0, 1))
        # Keep highlights within the lightmap while preserving the soft light-pool tails.
        pixels[:, :3] = np.clip(rgb * 1.8 / (1 + rgb * .68), 0, 1)
        pixels[:, 3] = 1
        image.pixels.foreach_set(pixels.ravel())
        image.update()
        scene.render.image_settings.file_format = "WEBP"
        scene.render.image_settings.color_mode = "RGB"
        scene.render.image_settings.quality = 87
        image.save_render(str(OUT / f"{label}-{look}.webp"), scene=scene)

    for mat, node in nodes:
        mat.node_tree.nodes.remove(node)
    root = bpy.data.objects.new(asset_id, None)
    scene.collection.objects.link(root)
    for obj in [body, *fittings]:
        obj.hide_render = False
        obj.parent = root
        obj.select_set(True)
    root.select_set(True)
    body.data.uv_layers.active = base
    path = OUT / f"{asset_id}.glb"
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", use_selection=True)
    doc, binary = parse_glb(path.read_bytes())
    prims = [p for mesh in doc["meshes"] for p in mesh["primitives"]]
    positions = [doc["accessors"][p["attributes"]["POSITION"]] for p in prims]
    triangles = sum(doc["accessors"][p["indices"]]["count"] // 3 for p in prims)
    doc["nodes"][doc["scenes"][0]["nodes"][0]]["extras"] = {"gteki": {
        "contract": CONTRACT, "id": asset_id, "family": family, "variant": label, "version": "0.1.0",
        "generator": "tools/blender/build_exit1_look.py", "params": {"allow_below_floor": True},
        "bounds_m": {key: [fn(a[key][i] for a in positions) for i in range(3)] for key, fn in (("min", min), ("max", max))},
        "triangles": triangles, "dimension_basis": "Shinjuku station layout", "fidelity": "original interpretation",
        "navigation": "render-only", "provenance": "Original procedural Blender art", "license": "CC-BY-4.0",
    }}
    path.write_bytes(encode_glb(doc, binary))
    if label == "exit1":
        write_exit_preview(doc, binary, OUT / f"{asset_id}_preview.glb")


stone = material("gteki_exit1_landing", (.30, .32, .34), .38, .12)
ceramic = material("gteki_exit1_porcelain", (.23, .25, .27), .57)
stairs = material("gteki_exit1_tread", (.24, .25, .27), .64)
rear = material("gteki_exit1_enamel", (.085, .105, .13), .48, .18)
frame = material("gteki_exit1_steel", (.12, .155, .19), .30, .62)
lip = material("gteki_exit1_trim", (.22, .28, .32), .32, .52)
rubber = material("gteki_exit1_nosing", (.047, .057, .067), .72)
glass = material("gteki_exit1_glass", (.29, .51, .59), .19, 0, .12)
sign = material("gteki_exit1_sign", (.019, .027, .043), .51)
white = material("gteki_exit1_led", (1, .83, .58), .32, emission=1.2)
accent = material("gteki_exit1_stair_led", (1, .40, .48), .32, emission=1.1)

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
    beam("Side guard cap", (x, mouth, 1.028), (x, approach, 1.028), (.026, .037), lip)
    beam("Stair mouth guard cap", (side*.70, mouth, 1.028), (x, mouth, 1.028), (.026, .037), lip)
    for y in (mouth, approach):
        box("Guard post", (x, y, .532), (.043, .044, 1.064), frame, .007)
        box("Guard base shoe", (x, y, .022), (.11, .11, .044), lip, .009)
    box("Mouth post", (side*.70, mouth, .52), (.035, .038, 1.04), frame, .006)
    panel("Landing side guard glass", [(x, mouth, .09), (x, approach, .09),
          (x, approach, 1.021), (x, mouth, 1.021)], glass)
    panel("Stair mouth guard glass", [(side*.70, mouth, .09), (x, mouth, .09),
          (x, mouth, 1.021), (side*.70, mouth, 1.021)], glass)

beam("Front guard cap", (-1.3, approach, 1.028), (1.3, approach, 1.028), (.021, .026), lip)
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
for x in (-.93, .93):
    box("Enamel panel joint", (x, -end+.145, 1.51), (.010, .012, 2.60), frame, .002)
box("Illuminated wayfinding case", (0, -end+.202, 2.23), (1.89, .125, .43), sign, .032)
box("Street fascia", (0, end, 2.89), (3.53, .092, .20), frame, .015)

ceiling_lights = [area("Ceiling strip", (0, y, 2.96), (0, y, 0), 3.32, .06) for y in (-1.66, -.24, 1.18, 2.60)]
wall_lights = []
for side in (-1, 1):
    for x0, z0, x1, z1 in ((1.58, 2.73, 1.28, 1.98), (1.15, 1.84, .68, .36)):
        a, b = (side*x0, -end+.173, z0), (side*x1, -end+.173, z1)
        beam("Wall light channel", a, b, (.088, .047), frame)
        a, b = (a[0], a[1]+.026, a[2]), (b[0], b[1]+.026, b[2])
        beam("Wall strip diffuser", a, b, (.062, .018), white, .003)
        x, z = (a[0]+b[0])/2, (z0+z1)/2
        wall_lights.append(area("Wall strip", (x, -end+.23, z),
                                (x*.35, 0, z), .062, math.hypot(x1-x0, z1-z0)))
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

def exit_lighting(look):
    dusk = look == "dusk"
    background = scene.world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = (.24, .38, .73, 1) if dusk else (.67, .47, .32, 1)
    background.inputs["Strength"].default_value = .34 if dusk else .67
    sun.color, sun.energy = ((.40, .59, 1), .28) if dusk else ((1, .65, .36), 1.32)
    for light in ceiling_lights:
        light.color, light.energy = ((1, .76, .48), 40) if dusk else ((1, .93, .77), 27)
    for light in wall_lights:
        light.color, light.energy = ((1, .76, .48), 16) if dusk else ((1, .93, .77), 9.5)
    for light in stair_lights:
        light.color, light.energy = ((1, .31, .44), 16) if dusk else ((.23, .71, 1), 24)


output("exit1", "entrance", "gteki_shinjuku_exit1", "gteki_exit1_", exit_lighting)

# B3–B6 bank. +Y climbs from the lower landing, at the drawn 1.25 m clear width.
# The runtime fits the same authored module to each of the three plan runs.
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
groups.clear()
receivers.clear()
length, rise, across = 35.55, 19.13, .705
steel = material("gteki_escalator_skirt", (.32, .37, .40), .37, .38)
shoe = material("gteki_escalator_newel", (.08, .12, .16), .61, .24)
frame = material("gteki_escalator_frame", (.12, .18, .21), .36, .47)
rubber = material("gteki_escalator_rubber", (.015, .018, .022), .65)
glass = material("gteki_escalator_glass", (.35, .56, .61), .19, 0, .11)
upper = material("gteki_escalator_warm_led", (1, .71, .42), .35, emission=1.1)
lower = material("gteki_escalator_cool_led", (.47, .76, 1), .35, emission=1.1)


def incline(y):
    return y / length * rise


def handrail(x):
    # Handrail returns gently into the machined shoes at both landings.
    points = []
    for i in range(9):
        angle = math.pi * i / 8
        y = .215 - .205 * math.sin(angle)
        points.append((x, y, incline(y) + .785 - .205 * math.cos(angle)))
    for i in reversed(range(9)):
        angle = math.pi * i / 8
        y = length - (.215 - .205 * math.sin(angle))
        points.append((x, y, incline(y) + .785 - .205 * math.cos(angle)))
    curve = bpy.data.curves.new("Extruded rubber", "CURVE")
    curve.dimensions, curve.bevel_depth, curve.bevel_resolution = "3D", .037, 3
    curve.use_fill_caps = True
    spline = curve.splines.new("POLY")
    spline.points.add(len(points)-1)
    for point, xyz in zip(spline.points, points):
        point.co = (*xyz, 1)
    obj = bpy.data.objects.new("Continuous black handrail", curve)
    scene.collection.objects.link(obj)
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target="MESH")
    part(bpy.context.object, rubber)


shaft_lamps = []
for side in (-1, 1):
    x = across * side
    beam("Brushed stainless skirt", (x, .03, .12), (x, length-.03, incline(length-.03)+.12),
         (.103, .36), steel, .013, True)
    beam("Glass shoe lower rim", (x, .21, incline(.21)+.29), (x, length-.21, incline(length-.21)+.29),
         (.116, .046), frame)
    beam("Glass upper rim", (x, .23, incline(.23)+.914), (x, length-.23, incline(length-.23)+.914),
         (.040, .028), frame)
    for i in range(12):
        a = .23 + (length-.46)*i/12
        b = .23 + (length-.46)*(i+1)/12
        panel("Clear balustrade", [(x,a+.004,incline(a)+.29), (x,b-.004,incline(b)+.29),
              (x,b-.004,incline(b)+.924), (x,a+.004,incline(a)+.924)], glass)
        if i:
            beam("Slim glazing splice", (x,a,incline(a)+.28), (x,a,incline(a)+.922), (.023,.022), frame)
    for y in (.17, length-.17):
        box("Formed newel", (x,y,incline(y)+.47), (.145,.32,.49), shoe, .074, True)
    handrail(x)
    for i in range(12):
        y = (i+.5)*length/12
        a, b = y-1.09, y+1.09
        xx = x - side*.053
        diffuser = lower if i < 6 else upper
        beam("Recessed skirt diffuser", (xx,a,incline(a)+.24), (xx,b,incline(b)+.24),
             (.010, .029), diffuser, .003)
        lamp = area("Skirt strip bounce", (xx-side*.018,y,incline(y)+.225),
                    (0,y,incline(y)-.2), 2.0, .04)
        shaft_lamps.append((lamp, y / length))
for i in range(10):
    y = (i+.5)*length/10
    shaft_lamps.append((area("Shaft ceiling bounce", (0,y,incline(y)+2.8),
                             (0,y,incline(y)), 2.7, .52), y/length))


def shaft_lighting(look):
    dusk = look == "dusk"
    background = scene.world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = (.26, .37, .56, 1)
    background.inputs["Strength"].default_value = .18
    cold = (.38, .62, 1) if dusk else (.23, .74, 1)
    warm = (1, .62, .32) if dusk else (1, .77, .41)
    for lamp, t in shaft_lamps:
        lamp.color = tuple(a * (1-t) + b*t for a, b in zip(cold, warm))
        lamp.energy = 42 if lamp.name.startswith("Shaft ceiling") else 7


output("escalator", "escalator", "gteki_shinjuku_escalator", "gteki_escalator_", shaft_lighting)

# Platform doors use a fixed metre-wide span and a 1.16 m moving leaf.
# Their directions and spacing come from the existing track spline.
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
groups.clear()
receivers.clear()
for kind, x, width, datum in (("fixed", 0, 1, 0), ("leaf", 3, 1.16, -.62)):
    enamel = material(f"gteki_platform_{kind}_enamel", (.31, .36, .40), .43, .14)
    trim = material(f"gteki_platform_{kind}_frame", (.12, .165, .19), .31, .42)
    glass = material(f"gteki_platform_{kind}_glass", (.39, .58, .63), .19, 0, .18)
    accent = material(f"gteki_platform_{kind}_accent", (.39, .081, .18), .39, .25)
    depth = .146 if kind == "fixed" else .062
    box("Pressed enamel sill", (x, 0, datum+.254), (width-.012, depth, .532), enamel, .01, True)
    box("Shadow joint", (x, 0, datum+.041), (width-.004, depth+.006, .102), trim, .008)
    box("Train line enamel trim", (x, 0, datum+.487), (width-.011, depth+.007, .045), accent, .005)
    box("Lower glazing track", (x, 0, datum+.527), (width-.003, depth+.009, .041), trim, .007)
    box("Rounded hand cap", (x, 0, datum+1.235), (width-.001, depth+.018, .053), trim, .011)
    for side in (-1, 1):
        box("Machined stile", (x+side*(width/2-.017), 0, datum+.88), (.032, depth, .722), trim, .006)
    a, b = x-width/2+.023, x+width/2-.023
    panel("Safety glazing", [(a,0,datum+.527), (b,0,datum+.527), (b,0,datum+1.226), (a,0,datum+1.226)], glass)

plinth = material("gteki_platform_plinth", (.125, .15, .18), .44, .21)
box("Recessed architectural skirting", (6, 0, .082), (1.002, .046, .194), plinth, .012, True)
platform_lamps = [
    area("Strip bounce", (x, -.8, 2.50), (x, 0, -.25), 1.1, .18) for x in (0, 3, 6)
]


def platform_lighting(look):
    background = scene.world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = (.34, .46, .63, 1)
    background.inputs["Strength"].default_value = .30
    for lamp in platform_lamps:
        lamp.color = (.74, .85, 1) if look == "dusk" else (.57, .91, 1)
        lamp.energy = 22


output("platform", "platform_edge", "gteki_shinjuku_platform", "gteki_platform_", platform_lighting)
