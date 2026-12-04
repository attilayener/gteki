#!/usr/bin/env python3
"""Tailor the audited, in-place UAL mannequin (see character-rights-audit.md).

Blender 5.2: -b --factory-startup -t 2 -P build_commuter_style1.py -- \
    --src /path/to/UAL1_Standard.glb --walk-bvh /path/to/Neutral_FW.bvh \
    --out /path/to/commuter-style1.glb \
    [--proof /path/to/proof-directory] [--walk-render]
"""
import argparse
from hashlib import sha256
import json
from math import asin, atan2, cos, exp, pi, sin, sqrt
from pathlib import Path
from statistics import median
import struct
import sys
from tempfile import TemporaryDirectory

import bpy
import numpy as np
from bpy_extras.anim_utils import action_get_channelbag_for_slot
from mathutils import Matrix, Quaternion, Vector

SOURCE_HASH = "69591853d817488edaa8fd9bf8fc1d821eaeaf789f8627b3cd23b41c4ed67997"
WALK_SOURCE_HASH = "2f28800baa299547c42c257d1c926172542a1e69b46a3d3e6aa0aded0e9b40f6"
CLIPS = {"Walk_Loop", "Idle_Loop"}
SCALE = 0.91
WALK_SPEED_MPS = .975
WALK_SAMPLE_SECONDS = .016667 / 1.235
PALETTE = {
    "coat": (174, 146, 115), "lapel": (184, 156, 125),
    "knit": (225, 218, 198), "pants": (57, 57, 58), "shoe": (67, 46, 36),
    "sole": (44, 34, 30), "tote": (58, 47, 42), "strap": (70, 56, 49),
    "hair": (47, 34, 29), "lock": (54, 40, 33), "skin": (233, 179, 154),
}
CHIN, CROWN = 1.565, 1.819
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

    paint((215, 132, 120), .39 * np.exp(-((abs(xx) - .054) / .024) ** 2 - ((zz - 1.649) / .016) ** 2))
    paint((169, 102, 87), .25 * np.exp(-(xx / .019) ** 2 - ((zz - 1.629) / .007) ** 2))
    paint((173, 108, 92), .26 * np.exp(-((zz - 1.579 - 5 * xx ** 2) / .011) ** 2))
    for side in (-1, 1):
        x = xx * side
        dx = (x - .040) / .016
        arch = np.clip(1 - dx ** 2, 0, 1)
        eye = 1.680 + .0014 * dx
        upper = eye + .0067 * arch
        lower = eye - .0046 * arch
        eye_opening = np.minimum((zz - lower) / .0014, (upper - zz) / .0012)
        paint((175, 115, 102), .24 * np.exp(-((x - .040) / .026) ** 2 - ((zz - 1.689) / .014) ** 2))
        paint((177, 109, 89), .40 * np.exp(-((zz - upper - .002) / .004) ** 2) * arch)
        paint((252, 230, 217), eye_opening)
        iris = ((x - .039) / .0065) ** 2 + ((zz - 1.682) / .0066) ** 2
        paint((62, 39, 31), np.minimum((1 - iris) * 2, eye_opening))
        paint((31, 21, 18), np.minimum(1.6 - iris * 5, eye_opening))
        paint((254, 237, 222), ((x - .0375) ** 2 + (zz - 1.685) ** 2 < .00155 ** 2) & (zz < upper))
        paint((65, 38, 28), .95 * np.exp(-((zz - upper) / .00235) ** 2) * np.clip((1.05 - abs(dx)) * 5, 0, 1))
        brow = 1.705 + .0057 * arch - .001 * dx
        paint((81, 53, 41), .95 * np.exp(-((zz - brow) / .00225) ** 2) * np.clip((1.12 - abs(dx)) * 3.5, 0, 1))
        paint((159, 100, 87), .53 * np.exp(-((x - .009) / .003) ** 2 - ((zz - 1.632) / .0021) ** 2))
    mouth = 1.610 + 5.0 * xx ** 2 - .0010 * np.exp(-(xx / .005) ** 2)
    ends = np.clip(1 - (xx / .027) ** 4, 0, 1)
    paint((190, 111, 98), .70 * ends * np.exp(-((zz - mouth + .0013) / .0049) ** 2))
    paint((128, 72, 61), .65 * ends * np.exp(-((zz - mouth) / .0017) ** 2))
    paint((240, 163, 143), .45 * np.exp(-(xx / .014) ** 2 - ((zz - mouth + .0047) / .0020) ** 2))
    pixels[:256, :256, :3] = face / 255
    angle, height = np.meshgrid(np.linspace(0, 2 * pi, 216), np.linspace(0, 1, 200))
    sweep = angle + .12 * np.sin(angle * 3 + height * 3) + .11 * height
    strands = 4.2 * np.cos(11 * sweep) + 1.8 * np.cos(37 * sweep)
    nape = -6 * np.exp(-((height - .09 - .035 * np.cos(angle * 5)) / .06) ** 2)
    pixels[304:504, 272:488, :3] = (np.array(PALETTE["hair"]) + (strands + nape)[..., None]) / 255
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
    shader.inputs["Specular IOR Level"].default_value = .08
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
                elif patch == "bob":
                    u = 274 + 211 * ((atan2(x, .003 - y) % (2 * pi)) / (2 * pi))
                    v = 306 + 195 * clamp((z - 1.500) / (CROWN - 1.500))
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


