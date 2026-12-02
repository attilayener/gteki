"""Original Ikebukuro commuter turntable variants (#1826, 2026-12-03 JST).

nice -n 15 blender -b --factory-startup -t 1 --python-exit-code 1 --python tools/blender/character/build_commuter_variants.py
"""
import hashlib
import json
import math
from pathlib import Path
import sys

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from gteki_assets import contract

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
OUT = REPO / "apps/web/public/commuter-variants"
SOURCE = "tools/blender/character/build_commuter_variants.py"
PROVENANCE = "Original lofted meshes and palette by GTEki contributors; no external inputs."
SLOTS = ("outer", "inner", "bottom", "skin", "hair", "shoe", "carry", "trim")
# Metres, body width and trouser cut relative to the base pattern. Palette entries are sRGB.
LOOKS = (
    ("trench", "Beige trench", 1.72, 1.01, .94, .59, "bob", "tote",
     "b3a084 484337 534746 bc8e75 362923 3b2b25 624837 87745c"),
    ("suit", "Navy suit", 1.80, 1.10, .92, .80, "crop", "case",
     "293c5c dbd6cb 303a4c ac7b62 2c2522 2d2421 47352b 60404a"),
    ("knit", "Cream knit", 1.60, .93, .76, .90, "bun", "crossbody",
     "d3bb9c 726346 474b3d d7a38a 4f372b 6c493b 733b44 a28c6e"),
    ("bomber", "Olive bomber", 1.76, 1.13, 1.02, .92, "wave", "sling",
     "657151 c3b2a0 554635 9c6b54 282623 93816b 403b37 434d39"),
    ("cardigan", "Wine cardigan", 1.66, .90, 1.24, .85, "long", "shopper",
     "773a45 d3c5b2 494351 cb987c 3c2c26 624638 b5a588 a88674"),
    ("overcoat", "Charcoal overcoat", 1.78, 1.03, 1.00, .68, "part", "satchel",
     "444756 9a6a60 504539 b5876c 4a3c33 363032 795649 353844"),
)


def linear(value):
    value /= 255
    return value / 12.92 if value < .04045 else ((value + .055) / 1.055) ** 2.4


def materials(palette):
    result = []
    for slot, hex_color in zip(SLOTS, palette):
        material = bpy.data.materials.new(f"gteki_commuter_{slot}")
        material.use_nodes = True
        shader = material.node_tree.nodes.get("Principled BSDF")
        shader.inputs["Base Color"].default_value = (*[linear(c) for c in bytes.fromhex(hex_color)], 1)
        shader.inputs["Roughness"].default_value = .72 if slot in ("skin", "hair", "shoe") else .92
        result.append(material)
    return result


