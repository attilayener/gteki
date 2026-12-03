#!/usr/bin/env python3
"""Tailor the audited, in-place UAL mannequin (see character-rights-audit.md).

Blender 5.2: -b --factory-startup -t 2 -P build_commuter_style1.py -- \
    --src /path/to/UAL1_Standard.glb --out /path/to/commuter-style1.glb \
    [--proof /path/to/proof-directory]
"""
import argparse
from hashlib import sha256
from math import asin, cos, exp, pi, sin, sqrt
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import bpy
import numpy as np
from mathutils import Vector

SOURCE_HASH = "69591853d817488edaa8fd9bf8fc1d821eaeaf789f8627b3cd23b41c4ed67997"
CLIPS = {"Walk_Loop", "Idle_Loop"}
SCALE = 0.91
PALETTE = {
    "coat": (174, 146, 115), "lapel": (182, 155, 125), "belt": (157, 128, 98),
    "knit": (225, 218, 198), "pants": (57, 57, 58), "shoe": (67, 46, 36),
    "sole": (44, 34, 30), "tote": (58, 47, 42), "strap": (70, 56, 49),
    "hair": (47, 34, 29), "lock": (54, 40, 33), "skin": (233, 179, 154),
}
CHIN, CROWN = 1.565, 1.816
FACE_Z_MIN, FACE_Z_MAX = 1.553, 1.803
FACE_X = 0.109


def clamp(x):
    return min(1, max(0, x))