def tailor_coat(body, rig):
    # Share the back panel across both thighs and ease the hem
    # toward thigh motion so a bending knee does not pull one hem corner down.
    def coat_weight(p, _):
        x, _, z = p
        left = clamp(.5 + x / .120)
        left = left * left * (3 - 2 * left)
        weights = {joint: share * weight
                   for side, share in (("l", left), ("r", 1 - left))
                   for joint, weight in leg_weight(max(z, .573), side).items()
                   if joint != "pelvis"}
        torso = 1 - sum(weights.values())
        weights.update({joint: torso * weight for joint, weight in spine_weight(p, 0).items()})
        return weights

    # Ease over the upper thighs and sample the same skinning transitions.
    profiles = [(.565, .196, .170, .070), (.581, .196, .163, .070), (.64, .198, .151, .064),
                (.74, .197, .151, .052), (.84, .200, .154, .044), (.88, .207, .162, .042),
                (.95, .211, .166, .040), (.98, .205, .162, .039),
                (1.03, .177, .124, .047), (1.13, .166, .119, .055), (1.25, .181, .127, .068),
                (1.37, .188, .126, .080), (1.425, .192, .105, .082),
                (1.46, .158, .089, .066), (1.508, .068, .057, .042)]

    def panel(z, rx, depth, gap, inset=0):
        edge = asin(gap / rx)
        angles = [edge + (2 * pi - 2 * edge) * i / 18 for i in range(19)]
        ease = .058 * clamp((1 - z) / .40)
        points = []
        for t in angles:
            x = (rx - inset) * sin(t)
            # Clear the right mitten at the hip through the captured walk.
            if z in (.74, .84):
                x += .012 * clamp((-x - .08) / .08)
            points.append((x, .010 - (depth - inset) * cos(t) + ease * max(0, -cos(t)) ** 5, z))
        return points

    rings = [panel(*p) for p in profiles]
    body.loft(rings, coat_weight, "coat", closed=False, cap=False)
    body.loft([panel(*profiles[0], inset=.007), rings[0]], coat_weight, "lapel", closed=False, cap=False)
    for side, sign in (("l", 1), ("r", -1)):
        edge = [r[0 if sign == 1 else -1] for r in rings]
        lip = [(x + sign * .007, y + .006, z) for x, y, z in edge]
        body.loft(list(zip(edge, lip)), coat_weight, "lapel", closed=False, cap=False, flip=sign == 1)
        points = [(sign * x, y, z) for x, y, z in
                  ((.049, -.049, 1.505), (.113, -.081, 1.457), (.139, -.092, 1.421),
                   (.087, -.119, 1.402), (.118, -.129, 1.372), (.069, -.141, 1.250),
                   (.047, -.121, 1.055), (.075, -.132, 1.279), (.083, -.128, 1.363))]
        faces = [(0, 1, 2, 3), (0, 3, 8), (3, 4, 8), (4, 5, 7, 8), (5, 6, 7)]
        body.add(points, [f[::-1] for f in faces] if sign > 0 else faces, spine_weight, "lapel")
        # Tuck the proximal rings into the coat and ease out to the bicep.
        bones = rig.data.bones
        shoulder, elbow, wrist = (bones[f"{name}_{side}"].head_local for name in ("upperarm", "lowerarm", "hand"))
        axis = (wrist - shoulder).normalized()
        sleeve_rows = [(-.085, .010, .012), (-.064, .033, .037), (-.036, .047, .051),
                       (.005, .060, .062), (.073, .065, .068), (.21, .056, .060),
                       (.265, .055, .059), (.31, .051, .055), (.43, .042, .048),
                       (.516, .039, .044), (.557, .039, .043)]
        sleeve = [[(shoulder.x + axis.x * d, shoulder.y + ry * cos(t) - .15 * max(0, .073 - d),
                    shoulder.z + rz * sin(t))
                   for t in (2 * pi * j / 10 for j in range(10))] for d, ry, rz in sleeve_rows]

        def arm_weight(p, _):
            distance = (p[0] - shoulder.x) * sign
            if distance < .014:
                return joint_blend(distance, [(-.085, "spine_03"), (-.035, f"clavicle_{side}"),
                                              (.014, f"upperarm_{side}")])
            return joint_blend(distance, [(.22, f"upperarm_{side}"),
                                           ((elbow - shoulder).length + .056, f"lowerarm_{side}")])

        body.loft(sleeve, arm_weight, "coat", flip=sign < 0)
        cuff = [[(x, shoulder.y + (y - shoulder.y) * 1.045, shoulder.z + (z - shoulder.z) * 1.045)
                 for x, y, z in r] for r in sleeve[-2:]]
        body.loft(cuff, arm_weight, "lapel", cap=False, flip=sign < 0)
        mitten(body, wrist, side, sign)


