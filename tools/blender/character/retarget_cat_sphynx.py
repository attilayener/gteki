# SPDX-License-Identifier: Apache-2.0
"""Fit the Sphynx artist's sampled joint motion to ARM_cat."""

import math

CLIPS = {
    "idle": "Cat_Idle",
    "walk": "Cat_Walk",
    "trot": "Cat_Trot",
    "run": "Cat_Gallop_Run",
}
VARIANTS = {"trot_a": "trot", "trot_b": "trot", "run_a": "run", "run_b": "run"}
JOINTS = {
    "spine_01": "spine_01",
    "spine_02": "spine_02",
    "spine_03": "chest",
    "neck": "neck_02",
    "head": "head",
    **{f"tail_{i:02}": f"tail_{j:02}" for i, j in enumerate((1, 2, 4, 5, 7, 9), 1)},
}
LEGS = {}
for side in ("L", "R"):
    JOINTS[f"ear_{side}"] = f"ear_01.{side}"
    for prefix, names, source in (
        ("fore", ("shoulder", "upper", "lower"), ("scapula", "upperarm", "forearm", "hand")),
        ("hind", ("hip", "upper", "lower"), ("thigh", "shin", "foot", "h_digit3_01")),
    ):
        chain = tuple(f"{prefix}leg_{name}_{side}" for name in names) + (f"{prefix}paw_{side}",)
        JOINTS.update({bone: f"{joint}.{side}" for bone, joint in zip(chain, source)})
        LEGS[chain] = f"{prefix[0]}_digit3_02.{side}"


def source_samples(path, arm):
    """Read the action curves in Blender at the scene's 30 fps bake rate."""
    import bpy
    from mathutils import Quaternion

    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(path))
    imported = set(bpy.data.objects) - before
    source = next(obj for obj in imported if obj.type == "ARMATURE")
    animation = source.animation_data
    actions = {track.name: track.strips[0].action for track in animation.nla_tracks}
    for track in animation.nla_tracks:
        track.mute = True

    turn = Quaternion((0, 0, 1), math.pi)
    source_rest = {bone.name: bone.matrix_local.to_quaternion() for bone in source.data.bones}
    target_rest = {bone.name: bone.matrix_local.to_quaternion() for bone in arm.data.bones}
    pelvis = source.pose.bones["hips"]
    scale = arm.data.bones["spine_01"].head_local.z / pelvis.bone.head_local.z
    offsets = {
        chain: arm.data.bones[chain[-1]].head_local - scale * (turn @ source.data.bones[toe].head_local)
        for chain, toe in LEGS.items()
    }
    bases = {}
    for bone in arm.data.bones:
        if bone.name == "root":
            continue
        joint = JOINTS[bone.name]
        parent = JOINTS.get(bone.parent.name)
        parent_rest = source_rest[parent] if parent else Quaternion()
        rest = parent_rest.inverted() @ source_rest[joint]
        alignment = (turn @ source_rest[joint]).inverted() @ target_rest[bone.name]
        bases[bone.name] = joint, parent, rest.inverted(), alignment, alignment.inverted()

    scene = bpy.context.scene
    samples = {}
    for clip, name in CLIPS.items():
        action = actions[name]
        animation.action = action
        animation.action_slot = action.slots[0]
        first, last = map(round, action.frame_range)
        frames = []
        for frame in range(first, last + 1):
            scene.frame_set(frame)
            posed = {bone.name: bone.matrix.to_quaternion() for bone in source.pose.bones}
            rotations = {"root": Quaternion()}
            for bone, (joint, parent, undo_rest, align, undo_align) in bases.items():
                pose = posed[parent].inverted() @ posed[joint] if parent else posed[joint]
                rotations[bone] = undo_align @ undo_rest @ pose @ align
            feet = {chain: offsets[chain] + scale * (turn @ source.pose.bones[toe].head)
                    for chain, toe in LEGS.items()}
            frames.append((rotations, scale * (turn @ (pelvis.head - pelvis.bone.head_local)), feet))
        samples[clip] = frames

    for obj in imported:
        bpy.data.objects.remove(obj, do_unlink=True)
    for action in actions.values():
        bpy.data.actions.remove(action)
    return samples