def atlas():
    pixels = np.ones((512, 512, 4), dtype=np.float32)
    rng = np.random.default_rng(1826)
    for i, (name, color) in enumerate(PALETTE.items()):
        x, y = 272 + (i % 3) * 72, 8 + (i // 3) * 72
        grain = rng.normal(0, 0.85 if name in {"coat", "lapel", "knit", "pants"} else 0.25, (64, 64, 1))
        pixels[y:y + 64, x:x + 64, :3] = (color + grain) / 255
    xx, zz = np.meshgrid(np.linspace(-FACE_X, FACE_X, 256), np.linspace(FACE_Z_MIN, FACE_Z_MAX, 256))
    face = np.broadcast_to(np.array(PALETTE["skin"], dtype=np.float32), (256, 256, 3)).copy()

    def paint(color, opacity):
        nonlocal face
        a = np.clip(opacity, 0, 1)[..., None]
        face = (1 - a) * face + a * np.array(color)

    paint((213, 128, 120), 0.28 * np.exp(-((abs(xx) - .050) / .019) ** 2 - ((zz - 1.644) / .015) ** 2))
    for side in (-1, 1):
        x = xx * side
        dx = (x - .033) / .014
        arch = np.clip(1 - dx ** 2, 0, 1)
        eye = 1.682 + .0025 * dx
        upper = eye + .0051 * arch
        lower = eye - .0033 * arch
        paint((245, 225, 213), np.minimum((zz - lower) / .0013, (upper - zz) / .0012))
        iris = 1 - ((x - .031) / .0051) ** 2 - ((zz - 1.683) / .0052) ** 2
        paint((69, 42, 32), (iris > 0) & (zz < upper) & (zz > lower))
        paint((36, 25, 22), ((x - .031) ** 2 + (zz - 1.683) ** 2 < .0027 ** 2) & (zz < upper))
        paint((250, 233, 221), ((x - .0297) ** 2 + (zz - 1.685) ** 2 < .00135 ** 2) & (zz < upper))
        paint((62, 40, 34), (abs(dx) < 1) * np.exp(-((zz - upper) / .00155) ** 2))
        brow = 1.703 + .005 * (1 - ((x - .034) / .015) ** 2) + .001 * dx
        paint((87, 59, 47), .9 * np.exp(-((zz - brow) / .00185) ** 2) * np.clip((1.15 - abs(dx)) * 3, 0, 1))
        paint((161, 101, 88), .58 * np.exp(-((x - .008) / .0027) ** 2 - ((zz - 1.633) / .0018) ** 2))
    mouth = 1.608 + 7.5 * xx ** 2
    ends = np.clip(1 - (xx / .019) ** 4, 0, 1)
    paint((187, 117, 104), .70 * ends * np.exp(-((zz - mouth + .0014) / .0045) ** 2))
    paint((143, 79, 71), .73 * ends * np.exp(-((zz - mouth) / .0011) ** 2))
    pixels[:256, :256, :3] = face / 255
    # Reload the PNG as a file-backed image for glTF export.
    with TemporaryDirectory() as temp:
        path = str(Path(temp) / "style1-base-colour.png")
        scratch = bpy.data.images.new("Atlas scratch", width=512, height=512)
        scratch.pixels.foreach_set(pixels.ravel())
        scratch.filepath_raw = path
        scratch.file_format = "PNG"
        scratch.save()
        bpy.data.images.remove(scratch)
        image = bpy.data.images.load(path)
        image.pack()
    material = bpy.data.materials.new("Style 1 matte")
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = .86
    shader.inputs["Specular IOR Level"].default_value = .25
    texture = material.node_tree.nodes.new("ShaderNodeTexImage")
    texture.image = image
    material.node_tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    return material


class Garment:
    """Panel lofts share one atlas and one skinned mesh."""

    def __init__(self):
        self.points, self.faces, self.uvs, self.weights = [], [], [], []

    def add(self, points, faces, weight, patch):
        first = len(self.points)
        self.points.extend(points)
        self.faces.extend(tuple(first + i for i in f) for f in faces)
        self.weights.extend(weight(p, i) if callable(weight) else {weight: 1.0} for i, p in enumerate(points))
        self.uvs.extend([patch] * len(faces) if isinstance(patch, str) else patch)

    def loft(self, rings, weight, patch, closed=True, cap=True, flip=False):
        size = len(rings[0])
        faces = [(row * size + i, row * size + (i + 1) % size,
                  (row + 1) * size + (i + 1) % size, (row + 1) * size + i)
                 for row in range(len(rings) - 1) for i in range(size if closed else size - 1)]
        if cap:
            faces.extend([tuple(reversed(range(size))), tuple(range((len(rings) - 1) * size, len(rings) * size))])
        self.add([p for ring in rings for p in ring], [f[::-1] for f in faces] if flip else faces, weight, patch)

    def mesh(self, name, rig, material):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.points, [], self.faces)
        mesh.update()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.parent = rig
        mesh.materials.append(material)
        uv = mesh.uv_layers.new()
        for face, patch in zip(mesh.polygons, self.uvs):
            face.use_smooth = len(face.vertices) <= 4
            for index in face.loop_indices:
                x, y, z = self.points[mesh.loops[index].vertex_index]
                if patch == "face":
                    u = 2 + 251 * clamp(.5 + x / (2 * FACE_X))
                    v = 2 + 251 * clamp((z - FACE_Z_MIN) / (FACE_Z_MAX - FACE_Z_MIN))
                else:
                    i = list(PALETTE).index(patch)
                    x0, y0 = 272 + (i % 3) * 72, 8 + (i // 3) * 72
                    u = x0 + 7 + 50 * ((x + .68 * y + 1) % 1)
                    v = y0 + 7 + 50 * (z / 1.84)
                uv.data[index].uv = (u / 512, v / 512)
        for i, weights in enumerate(self.weights):
            for bone, value in weights.items():
                if value > 1e-5:
                    group = obj.vertex_groups.get(bone) or obj.vertex_groups.new(name=bone)
                    group.add([i], value, "REPLACE")
        modifier = obj.modifiers.new("UAL skin", "ARMATURE")
        modifier.object = rig
        return obj


def ring(x, y, z, rx, ry, n=12, exponent=1):
    return [(x + rx * signed_pow(cos(t), exponent), y + ry * signed_pow(sin(t), exponent), z)
            for t in (2 * pi * j / n for j in range(n))]


def signed_pow(value, power):
    return abs(value) ** power * (1 if value >= 0 else -1)


def joint_blend(value, stops):
    if value <= stops[0][0]:
        return {stops[0][1]: 1}
    for (low, a), (high, b) in zip(stops, stops[1:]):
        if value <= high:
            t = (value - low) / (high - low)
            return {a: 1 - t, b: t}
    return {stops[-1][1]: 1}


SPINE = [(.93, "pelvis"), (1.08, "spine_01"), (1.24, "spine_02"), (1.42, "spine_03")]


def spine_weight(p, _):
    return joint_blend(p[2], SPINE)


def leg_weight(z, side):
    thigh = f"thigh_{side}"
    if z > .88:
        return joint_blend(z, [(.88, thigh), (.98, "pelvis")])
    return joint_blend(z, [(.49, f"calf_{side}"), (.581, thigh)])


def tailor_coat(body, rig, source):
    # Match the trousers' upper-leg deformation. The back panel switches
    # thighs between the legs, and the waist blends into the coat's spine weights.
    def coat_weight(p, _):
        x, _, z = p
        left = clamp(.5 + x / .024)
        weights = {joint: share * weight
                   for side, share in (("l", left), ("r", 1 - left))
                   for joint, weight in leg_weight(z, side).items()
                   if joint != "pelvis"}
        torso = 1 - sum(weights.values())
        weights.update({joint: torso * weight for joint, weight in spine_weight(p, 0).items()})
        return weights

    # Ease over the upper thighs and sample the same skinning transitions.
    profiles = [(.565, .196, .170, .070), (.581, .196, .163, .070), (.64, .198, .151, .064),
                (.74, .197, .151, .052), (.84, .200, .154, .044), (.88, .207, .162, .042),
                (.95, .211, .166, .040), (.98, .205, .162, .039),
                (1.03, .162, .118, .039), (1.13, .166, .119, .046), (1.25, .181, .127, .064),
                (1.37, .202, .129, .082), (1.425, .209, .105, .082),
                (1.46, .158, .089, .066), (1.508, .068, .057, .042)]

    def panel(z, rx, depth, gap, inset=0):
        edge = asin(gap / rx)
        angles = [edge + (2 * pi - 2 * edge) * i / 18 for i in range(19)]
        return [((rx - inset) * sin(t), .010 - (depth - inset) * cos(t), z) for t in angles]

    rings = [panel(*p) for p in profiles]
    body.loft(rings, coat_weight, "coat", closed=False, cap=False)
    body.loft([panel(*profiles[0], inset=.007), rings[0]], coat_weight, "lapel", closed=False, cap=False)
    for side, sign in (("l", 1), ("r", -1)):
        edge = [r[0 if sign == 1 else -1] for r in rings]
        lip = [(x + sign * .007, y + .006, z) for x, y, z in edge]
        body.loft(list(zip(edge, lip)), coat_weight, "lapel", closed=False, cap=False, flip=sign == 1)
        points = [(sign * x, y, z) for x, y, z in
                  ((.049, -.049, 1.505), (.127, -.081, 1.459), (.153, -.089, 1.424),
                   (.095, -.119, 1.402), (.129, -.121, 1.378), (.063, -.139, 1.249),
                   (.041, -.115, 1.052), (.073, -.123, 1.283), (.085, -.122, 1.361))]
        faces = [(0, 1, 2, 3), (0, 3, 8), (3, 4, 8), (4, 5, 7, 8), (5, 6, 7)]
        body.add(points, [f[::-1] for f in faces] if sign > 0 else faces, spine_weight, "lapel")
        # The source T-pose puts the wrists at shoulder height. Preserve the
        # source hand weights and original elbow pivot under the sleeve.
        bones = rig.data.bones
        shoulder, elbow, wrist = (bones[f"{name}_{side}"].head_local for name in ("upperarm", "lowerarm", "hand"))
        axis = (wrist - shoulder).normalized()
        sleeve_rows = [(-.047, .065, .069), (.075, .072, .075), (.21, .056, .060),
                       (.265, .055, .059), (.31, .051, .055), (.43, .042, .048),
                       (.516, .038, .043), (.549, .034, .039)]
        sleeve = [[(shoulder.x + axis.x * d, shoulder.y + ry * cos(t), shoulder.z + rz * sin(t))
                   for t in (2 * pi * j / 12 for j in range(12))] for d, ry, rz in sleeve_rows]

        def arm_weight(p, _):
            return joint_blend((p[0] - shoulder.x) * sign, [(0, f"upperarm_{side}"),
                               (.22, f"upperarm_{side}"), ((elbow - shoulder).length + .056, f"lowerarm_{side}")])

        body.loft(sleeve, arm_weight, "coat", flip=sign < 0)
        cuff = [[(x, shoulder.y + (y - shoulder.y) * 1.045, shoulder.z + (z - shoulder.z) * 1.045)
                 for x, y, z in r] for r in sleeve[-2:]]
        body.loft(cuff, arm_weight, "lapel", cap=False, flip=sign < 0)
        source_hand(body, source, side)

    # Waist belt fastened behind the coat, with the opening left loose.
    belt = []
    for z in (1.010, 1.045):
        belt.append(panel(z, .168, .125, .042))
    body.loft(belt, spine_weight, "belt", closed=False, cap=False)


def source_hand(body, source, side):
    sign = 1 if side == "l" else -1
    mesh = source.data
    # Keep the actual UAL hand, including thumb and knuckle assignments.
    faces = [p.vertices[:] for p in mesh.polygons if all(mesh.vertices[v].co.x * sign > .727 for v in p.vertices)]
    used = sorted({v for f in faces for v in f})
    new_index = {v: i for i, v in enumerate(used)}
    groups = {g.index: g.name for g in source.vertex_groups}
    wrist = Vector((.739 * sign, .065, 1.441))
    points = [wrist + (mesh.vertices[v].co - wrist) * .78 for v in used]
    weights = [{groups[g.group]: g.weight for g in mesh.vertices[v].groups if g.weight > 0} for v in used]
    body.add(points, [tuple(new_index[v] for v in f) for f in faces], lambda p, i: weights[i], "skin")


def base_clothes(body):
    body.loft([ring(0, .005, z, rx, ry) for z, rx, ry in
               ((.94, .148, .101), (1.09, .146, .103), (1.32, .160, .107),
                (1.437, .144, .099), (1.496, .060, .060), (1.510, .053, .054))], spine_weight, "knit")
    body.loft([ring(0, -.009, z, r, r) for z, r in
               ((1.436, .049), (1.49, .047), (1.53, .048), (1.58, .049))], "neck_01", "skin")
    for side, sign in (("l", 1), ("r", -1)):
        x = .089 * sign
        pants = [(x, y, z, rx, rz) for z, y, rx, rz in
                 ((.122, .028, .046, .045), (.19, .021, .052, .050), (.36, .005, .058, .060),
                  (.492, .001, .062, .064), (.532, .000, .065, .067), (.58, -.002, .069, .072),
                  (.72, .008, .075, .083), (.88, .020, .080, .090), (.956, .027, .084, .086))]
        body.loft([ring(*r, n=10, exponent=.84) for r in pants],
                  lambda p, _: leg_weight(p[2], side), "pants")
        body.loft([ring(x, .026, z, .034, .035, n=10) for z in (.055, .101, .146)], f"foot_{side}", "skin")
        shoe = [(0.006, -.057, .052, .116), (.014, -.060, .057, .125), (.029, -.060, .058, .123),
                (.049, -.060, .056, .122), (.062, -.032, .053, .096), (.084, .007, .044, .064),
                (.097, .020, .035, .041)]
        rings = [ring(x, y, z, rx, ry, exponent=.79) for z, y, rx, ry in shoe]

        def shoe_weight(p, _):
            return joint_blend(p[1], [(-.145, f"ball_{side}"), (-.094, f"foot_{side}")])

        body.loft(rings[:3], shoe_weight, "sole")
        body.loft(rings[2:], shoe_weight, "shoe")
        body.add([(x - .042, -.077, .063), (x, -.080, .076), (x + .042, -.077, .063),
                  (x - .045, -.059, .068), (x, -.059, .081), (x + .045, -.059, .068)],
                 [(0, 1, 4, 3), (1, 2, 5, 4)], shoe_weight, "sole")


def head(body):
    # The front of the egg is flatter across the eyes and fuller at the nose.
    # Actual profile relief provides the nose and muzzle in the side view.
    zs = [1.567, 1.575, 1.585, 1.596, 1.607, 1.617, 1.630, 1.640, 1.650,
          1.663, 1.679, 1.690, 1.706, 1.721, 1.746, 1.772, 1.791, 1.801]
    angles = [pi * j / 14 for j in range(-14, 14)]
    rings = []
    for z in zs:
        q = (z - 1.688) / .124
        radius = sqrt(max(.009, 1 - q ** 2))
        for t in angles:
            front = cos(t)
            x = .091 * radius * signed_pow(sin(t), .86)
            y = .001 - .091 * radius * signed_pow(front, .69 if front > 0 else 1)
            if front > 0:
                nose = .020 * exp(-((x / .015) ** 2 + ((z - 1.638) / .012) ** 2))
                bridge = .010 * exp(-((x / .011) ** 2 + ((z - 1.658) / .024) ** 2))
                muzzle = .006 * exp(-((x / .029) ** 2 + ((z - 1.609) / .014) ** 2))
                socket = .005 * exp(-(((abs(x) - .034) / .019) ** 2 + ((z - 1.683) / .011) ** 2))
                y -= nose + bridge + muzzle - socket
            if t == angles[0]:
                rings.append([])
            rings[-1].append((x, y, z))
    n = len(angles)
    faces, patches = [], []
    for i in range(len(rings) - 1):
        for j, angle in enumerate(angles):
            k = (j + 1) % n
            faces.append((i*n + j, i*n + k, (i+1)*n + k, (i+1)*n + j))
            patches.append("face" if cos(angle + pi / n) > 0 else "skin")
    faces.append(tuple(reversed(range(n))))
    patches.append("skin")
    body.add([p for row in rings for p in row], faces, "Head", patches)
    for sign in (-1, 1):
        body.loft([ring(sign * .083, .001, z, rx, ry, n=8) for z, rx, ry in
                   ((1.630, .005, .008), (1.648, .012, .012), (1.676, .010, .011), (1.688, .004, .006))],
                  "Head", "skin")

    # Side-parted bob. The two strands split at the crown and curve inward at
    # the tips. The rear is one continuous surface with shallow clump relief.
    hair_rows = [(1.535, .083, .078, .97), (1.545, .100, .092, 1.11), (1.566, .105, .098, 1.12),
                 (1.604, .104, .100, 1.10), (1.645, .102, .102, 1.08), (1.689, .100, .101, 1.01),
                 (1.720, .098, .099, .79), (1.743, .091, .093, .51), (1.769, .076, .082, .10),
                 (1.790, .058, .065, .034), (1.808, .032, .039, .10), (CROWN, .007, .015, .05)]
    bob = []
    for i, (z, rx, ry, opening) in enumerate(hair_rows):
        row = []
        for j in range(23):
            t = opening + (2 * pi - 2 * opening) * j / 22
            wave = cos(t * 10 + i * .25) * .0019
            root = .017 * (i / 11) ** 3
            row.append((root + (rx + wave) * sin(t), .002 - (ry + wave) * cos(t),
                        z + (.003 * cos(t * 7) if i < 3 else 0)))
        bob.append(row)
    body.loft(bob, "Head", "hair", closed=False, cap=False)
    for j in (0, -1):
        edge = [r[j] for r in bob]
        inside = [(x * .90, y + .012, z - .003) for x, y, z in edge]
        body.loft(list(zip(edge, inside)), "Head", "lock", closed=False, cap=False, flip=j == 0)
    body.loft([[(x * .88, y * .82, z + .006) for x, y, z in bob[0]], bob[0]],
              "Head", "hair", closed=False, cap=False)
    body.add(bob[-1], [tuple(range(len(bob[-1])))], "Head", "hair")


def tote():
    bag = Garment()
    # Rigid, aft of the arm's neutral swing and fitted to the left shoulder.
    bag.loft([ring(x, y, z, rx, ry, n=12, exponent=.42) for z, x, y, rx, ry in
              ((.897, .228, .058, .047, .100), (.920, .234, .065, .059, .119),
               (1.120, .230, .072, .057, .103), (1.158, .228, .068, .047, .095))],
             "spine_03", "tote")
    path = [(.229, -.022, 1.15), (.211, -.067, 1.27), (.191, -.060, 1.39),
            (.177, -.029, 1.473), (.178, .035, 1.489), (.197, .086, 1.454),
            (.208, .125, 1.355), (.231, .157, 1.15)]
    bag.loft([[(x - .013, y, z), (x + .013, y, z)] for x, y, z in path],
             "spine_03", "strap", closed=False, cap=False)
    return bag


def meet_triangle_budget(obj):
    # Preserve the fitted panels while collapsing the dense source fingers.
    bpy.context.view_layer.objects.active = obj
    hands = obj.vertex_groups.new(name="Finger reduction")
    hands.add([v.index for v in obj.data.vertices if abs(v.co.x) > .73], 1, "REPLACE")
    modifier = obj.modifiers.new("Triangle budget", "DECIMATE")
    modifier.vertex_group = hands.name
    modifier.vertex_group_factor = .15
    modifier.ratio = 3800 / sum(len(p.vertices) - 2 for p in obj.data.polygons)
    bpy.ops.object.modifier_move_up(modifier=modifier.name)
    bpy.ops.object.modifier_apply(modifier=modifier.name)
    obj.vertex_groups.remove(obj.vertex_groups["Finger reduction"])
    obj.data.validate(verbose=True)


def frame_camera(camera, target, angle, distance, height):
    camera.location = (sin(angle) * distance, -cos(angle) * distance, height)
    camera.rotation_euler = (Vector(target) - camera.location).to_track_quat("-Z", "Y").to_euler()


def pose(rig, clip):
    animation = rig.animation_data
    strip = animation.nla_tracks[clip].strips[0]
    animation.use_nla = False
    animation.action = strip.action
    animation.action_slot = strip.action_slot
    rig.data.pose_position = "POSE"


def proof(directory, glb, walk_render):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(glb))
    rig = next(o for o in bpy.context.scene.objects if o.type == "ARMATURE")
    directory.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 5
    scene.cycles.use_denoising = True
    scene.render.use_persistent_data = True
    scene.render.threads_mode = "FIXED"
    scene.render.threads = 2
    scene.world = bpy.data.worlds.new("Neutral studio")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (.25, .25, .25, 1)
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = .45
    for position, power, size in [((-2, -3, 4), 290, 4), ((2, -1, 3), 140, 3), ((0, 2, 3), 160, 3)]:
        light = bpy.data.lights.new("Softbox", "AREA")
        light.energy, light.shape, light.size = power, "DISK", size
        obj = bpy.data.objects.new("Softbox", light)
        scene.collection.objects.link(obj)
        obj.location = position
        obj.rotation_euler = (Vector((0, 0, .85)) - obj.location).to_track_quat("-Z", "Y").to_euler()
    bpy.ops.mesh.primitive_plane_add(size=200)
    floor = bpy.data.materials.new("Studio floor")
    floor.diffuse_color = (.38, .35, .32, 1)
    bpy.context.object.data.materials.append(floor)
    lens = bpy.data.cameras.new("Proof")
    camera = bpy.data.objects.new("Proof", lens)
    scene.collection.objects.link(camera)
    scene.camera = camera
    lens.type, lens.ortho_scale = "ORTHO", 1.95
    scene.render.image_settings.file_format = "PNG"
    scene.render.resolution_x, scene.render.resolution_y = 360, 480
    pose(rig, "Idle_Loop")
    scene.frame_set(10)
    for name, angle in [("front", 0), ("three-quarter", pi / 4), ("side", pi / 2), ("back", pi)]:
        frame_camera(camera, (0, 0, .84), angle, 3, 1.08)
        scene.render.filepath = str(directory / f"turntable-{name}.png")
        bpy.ops.render.render(write_still=True)

    if not walk_render:
        return
    proxy = bpy.data.materials.new("Cat proxy")
    proxy.diffuse_color = (.17, .23, .27, 1)
    for location, scale in [((.10, .47, .213), (.132, .224, .158)),
                            ((.10, .27, .310), (.105, .098, .096)),
                            ((.041, .262, .391), (.032, .038, .059)),
                            ((.159, .262, .391), (.032, .038, .059)),
                            ((.040, .32, .086), (.035, .053, .086)),
                            ((.160, .32, .086), (.035, .053, .086)),
                            ((.040, .59, .086), (.038, .054, .086)),
                            ((.160, .59, .086), (.038, .054, .086)),
                            ((.15, .67, .209), (.05, .125, .039))]:
        bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, location=location)
        bpy.context.object.scale = scale
        bpy.context.object.data.materials.append(proxy)
    pose(rig, "Walk_Loop")
    scene.render.resolution_x, scene.render.resolution_y = 300, 300
    lens.ortho_scale = 2.05
    frame_camera(camera, (0, .15, .84), pi * .39, 3, .98)
    for frame in range(1, 33, 2):
        scene.frame_set(frame)
        scene.render.filepath = str(directory / f"walk-{frame:02}.png")
        bpy.ops.render.render(write_still=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--src", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--proof", type=Path)
    parser.add_argument("--walk-render", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if sha256(args.src.read_bytes()).hexdigest() != SOURCE_HASH:
        raise ValueError("Expected the audited Unreal-Godot/UAL1_Standard.glb")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(args.src))
    rig = next(o for o in bpy.context.scene.objects if o.type == "ARMATURE")
    source = bpy.data.objects["Mannequin"]
    tracks = rig.animation_data.nla_tracks
    for track in list(tracks):
        if track.name not in CLIPS:
            tracks.remove(track)
    material = atlas()
    body = Garment()
    tailor_coat(body, rig, source)
    base_clothes(body)
    head(body)
    body = body.mesh("Commuter", rig, material)
    bag = tote().mesh("Rigid shoulder tote", rig, material)
    bpy.data.objects.remove(source, do_unlink=True)
    meet_triangle_budget(body)
    rig.scale = (SCALE,) * 3
    bpy.ops.object.select_all(action="DESELECT")
    for obj in (rig, body, bag):
        obj.select_set(True)
    bpy.context.view_layer.objects.active = rig
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(args.out), use_selection=True, export_format="GLB",
                              export_animation_mode="NLA_TRACKS")
    triangles = sum(len(p.vertices) - 2 for obj in (body, bag) for p in obj.data.polygons)
    print(f"Style 1: {CROWN * SCALE:.3f} m, {CROWN / (CROWN - CHIN):.2f} heads, {triangles} triangles, "
          "2 primitives, one 512x512 base colour", flush=True)
    if args.proof:
        proof(args.proof, args.out, args.walk_render)


if __name__ == "__main__":
    main()