def mitten(body, wrist, side, sign):
    # A single surface in the UAL rest pose. Extend one palm quad
    # into the thumb so there is no seam or gap when the wrist turns.
    rows = [(-.026, 0, 0, .020, .022), (.008, 0, 0, .022, .023),
            (.046, -.004, -.003, .031, .024), (.086, -.006, -.008, .031, .021),
            (.123, -.012, -.015, .025, .016), (.149, -.019, -.024, .009, .007)]
    # Split the two finger panels along their existing profile.
    for i in (5, 4):
        rows.insert(i, tuple((a + b) / 2 for a, b in zip(rows[i - 1], rows[i])))
    angles = [j * pi / 4 for j in range(8)]
    points = [Vector((wrist.x + sign * d, wrist.y + y + ry * cos(t), wrist.z + z + rz * sin(t)))
              for d, y, z, ry, rz in rows for t in angles]
    faces = [tuple(reversed(range(8)))]
    for row in range(len(rows) - 1):
        for j in range(8):
            k = (j + 1) % 8
            face = (8 * row + j, 8 * row + k, 8 * (row + 1) + k, 8 * (row + 1) + j)
            if (row, j) == (2, 4):
                base_quad = [points[i] for i in face]
                centre = sum(base_quad, Vector()) / 4
                for offset, scale in [((.013, -.020, -.014), .85), ((.034, -.034, -.029), .35)]:
                    base = len(points)
                    points.extend(centre + Vector((sign * offset[0], *offset[1:])) + (p - centre) * scale
                                  for p in base_quad)
                    tip = tuple(range(base, base + 4))
                    faces.extend((face[m], face[(m + 1) % 4], tip[(m + 1) % 4], tip[m]) for m in range(4))
                    face = tip
            faces.append(face)
    faces.append(tuple(range(len(rows) * 8 - 8, len(rows) * 8)))
    hand = f"hand_{side}"
    # The joined fingers end before the second UAL knuckle. Keep its
    # influence small and blend it into the first joint towards the tip.
    finger_weights = ((.28, 0), (.52, .06), (.53, .06), (.58, .12))

    def mitten_weight(p, i):
        row = i // 8
        if row < 2:
            return joint_blend((p[0] - wrist.x) * sign, [(-.026, f"lowerarm_{side}"), (.008, hand)])
        if 4 <= row < len(rows):
            proximal, distal = finger_weights[row - 4]
            return {hand: 1 - proximal - distal, f"middle_01_{side}": proximal, f"middle_02_{side}": distal}
        return {hand: 1}

    body.add(points, faces if sign > 0 else [f[::-1] for f in faces], mitten_weight, "skin")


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
    zs = [1.567, 1.575, 1.596, 1.607, 1.617, 1.630, 1.650,
          1.663, 1.679, 1.706, 1.721, 1.746, 1.801]
    angles = [pi * j / 10 for j in range(-10, 10)]
    rings = []
    for z in zs:
        q = (z - 1.688) / .124
        radius = sqrt(max(.009, 1 - q ** 2))
        for t in angles:
            front = cos(t)
            cheeks = 1 + .055 * exp(-((z - 1.650) / .031) ** 2)
            x = .094 * radius * cheeks * signed_pow(sin(t), .86)
            x *= 1 - .07 * exp(-((z - 1.588) / .022) ** 2)
            y = .001 - .091 * radius * signed_pow(front, .69 if front > 0 else 1)
            if front > 0:
                nose = .020 * exp(-((x / .015) ** 2 + ((z - 1.638) / .012) ** 2))
                bridge = .012 * exp(-((x / .012) ** 2 + ((z - 1.660) / .024) ** 2))
                muzzle = .006 * exp(-((x / .029) ** 2 + ((z - 1.609) / .014) ** 2))
                socket = .003 * exp(-(((abs(x) - .040) / .019) ** 2 + ((z - 1.683) / .011) ** 2))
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

    # The ends tuck under at the shoulders. Low rows leave the face open;
    # the upper rows join along a shallow, hair-coloured centre part.
    hair_rows = [(1.513, .086, .083, .91), (1.521, .108, .104, .93),
                 (1.544, .121, .119, .98), (1.578, .124, .126, .98),
                 (1.620, .118, .121, .91), (1.663, .115, .115, .82),
                 (1.701, .109, .109, .82), (1.727, .105, .107, .67),
                 (1.749, .100, .105, .43), (1.767, .090, .096, .105),
                 (1.779, .080, .086, .026), (1.795, .062, .068, .021),
                 (1.810, .042, .048, .025), (CROWN, .010, .018, .053)]
    bob = []
    for i, (z, rx, ry, opening) in enumerate(hair_rows):
        row = []
        for j in range(23):
            t = opening + (2 * pi - 2 * opening) * j / 22
            side = sin(t)
            back = clamp(-cos(t))
            wave = cos(t * 9 + i * .33) * (.002 + .004 * clamp(1 - i / 8))
            nape = clamp(1 - i / 4) * back
            row.append((.001 + (rx + wave) * side, .003 - (ry + wave) * cos(t) + back * .010,
                        z + nape * (.010 + .010 * cos(t * 5)) + .003 * side))
        bob.append(row)
    body.loft(bob, "Head", "bob", closed=False, cap=False)
    for j in (0, -1):
        edge = [r[j] for r in bob[:11]]
        inside = [(x * .95, y + .009, z - .003) for x, y, z in edge]
        body.loft(list(zip(edge, inside)), "Head", "lock", closed=False, cap=False, flip=j == 0)
    for sign in (-1, 1):
        # Sweep the cheek-side locks forward and curl each tip inward.
        body.loft([ring(sign * x, y, z, rx, ry, n=8) for z, x, y, rx, ry in
                   ((1.520, .073, -.060, .008, .007), (1.541, .088, -.068, .017, .011),
                    (1.579, .093, -.075, .020, .013), (1.626, .087, -.080, .017, .011),
                    (1.676, .079, -.079, .011, .008), (1.713, .077, -.071, .005, .005))],
                  "Head", "bob")
    part = [[r[-1], ((r[0][0] + r[-1][0]) / 2, r[0][1] + .0014, r[0][2]), r[0]]
            for r in bob[10:]]
    body.loft(part, "Head", "lock", closed=False, cap=False)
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