def fit_contacts(arm, frames, raw, idle):
    """Keep the FK swing and fit the artist's low, backwards toe strokes to the floor."""
    goals = [{chain: pose[chain[-1]].copy() for chain in LEGS} for pose in raw]
    strokes = []
    for chain in LEGS:
        points = [feet[chain] for _, _, feet in frames[:-1]]
        floor = min(point.z for point in points)
        rest_z = arm.data.bones[chain[-1]].head_local.z
        n = len(points)
        grounded = [point.z - floor < 0.005 and points[(i - 1) % n].y > points[(i + 1) % n].y
                    for i, point in enumerate(points)]
        for i, point in enumerate(points):
            goal = goals[i][chain]
            if idle:
                goal.z = rest_z + point.z - floor
            else:
                goal.z = max(goal.z, rest_z + max(0.020, point.z - floor))
        if not idle:
            for start in [i for i, low in enumerate(grounded) if low and not grounded[i - 1]]:
                length = 1
                while grounded[(start + length) % n]:
                    length += 1
                if length >= 3:
                    strokes.append((chain, start, length))

    if not idle:
        n = len(frames) - 1
        # A single speed fits the mapped paw positions over the contact windows.
        windows = [([goals[(start + i) % n][chain] for i in range(length)],
                    arm.data.bones[chain[-1]].head_local.z)
                   for chain, start, length in strokes]
        step = sum((point.y * ((len(points) - 1) / 2 - i))
                   for points, _ in windows for i, point in enumerate(points))
        step /= sum(((len(points) - 1) / 2 - i)**2
                    for points, _ in windows for i in range(len(points)))
        for points, rest_z in windows:
            length = len(points)
            centre_x = sum(point.x for point in points) / length
            centre_y = sum(point.y for point in points) / length
            for i, point in enumerate(points):
                point.x = centre_x
                point.y = centre_y - step * (i - (length - 1) / 2)
                point.z = rest_z + 0.0005
    for chain in LEGS:
        goals[-1][chain] = goals[0][chain].copy()
    return goals


def skeleton_pose(bones, relative, rotations, travel):
    """Evaluate the target FK in armature coordinates, retaining its bind lengths."""
    positions, oriented = {}, {}
    for bone in bones:
        name = bone.name
        offset, rest = relative[name]
        if bone.parent:
            parent = bone.parent.name
            positions[name] = positions[parent] + oriented[parent] @ offset
            oriented[name] = oriented[parent] @ rest @ rotations[name]
        else:
            positions[name], oriented[name] = offset.copy(), rest @ rotations[name]
        if name == "spine_01":
            positions[name] += travel
    return positions, oriented