class Part:
    """Closed lofts and small clothing panels in a mesh with one joint origin."""
    def __init__(self, name, pivot=(0, 0, 0)):
        self.name, self.pivot = f"VIS_{name}", pivot
        self.vertices, self.polygons, self.slots = [], [], []

    def loft(self, rings, slot, band=None, cap=True):
        start = len(self.vertices)
        sides = len(rings[0])
        self.vertices.extend(point for ring in rings for point in ring)
        for row in range(len(rings) - 1):
            i = start + row * sides
            for n in range(sides):
                m = (n + 1) % sides
                self.polygons.append((i + n, i + m, i + m + sides, i + n + sides))
                self.slots.append(band(row, n) if band else slot)
        if cap:
            end = start + (len(rings) - 1) * sides
            self.polygons.extend([tuple(reversed(range(start, start + sides))), tuple(range(end, end + sides))])
            self.slots.extend([slot, slot])

    def panel(self, points, slot):
        start = len(self.vertices)
        self.vertices.extend(points)
        self.polygons.append(tuple(range(start, start + len(points))))
        self.slots.append(slot)

    def object(self, root, size, mats):
        mesh = bpy.data.meshes.new(self.name)
        local = [tuple((c - p) * size for c, p in zip(point, self.pivot)) for point in self.vertices]
        mesh.from_pydata(local, [], self.polygons)
        mesh.update()
        for material in mats:
            mesh.materials.append(material)
        for polygon, slot in zip(mesh.polygons, self.slots):
            polygon.material_index = SLOTS.index(slot)
            polygon.use_smooth = True
        obj = bpy.data.objects.new(self.name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.parent = root
        obj.location = tuple(c * size for c in self.pivot)
        mesh.calc_loop_triangles()
        return len(mesh.loop_triangles)


def rings(profile, sides, power=1):
    """(z, x, y, radius_x, radius_y) rings, bottom to top, in Blender's +Y-forward frame."""
    def axis(v):
        return math.copysign(abs(v) ** power, v)
    angles = [math.tau * i / sides for i in range(sides)]
    return [[(x + rx * axis(math.cos(a)), y + ry * axis(math.sin(a)), z) for a in angles]
            for z, x, y, rx, ry in profile]


def horizontal_strap(part, path, half_width, slot):
    part.loft(rings([(z, x, y, half_width, .006) for x, y, z in path], 4, .36), slot)


def garment(body, style, width, hem, sides, high):
    # Curved shoulder/neck rings and a shaped waist. Front panels follow the same surface.
    long = style in ("trench", "overcoat")
    skirt = style == "knit"
    hip = (.190 if long else .167) * width
    shoulder = .192 * width
    profile = [(hem, 0, -.012, hip * (1.09 if long else .98), .108),
               (.94 if long else hem + .035, 0, -.008, hip, .113),
               (1.07, 0, -.004, .146 * width, .104), (1.24, 0, 0, .173 * width, .114),
               (1.34, 0, -.002, shoulder, .100), (1.38, 0, -.002, shoulder * .84, .083),
               (1.419, 0, -.003, .063, .062)]
    front = sides // 4
    spread = max(1, sides // 12)
    def slot(row, n):
        if front - spread <= n < front + spread:
            first = 3 if style in ("trench", "overcoat", "bomber") else 2
            if row >= first:
                return "inner"
        return "outer"
    body.loft(rings(profile, sides), "outer", slot)
    body.loft(rings([(1.39, 0, -.005, .052, .048), (1.49, 0, -.007, .046, .047)], sides), "skin")
    if skirt:
        body.loft(rings([(.53, 0, -.009, .212, .108), (.77, 0, -.012, .189, .107),
                         (.94, 0, -.007, .151, .097)], sides, .83), "bottom")

    if style in ("suit", "trench", "overcoat"):
        for sign in (-1, 1):
            points = [(sign * .050, .058, 1.403), (sign * .115, .077, 1.344),
                      (sign * .079, .102, 1.276), (sign * .035, .115, 1.181)]
            body.panel(points if sign > 0 else points[::-1], "outer")
    if style == "suit":
        body.panel([(.018, .105, 1.364), (.031, .116, 1.223), (0, .120, 1.188),
                    (-.031, .116, 1.223), (-.018, .105, 1.364)], "trim")
    if style == "overcoat":
        body.loft(rings([(1.32, .029, .103, .032, .014), (1.42, .030, .064, .042, .022),
                         (1.45, .025, .043, .036, .024)], 6, .55), "inner")
    if high and style in ("trench", "cardigan", "knit"):
        for z in (.99, 1.06, 1.13):
            for x in ((-.065, .065) if long else (.045,)):
                body.loft(rings([(z - .007, x, .100, .009, .009), (z + .007, x, .100, .009, .009)], 6), "trim")


def hairstyle(head, style, sides, high):
    # The exposed egg is deliberately blank. The hair surface follows the skull with a different
    # fringe height and nape for each cut. Only the hair silhouette breaks the head outline.
    rx, ry, rz, centre = .087, .093, .117, 1.559
    count = 8 if high else 5
    skull = []
    for row in range(count + 1):
        angle = -1.49 + 2.98 * row / count
        radius = math.cos(angle) * (1 + .12 * min(0, math.sin(angle)))
        skull.append((centre + rz * math.sin(angle), 0, -.010, rx * radius, ry * radius))
    head.loft(rings(skull, sides), "skin")
    rear, fringe, part, volume = {
        "bob": (2.50, 1.25, .13, 1.16), "crop": (1.96, 1.10, .06, 1.07),
        "bun": (2.25, 1.19, .04, 1.06), "wave": (2.05, 1.23, -.17, 1.18),
        "long": (2.64, 1.30, -.10, 1.13), "part": (2.02, 1.13, .16, 1.10),
    }[style]
    locks = []
    for row in range(count + 1):
        ring = []
        for i in range(sides):
            phi = i * math.tau / sides
            front = max(0, math.sin(phi)) ** 2.5
            edge = rear + (fringe - rear) * front + part * math.cos(phi) * front
            angle = edge + (.035 - edge) * row / count
            spread = math.sin(angle)
            ring.append((rx * volume * spread * math.cos(phi),
                         -.010 + ry * volume * spread * math.sin(phi),
                         centre + (.140 if style != "bun" else .126) * math.cos(angle)))
        locks.append(ring)
    head.loft(locks, "hair", cap=False)
    head.panel(locks[-1], "hair")
    if style == "bun":
        head.loft(rings([(1.57, 0, -.090, .023, .022), (1.615, 0, -.100, .044, .035),
                         (1.65, 0, -.100, .035, .029), (1.667, 0, -.098, .014, .014)], sides), "hair")


def limbs(width, cut, style, sides):
    for s, side in ((-1, "r"), (1, "l")):
        shoulder, elbow, wrist = s * .187 * width, s * .227 * width, s * .235 * width
        # Small left/right stance offset while keeping both soles at z=0.
        stance = s * (.027 if style in ("knit", "cardigan") else .011)
        arm = Part(f"upper_arm_{side}", (shoulder, -.002, 1.329))
        arm.loft(rings([(1.12, elbow, .001, .040, .041), (1.22, s * .212 * width, -.005, .049, .049),
                        (1.321, shoulder, -.001, .057 * width, .057),
                        (1.36, shoulder, 0, .034, .039)], sides), "outer")
        forearm = Part(f"forearm_{side}", (elbow, .001, 1.14))
        forearm.loft(rings([(.931, wrist, .032, .030, .034), (.962, wrist, .026, .035, .038),
                            (1.08, elbow, .005, .041, .043), (1.16, elbow, .000, .038, .041)], sides),
                     "outer", lambda row, _: "trim" if row == 0 and style != "suit" else "outer")
        forearm.loft(rings([(.834, wrist, .046, .016, .017), (.860, wrist, .050, .024, .023),
                            (.916, wrist, .041, .023, .022), (.951, wrist, .032, .019, .019)], sides), "skin")
        thigh_x, knee_x, ankle_x = s * .083 * width, s * .087 * width, s * .091 * width
        thigh = Part(f"thigh_{side}", (thigh_x, -.002, .900))
        thigh.loft(rings([(.474, knee_x, .009 + stance, .057 * cut, .062 * cut),
                          (.68, thigh_x, -.003, .073 * cut, .082),
                          (.882, thigh_x, -.008, .080 * cut, .097),
                          (.947, thigh_x, -.012, .063 * cut, .091)], sides), "bottom")
        shin = Part(f"shin_{side}", (knee_x, .009 + stance, .495))
        ankle = .047 * cut
        shin.loft(rings([(.084, ankle_x, stance, ankle, ankle * 1.2),
                         (.28, ankle_x, stance, .050 * cut, .052 * cut),
                         (.51, knee_x, .010 + stance, .057 * cut, .062 * cut)], sides), "bottom")
        shoe = Part(f"foot_{side}", (ankle_x, stance, .087))
        shoe.loft(rings([(0, ankle_x, .041 + stance, .043, .105), (.022, ankle_x, .043 + stance, .049, .110),
                         (.063, ankle_x, .033 + stance, .046, .099), (.091, ankle_x, .009 + stance, .031, .061)],
                        sides, .66), "shoe")
        yield s, forearm, arm, thigh, shin, shoe


def baggage(part, carry, width, sides):
    # Cross-body straps pass in front and behind the torso. Shoulder totes hang at the side.
    if carry in ("case", "shopper"):
        x = -.235 * width
        wide = .139 if carry == "case" else .123
        part.loft(rings([(.555, x, .083, .029, wide * .94), (.573, x, .083, .039, wide),
                         (.762, x, .083, .038, wide), (.783, x, .083, .031, wide * .92)], sides, .38), "carry")
        for y in (.020, .139):
            horizontal_strap(part, [(x, y, .773), (x, .046 + (y - .020) * .35, .862)], .009, "carry")
        return
    x = .254 * width
    sling = carry == "sling"
    cross = carry in ("crossbody", "sling", "satchel")
    tall = carry == "tote"
    y = -.184 if sling else -.054
    low, top = (.659, .991) if tall else (.807, 1.059)
    rx, ry = (.049, .129) if tall else (.059, .110)
    part.loft(rings([(low, x, y, rx * .82, ry * .86), (low + .022, x, y, rx, ry),
                     (top - .025, x, y, rx, ry), (top, x, y, rx * .81, ry * .92)], sides, .52), "carry")
    shoulder = -.145 * width if cross else .151 * width
    for face in (-1, 1):
        horizontal_strap(part, [(x, y + face * .072, top - .010), (.147 if cross else x, face * .118, 1.11),
                                (shoulder + .062, face * .108, 1.30), (shoulder, face * .057, 1.382),
                                (shoulder, 0, 1.393)], .018 if cross else .012, "carry")


def build(look, tier):
    ident, label, height, width, cut, hem, hair, carry, colors = look
    bpy.ops.wm.read_factory_settings(use_empty=True)
    high = tier == "high"
    sides = 16 if high else 8
    palette = colors.split()
    mats = materials(palette)
    root = bpy.data.objects.new(ident, None)
    bpy.context.collection.objects.link(root)
    body, head = Part("body"), Part("head", (0, -.006, 1.419))
    # All crowns share the same top plane, so height is exact regardless of hair cut.
    size = height / (1.559 + (.126 if hair == "bun" else .140) * math.cos(.035))
    garment(body, ident, width, hem, sides, high)
    hairstyle(head, hair, sides, high)
    parts = [body, head]
    for sign, forearm, *limb in limbs(width, cut, ident, sides):
        if carry in ("case", "shopper") and sign < 0:
            baggage(forearm, carry, width, sides)
        parts.extend((forearm, *limb))
    if carry not in ("case", "shopper"):
        baggage(body, carry, width, sides)

    triangles = sum(part.object(root, size, mats) for part in parts)
    points = [(x * size, z * size, -y * size) for part in parts for x, y, z in part.vertices]
    bounds = {"min": [min(axis) for axis in zip(*points)], "max": [max(axis) for axis in zip(*points)]}
    root["gteki"] = dict(contract=contract.CONTRACT, id=ident, family="character", variant=tier,
                        version="0.1.0", generator=SOURCE, params={"height_m": height},
                        bounds_m=bounds, triangles=triangles, dimension_basis=contract.SYNTHETIC,
                        fidelity="original stylized ambient commuter", navigation="none",
                        provenance=PROVENANCE, license=contract.LICENSE, **contract.rights_fields())
    path = OUT / tier / f"{ident}.glb"
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", export_extras=True,
                              export_texcoords=False, export_animations=False, export_copyright=contract.GLB_COPYRIGHT)
    content = path.read_bytes()
    return dict(file=str(path.relative_to(REPO)), triangles=triangles, bytes=len(content),
                sha256=hashlib.sha256(content).hexdigest())


def main():
    records = []
    for look in LOOKS:
        ident, label, height, *_, colors = look
        records.append(dict(id=ident, label=label, height_m=height,
                            palette=dict(zip(SLOTS, (f"#{c}" for c in colors.split()))),
                            high=build(look, "high"), low=build(look, "low")))
    low_bytes = sum(record["low"]["bytes"] for record in records)
    if low_bytes > 350_000:
        raise ValueError(f"Low tier totals {low_bytes} bytes, over 350000")
    result = dict(issue="#1826", source=SOURCE, provenance=PROVENANCE, blender=bpy.app.version_string,
                  license_spdx=contract.LICENSE_SPDX, attribution=contract.ATTRIBUTION,
                  orientation="Y up, -Z forward, pivot on sole plane", low_bytes=low_bytes, variants=records)
    (HERE / "commuter-variants.provenance.json").write_text(json.dumps(result, indent=2) + "\n")


if __name__ == "__main__":
    main()