def retarget_idle(rig):
    """Bake the commuter's standing posture and keep the UAL idle finger keys."""
    animation = rig.animation_data
    scene = bpy.context.scene
    bones = rig.pose.bones
    rest = {bone.name: bone.bone.matrix_local for bone in bones}

    def aim(name, origin, direction):
        bone = rest[name]
        turn = bone.col[1].xyz.rotation_difference(direction.normalized())
        matrix = turn.to_matrix().to_4x4() @ bone
        matrix.translation = origin
        return matrix

    def set_pose(name, matrix, parent):
        bone = bones[name]
        bone.matrix_basis = bone.bone.convert_local_to_pose(
            matrix, rest[name], parent_matrix=parent,
            parent_matrix_local=rest[bone.parent.name], invert=True)
        bone.keyframe_insert("location", frame=frame)
        bone.keyframe_insert("rotation_quaternion", frame=frame)

    pose(rig, "Idle_Loop")
    strip = animation.nla_tracks["Idle_Loop"].strips[0]
    end = int(strip.frame_end)
    sway = []
    for sample in range(1, end):
        scene.frame_set(sample)
        sway.append(bones["pelvis"].head.x)
    # Reuse the UAL idle finger keys while rebuilding the standing posture.
    idle = strip.action.copy()
    slot = idle.slots[strip.action.slots.find(strip.action_slot.identifier)]
    channels = action_get_channelbag_for_slot(idle, slot)
    finger_rotations = {bones[f"middle_0{i}_{side}"].path_from_id("rotation_quaternion")
                        for side in "lr" for i in (1, 2)}
    for curve in list(channels.fcurves):
        if curve.data_path not in finger_rotations:
            channels.fcurves.remove(curve)
    animation.action = None
    for bone in bones:
        bone.matrix_basis = Matrix.Identity(4)
    animation.action, animation.action_slot = idle, slot

    for frame, pelvis_x in enumerate([*sway, sway[0]], 1):
        shift = Vector((pelvis_x * .32, 0, -.003))
        legs = []
        for side in "lr":
            thigh, calf, foot = (f"{joint}_{side}" for joint in ("thigh", "calf", "foot"))
            hip, knee, ankle = (rest[j].translation for j in (thigh, calf, foot))
            a, b = (knee - hip).length, (ankle - knee).length
            pivot = Vector((ankle.x, -.168, .006))
            target = pivot + (ankle - pivot) + Vector((0, 0, -.006))
            horizontal = (target.xy - (hip + shift).xy).length_squared
            shift.z = min(shift.z, target.z + sqrt((a + b - .0015) ** 2 - horizontal) - hip.z)
            legs.append((thigh, calf, foot, hip, a, b, target))

        pelvis = rest["pelvis"].copy()
        pelvis.translation += shift
        set_pose("pelvis", pelvis, rest["root"])
        upright = (Matrix.Translation(pelvis.translation) @ Matrix.Rotation(-.103, 4, "X")
                   @ Matrix.Translation(-rest["pelvis"].translation))
        set_pose("spine_01", upright @ rest["spine_01"], pelvis)
        for thigh, calf, foot, hip, a, b, target in legs:
            hip = hip + shift
            line = target - hip
            distance = line.length
            axis = line.normalized()
            forward = Vector((0, -1, 0))
            bend = (forward - axis * forward.dot(axis)).normalized()
            along = (a * a - b * b + distance * distance) / (2 * distance)
            knee = hip + axis * along + bend * sqrt(a * a - along * along)
            upper = aim(thigh, hip, knee - hip)
            lower = aim(calf, knee, target - knee)
            shoe = rest[foot].copy()
            shoe.translation = target
            set_pose(thigh, upper, pelvis)
            set_pose(calf, lower, upper)
            set_pose(foot, shoe, lower)

        for side, sign in (("l", 1), ("r", -1)):
            clavicle, upperarm, lowerarm = (f"{joint}_{side}" for joint in ("clavicle", "upperarm", "lowerarm"))
            upper = aim(upperarm, upright @ rest[upperarm].translation,
                        Vector((.14 * sign, -.23 if side == "l" else -.13, -1)))
            elbow = upper @ (rest[upperarm].inverted() @ rest[lowerarm].translation)
            lower = aim(lowerarm, elbow, Vector((.06 * sign, -.40 if side == "l" else -.24, -1)))
            set_pose(upperarm, upper, upright @ rest[clavicle])
            set_pose(lowerarm, lower, upper)

    action, slot = animation.action, animation.action_slot
    animation.action = None
    strip.action, strip.action_slot = action, slot
    strip.action_frame_start = 1
    strip.action_frame_end = end
    strip.frame_start = 1
    strip.frame_end = end
    animation.use_nla = True