def fit_leg(relative, chain, positions, oriented, rotations, goal, sole, reach_ratio):
    """Fit contact with small rotation offsets and a shoulder or hip translation."""
    import numpy as np
    from mathutils import Quaternion, Vector

    root, *segments, _paw = chain
    start = positions[root]
    space = oriented[root] @ rotations[root].inverted()
    offsets = [relative[name][0] for name in chain[1:]]
    rests = [relative[name][1] for name in chain]
    span = goal - start
    limit = reach_ratio * sum(offset.length for offset in offsets)
    solve_goal = start + span * min(1.0, limit / span.length)
    joints = [root, *segments]
    initial = [rotations[name].copy() for name in joints]
    angle_limit = math.radians(9.75)
    axes = np.eye(3)
    for iteration in range(9):
        centres, bases = [start], [space]
        for name, offset, rest in zip(joints, offsets, rests[1:]):
            orientation = bases[-1] @ rotations[name]
            centres.append(centres[-1] + orientation @ offset)
            bases.append(orientation @ rest)
        error = solve_goal - centres[-1]
        if error.length < 0.00015 or iteration == 8:
            break
        jacobian = np.concatenate([np.cross(axes, np.array(centres[-1] - centre)).T
                                   for centre in centres[:-1]], axis=1)
        changes = jacobian.T @ np.linalg.solve(jacobian @ jacobian.T + 0.00004 * axes, np.array(error))
        for name, base, change, original in zip(joints, bases, changes.reshape(3, 3), initial):
            angle = float(np.linalg.norm(change))
            if angle > 1e-7:
                candidate = Quaternion(base.inverted() @ Vector(change), min(angle, angle_limit)) @ rotations[name]
                deviation = 2 * math.acos(min(1.0, abs(original.dot(candidate))))
                rotations[name] = original.slerp(candidate, angle_limit / deviation) if deviation > angle_limit else candidate
    paw_orientation = bases[-1] @ rotations[chain[-1]]
    sole_height = -min((paw_orientation @ point).z for point in sole)
    grounded = goal.copy()
    grounded.z = max(goal.z, sole_height)
    return space.inverted() @ (grounded - centres[-1])


def retarget(path, arm, contact_vertices, reach_ratio):
    from mathutils import Vector

    bones = list(arm.data.bones)
    relative = {}
    for bone in bones:
        matrix = bone.matrix_local
        if bone.parent:
            matrix = bone.parent.matrix_local.inverted() @ matrix
        relative[bone.name] = matrix.to_translation(), matrix.to_quaternion()
    soles = {
        chain: [arm.data.bones[chain[-1]].matrix_local.to_quaternion().inverted() @ point
                for point in contact_vertices[chain[-1]]]
        for chain in LEGS
    }
    samples = source_samples(path, arm)
    baked, references = {}, {}
    for clip, frames in samples.items():
        raw = [skeleton_pose(bones, relative, rotations, travel) for rotations, travel, _ in frames]
        goals = fit_contacts(arm, frames, [positions for positions, _ in raw], clip == "idle")
        pelvis_space = relative["root"][1] @ relative["spine_01"][1]
        max_slide = 0.0
        baked[clip], references[clip] = [], []
        for (rotations, travel, _), (positions, oriented), feet in zip(frames, raw, goals):
            references[clip].append(rotations.copy())
            locations = {"spine_01": pelvis_space.inverted() @ travel}
            for chain, foot in feet.items():
                shift = fit_leg(relative, chain, positions, oriented, rotations, foot, soles[chain], reach_ratio)
                locations[chain[0]] = shift
                max_slide = max(max_slide, shift.length)
            baked[clip].append({name: (locations.get(name, Vector()), rotation)
                                for name, rotation in rotations.items()})
        print(f"INFO Sphynx {clip}: {len(frames) - 1} frames, max proximal fit {max_slide * 1000:.1f} mm")
    return baked, references


def print_angles(arm, actions, references):
    """Compare the baked angular excursions to the mapped source, in target bind bases."""
    import bpy

    scene = bpy.context.scene
    print("| Clip | ARM_cat joint | Sphynx joint | Max ° | RMS ° |")
    print("| --- | --- | --- | ---: | ---: |")
    for clip, frames in references.items():
        arm.animation_data.action = actions[clip]
        errors = {name: [] for name in JOINTS}
        for frame, expected in enumerate(frames):
            scene.frame_set(frame)
            for name in errors:
                q = arm.pose.bones[name].rotation_quaternion
                dot = min(1.0, abs(q.normalized().dot(expected[name].normalized())))
                errors[name].append(math.degrees(2 * math.acos(dot)))
        for name, values in errors.items():
            rms = math.sqrt(sum(value**2 for value in values) / len(values))
            print(f"| {clip} | {name} | {JOINTS[name]} | {max(values):.2f} | {rms:.2f} |")