def captured_walk(rig, bvh):
    """Bake the in-place 100STYLE Neutral_FW cycle onto the existing UAL rig."""
    scene = bpy.context.scene
    bpy.ops.import_anim.bvh(filepath=str(bvh), global_scale=.01, frame_start=1,
                            axis_forward="-Z", axis_up="Y")
    source = bpy.context.object
    first, last = 572, 652
    source_bones = source.pose.bones
    scene.frame_set(first)
    start = source_bones["Hips"].head.copy()
    scene.frame_set(last)
    advance = source_bones["Hips"].head - start
    advance.z = 0
    straight = Quaternion((0, 0, 1), atan2(-advance.x, -advance.y))

    joints = {"pelvis": "Hips", "spine_01": "Chest", "spine_02": "Chest2",
              "spine_03": "Chest4", "neck_01": "Neck", "Head": "Head"}
    for side, src_side in (("l", "Left"), ("r", "Right")):
        for joint, src_joint in (("clavicle", "Collar"), ("upperarm", "Shoulder"),
                                ("lowerarm", "Elbow"), ("hand", "Wrist"), ("thigh", "Hip"),
                                ("calf", "Knee"), ("foot", "Ankle"), ("ball", "Toe")):
            joints[f"{joint}_{side}"] = src_side + src_joint

    rest = {bone.name: bone.matrix_local.to_quaternion() for bone in rig.data.bones}
    child_joints = {"upperarm": "lowerarm", "lowerarm": "hand", "thigh": "calf", "calf": "foot"}
    alignment = {}
    for dst, src in joints.items():
        align = Quaternion()
        kind, _, side = dst.rpartition("_")
        if kind in child_joints:
            child = f"{child_joints[kind]}_{side}"
            target_axis = rig.data.bones[child].head_local - rig.data.bones[dst].head_local
            source_axis = source.data.bones[joints[child]].head_local - source.data.bones[src].head_local
            align = target_axis.rotation_difference(source_axis)
        alignment[dst] = source.data.bones[src].matrix_local.to_quaternion().inverted() @ align @ rest[dst]

    def leg_length(bones, hip, knee, ankle):
        return ((bones[hip].head_local - bones[knee].head_local).length
                + (bones[knee].head_local - bones[ankle].head_local).length)

    scale = (leg_length(rig.data.bones, "thigh_l", "calf_l", "foot_l")
             / leg_length(source.data.bones, "LeftHip", "LeftKnee", "LeftAnkle"))
    rotations, roots = [], []
    for frame in range(first, last + 1):
        scene.frame_set(frame)
        phase = (frame - first) / (last - first)
        roots.append(straight @ (source_bones["Hips"].head - advance * phase))
        rotations.append({dst: straight @ source_bones[src].matrix.to_quaternion() @ alignment[dst]
                          for dst, src in joints.items()})
    bpy.data.objects.remove(source, do_unlink=True)

    # Hold the idle midpoint on joints without a captured channel, including the mitten fingers.
    pose(rig, "Idle_Loop")
    idle_start, idle_end = rig.animation_data.action.frame_range
    midpoint = (idle_start + idle_end) / 2
    scene.frame_set(int(midpoint), subframe=midpoint % 1)
    idle = {b.name: b.matrix_basis.copy() for b in rig.pose.bones}
    animation = rig.animation_data
    action = bpy.data.actions.new("100STYLE Neutral_FW")
    animation.action = action
    for bone in rig.pose.bones:
        bone.rotation_mode = "QUATERNION"
        bone.matrix_basis = Matrix.Identity(4) if bone.name == "root" else idle[bone.name]

    seam_root = roots[0].lerp(roots[-1], .5)
    center = Vector((seam_root.x, seam_root.y, median(root.z for root in roots)))
    seam = {name: rotations[0][name].slerp(rotations[-1][name], .5) for name in joints}
    previous = {}
    for i, (desired, root) in enumerate(zip(rotations, roots)):
        # Blend the eight captured samples on either side of the loop cut.
        edge = max(0, 1 - min(i, last - first - i) / 8)
        weight = edge * edge * (3 - 2 * edge)
        desired = {name: q.slerp(seam[name], weight) for name, q in desired.items()}
        desired["root"] = rest["root"]
        frame = i + 1
        for bone in rig.pose.bones:
            name = bone.name
            if name in joints:
                parent = bone.parent.name
                rotation = (rest[name].inverted() @ rest[parent] @ desired[parent].inverted()
                            @ desired[name]).normalized()
                if name in previous:
                    rotation.make_compatible(previous[name])
                bone.rotation_quaternion = previous[name] = rotation
            if name == "pelvis":
                bone.location = rest[name].inverted() @ ((root.lerp(seam_root, weight) - center) * scale)
            bone.keyframe_insert("location", frame=frame)
            bone.keyframe_insert("rotation_quaternion", frame=frame)
    slot = animation.action_slot
    strip = animation.nla_tracks["Walk_Loop"].strips[0]
    animation.action = None
    strip.action, strip.action_slot = action, slot
    strip.action_frame_start, strip.action_frame_end = action.frame_range
    strip.frame_start, strip.frame_end = action.frame_range
    animation.use_nla = True


def retime_walk(glb, fps):
    # Blender's NLA exporter samples at whole frames. Adjust the captured
    # clip's timestamps so each BVH sample survives at its retimed cadence.
    data = glb.read_bytes()
    json_size = struct.unpack_from("<I", data, 12)[0]
    model = json.loads(data[20:20 + json_size])
    binary = bytearray(data[28 + json_size:])
    walk = next(clip for clip in model["animations"] if clip["name"] == "Walk_Loop")
    factor = fps * WALK_SAMPLE_SECONDS
    for index in {sampler["input"] for sampler in walk["samplers"]}:
        accessor = model["accessors"][index]
        view = model["bufferViews"][accessor["bufferView"]]
        offset = view.get("byteOffset", 0)
        fmt = f"<{accessor['count']}f"
        times = [t * factor for t in struct.unpack_from(fmt, binary, offset)]
        struct.pack_into(fmt, binary, offset, *times)
        accessor["min"], accessor["max"] = [times[0]], [times[-1]]
    metadata = json.dumps(model, ensure_ascii=False, separators=(",", ":")).encode()
    metadata += b" " * (-len(metadata) % 4)
    glb.write_bytes(struct.pack("<4sIII4s", b"glTF", 2, 28 + len(metadata) + len(binary), len(metadata), b"JSON")
                    + metadata + struct.pack("<I4s", len(binary), b"BIN\0") + binary)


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
    for frame in (1, 9, 17):
        scene.frame_set(frame)
        scene.render.filepath = str(directory / f"walk-{frame:02}.png")
        bpy.ops.render.render(write_still=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--src", type=Path, required=True)
    parser.add_argument("--walk-bvh", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--proof", type=Path)
    parser.add_argument("--walk-render", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if sha256(args.src.read_bytes()).hexdigest() != SOURCE_HASH:
        raise ValueError("Expected the audited Unreal-Godot/UAL1_Standard.glb")
    if sha256(args.walk_bvh.read_bytes()).hexdigest() != WALK_SOURCE_HASH:
        raise ValueError("Expected 100STYLE/Neutral/Neutral_FW.bvh from Zenodo record 8127870")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(args.src))
    rig = next(o for o in bpy.context.scene.objects if o.type == "ARMATURE")
    source = bpy.data.objects["Mannequin"]
    tracks = rig.animation_data.nla_tracks
    for track in list(tracks):
        if track.name not in CLIPS:
            tracks.remove(track)
    retarget_idle(rig)
    material = atlas()
    body = Garment()
    tailor_coat(body, rig)
    base_clothes(body)
    head(body)
    body = body.mesh("Commuter", rig, material)
    bag = tote().mesh("Rigid shoulder tote", rig, material)
    bpy.data.objects.remove(source, do_unlink=True)
    body.data.validate(verbose=True)
    rig.scale = (SCALE,) * 3
    captured_walk(rig, args.walk_bvh)
    rig["walkSpeedMps"] = WALK_SPEED_MPS
    bpy.ops.object.select_all(action="DESELECT")
    for obj in (rig, body, bag):
        obj.select_set(True)
    bpy.context.view_layer.objects.active = rig
    args.out.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(args.out), use_selection=True, export_format="GLB",
                              export_animation_mode="NLA_TRACKS", export_anim_slide_to_zero=True,
                              export_extras=True)
    retime_walk(args.out, bpy.context.scene.render.fps)
    triangles = sum(len(p.vertices) - 2 for obj in (body, bag) for p in obj.data.polygons)
    print(f"Style 1: {CROWN * SCALE:.3f} m, {CROWN / (CROWN - CHIN):.2f} heads, {triangles} triangles, "
          "2 primitives, one 512x512 base colour", flush=True)
    if args.proof:
        proof(args.proof, args.out, args.walk_render)


if __name__ == "__main__":
    main()
