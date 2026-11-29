"""Build the render-only Shinjuku B1 and B7 architectural dressing.

Run with blender -b -t 1 --python tools/blender/build_shinjuku_interior.py.
Blender coordinates are station ENU metres. Each level exports as one mesh
with face lighting in vertex colours and UVs for the shared GTEki graphic atlas.
"""
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from validate_glb import CONTRACT, encode_glb, parse_glb

OUT = Path(__file__).resolve().parents[2] / "stations/shinjuku/gteki/assets/look"
ASSET = "gteki_shinjuku_interior"
ATLAS_W, ATLAS_H = 1024, 768
CELL = 256
PAINT, CREAM, SHADOW = "e5e0d4", "ece7d8", "ada69a"
STEEL, DARK, MAGENTA, WOOD = "aab0ae", "3c4247", "9e4169", "bd936b"

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
root = bpy.data.objects.new(ASSET, None)
scene.collection.objects.link(root)


def linear(hex_color):
    srgb = bytes.fromhex(hex_color)
    return tuple((c / 255 / 12.92 if c <= 10 else ((c / 255 + .055) / 1.055) ** 2.4) for c in srgb)


class Batch:
    def __init__(self):
        self.xyz, self.faces, self.colors, self.uvs = [], [], [], []

    def face(self, points, color, uvs):
        self.faces.append(tuple(range(len(self.xyz), len(self.xyz) + len(points))))
        self.xyz.extend(points)
        self.colors.extend([(*color, 1)] * len(points))
        self.uvs.extend(uvs)

    def object(self, name):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.xyz, [], self.faces)
        mesh.update()
        colors = mesh.color_attributes.new(name="Finish", type="BYTE_COLOR", domain="CORNER")
        uv = mesh.uv_layers.new(name="Atlas")
        for i, (tint, point) in enumerate(zip(self.colors, self.uvs)):
            colors.data[i].color = tint
            uv.data[i].uv = point
        obj = bpy.data.objects.new(name, mesh)
        scene.collection.objects.link(obj)
        obj.parent = root


class Frame:
    """A local bay: x across the face, y inward, z up from the datum."""
    def __init__(self, batch, origin, across):
        self.batch, self.origin = batch, Vector(origin)
        self.u = Vector((across[0], across[1], 0)).normalized()
        self.v = Vector((-self.u.y, self.u.x, 0))

    def point(self, p):
        return self.origin + self.u * p[0] + self.v * p[1] + Vector((0, 0, p[2]))

    def box(self, center, dimensions, hex_color, bevel=0):
        body = bmesh.new()
        bmesh.ops.create_cube(body, size=1)
        for v in body.verts:
            v.co = [c + a * s for c, a, s in zip(center, v.co, dimensions)]
        if bevel:
            bmesh.ops.bevel(body, geom=list(body.edges), offset=bevel, segments=1, affect="EDGES")
        body.normal_update()
        color = linear(hex_color)
        for f in body.faces:
            # Soft face contrast gives the bevels and reveals depth without casting shadows.
            light = .91 + .08 * f.normal.z - .045 * f.normal.x - .025 * f.normal.y
            white = (CELL / (2 * ATLAS_W), 1 - CELL / (2 * ATLAS_H))
            self.batch.face([self.point(v.co) for v in f.verts], [c * light for c in color], [white] * len(f.verts))
        body.free()

    def graphic(self, slot, x, y, z, w, h, face="front"):
        if face == "floor":
            points = [(x-w/2, y-h/2, z), (x+w/2, y-h/2, z), (x+w/2, y+h/2, z), (x-w/2, y+h/2, z)]
        else:
            sign = -1 if face == "back" else 1
            points = [(x-sign*w/2, y, z-h/2), (x+sign*w/2, y, z-h/2), (x+sign*w/2, y, z+h/2), (x-sign*w/2, y, z+h/2)]
        a = (slot % 4) * CELL
        b = ATLAS_H - (slot // 4 + 1) * CELL
        u0, u1 = (a + 4) / ATLAS_W, (a + CELL - 4) / ATLAS_W
        v0, v1 = (b + 4) / ATLAS_H, (b + CELL - 4) / ATLAS_H
        self.batch.face([self.point(p) for p in points], [1, 1, 1], [(u0,v0), (u1,v0), (u1,v1), (u0,v1)])

    def box_sign(self, x, y, z, w, h, ceiling, front, back, metal=DARK):
        self.box((x,y,z), (w+.06,.095,h+.06), metal, .012)
        self.graphic(front, x, y-.049, z, w, h)
        self.graphic(back, x, y+.049, z, w, h, "back")
        lo = z + h/2
        for xrod in (x-w*.36, x+w*.36):
            self.box((xrod,y,(ceiling+lo)/2), (.022,.022,ceiling-lo), STEEL, .004)
            self.box((xrod,y,ceiling-.012), (.082,.082,.024), SHADOW, .005)

    def lightbox(self, slot, x, z, w, h, housing=DARK):
        self.box((x,-.027,z), (w+.072,.048,h+.072), housing, .008)
        self.box((x,-.051,z), (w+.026,.014,h+.026), STEEL, .003)
        self.graphic(slot, x, -.060, z, w, h)

    def floor_strip(self, length, depth=.29, offset=-.21):
        self.box((0,offset,.003), (length,depth,.006), "a59b8b")
        self.box((0,offset-depth/2+.02,.006), (length,.023,.002), "c3b5a1")


def wall(batch, a, b, z):
    across = Vector((b[0]-a[0], b[1]-a[1]))
    return Frame(batch, ((a[0]+b[0])/2, (a[1]+b[1])/2, z), across), across.length


b1 = Batch()
# Axis of the B1 connector from n:1ecbdf77 to n:9ff85d09. A central slot
# between the two halves preserves the existing longitudinal fixture run.
hall = Frame(b1, (-43.12,194.92,-7.8), (.347,-.938))
for s in (4.8, 8.6, 12.4, 16.2, 20):
    for side in (-1, 1):
        x = side * 2.97
        hall.box((x,s,3.00), (5.32,.37,.19), PAINT, .018)
        hall.box((x,s-.155,2.90), (5.20,.040,.035), SHADOW, .006)
        hall.box((x,s+.030,2.905), (5.00,.105,.027), CREAM, .008)
for x in (-5.55, 5.55):
    hall.box((x,12.4,3.025), (.23,15.5,.14), CREAM, .012)
    hall.box((x*1.002,12.4,2.945), (.042,15.28,.019), SHADOW, .004)
    hall.floor_strip(15.4,.22,x)
hall.box_sign(-.42, 6.35, 2.59, 2.52, .51, 3.10, 1, 2)
hall.box_sign(-.90, 13.60, 2.73, 2.35, .45, 3.10, 1, 2)

# E27 room and corridor faces, oriented to the public side.
for a,b,slot in [
    ((-22.011,192.042),(-26.277,190.751),3),
    ((-23.313,211.047),(-21.713,209.942),4),
    ((-15.37,196.92),(-15.42,194.03),4),
    ((-27.473,213.919),(-24.913,212.151),3),
    ((-14.87,189.57),(-25.91,186.24),3),
]:
    f, length = wall(b1, a, b, -7.8)
    f.floor_strip(length-.10)
    rail_ends = (-length/2+.08, length/2-.08)
    hydrant = length*.23
    runs = (rail_ends,) if slot == 4 else ((rail_ends[0], hydrant-.41), (hydrant+.41, rail_ends[1]))
    for start, end in runs:
        f.box(((start+end)/2,-.086,.79), (end-start,.043,.052), STEEL, .013)
    for x in (-length*.36,length*.36):
        f.box((x,-.037,.79), (.036,.076,.036), SHADOW, .005)
        f.box((x*1.31,-.026,1.11), (.073,.052,2.15), STEEL, .008)
    if slot == 4:
        f.lightbox(slot,0,1.68,1.06,1.25)
    else:
        f.lightbox(slot,-length*.18,1.67,min(1.94,length*.50),1.08)
        f.lightbox(9,hydrant,.98,.66,1.04,SHADOW)
b1.object("B1-interior")

b7 = Batch()
core, width = wall(b7, (-13.89,107.91), (-20.41,105.93), -42.87)
# Full face around the pre-existing identity sign and the magenta datum.
core.box((0,-.039,.093), (width-.05,.071,.186), "37393b", .009)
for x in (-2.68,-1.34,0,1.34,2.68):
    core.box((x,-.020,1.28), (1.28,.038,2.14), "dedcd5" if x else "e4e0d7", .010)
    core.box((x,-.026,2.93), (1.28,.048,1.24), "e5e3dd", .013)
for x in (-3.30,-2.01,-.67,.67,2.01,3.30):
    core.box((x,-.035,1.25), (.042,.036,2.12), STEEL, .006)
    core.box((x,-.041,2.94), (.035,.045,1.22), STEEL, .005)
core.box((0,-.043,2.305), (width-.16,.050,.074), MAGENTA, .004)
core.box((0,-.060,2.349), (width-.16,.025,.024), STEEL, .003)
core.box((0,-.038,3.54), (width-.12,.070,.067), SHADOW, .005)
core.lightbox(5,-1.26,1.86,2.76,.66)
core.lightbox(3,-1.26,.94,2.22,.98)
core.floor_strip(width-.09,.26,-.23)

# Fit a compact bench to the return. The seat projects 0.39 m from the wall.
side, _ = wall(b7, (-20.41,105.93), (-16.46,92.86), -42.87)
seat = -4.0
for x in (seat-.71,seat+.71):
    side.box((x,-.22,.205), (.068,.32,.41), STEEL, .012)
for i in range(4):
    side.box((seat,-.105-i*.081,.458), (1.74,.075,.050), WOOD, .013)
for z in (.62,.74):
    side.box((seat,-.07,z), (1.74,.043,.087), WOOD, .010)

# Screens sit over the two platform aisles rather than across the arrival path.
for x,y,across,front,back in [
    (-14.67,111.9,(-.957,-.29),6,7),
    (-21.2,108.6,(-.957,-.29),7,6),
    (-12.2,102.6,(-.957,-.29),7,6),
]:
    bay = Frame(b7, (x,y,-42.87), across)
    bay.box_sign(0,0,2.85,1.86,.46,3.6,front,back)

# Midpoints of existing screen-door leaf pairs at this core, with one metre
# of inset from the glass and the tactile band kept clear.
for x,y,across in [
    (-12.904,110.175,(-.290,-.957)), (-11.300,104.880,(-.290,-.957)),
    (-24.024,112.432,(.290,.957)), (-22.419,107.136,(.290,.957)),
    (-20.817,101.840,(.290,.957)),
]:
    door = Frame(b7, (x,y,-42.87), across)
    door.box((0,-1.095,.003), (1.10,.24,.006), "b7a99a")
    door.graphic(8,0,-1.095,.008,1.07,.22,"floor")
b7.object("B7-interior")

path = OUT / f"{ASSET}.glb"
bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", export_normals=False, export_animations=False)
doc, binary = parse_glb(path.read_bytes())
prims = [p for mesh in doc["meshes"] for p in mesh["primitives"]]
positions = [doc["accessors"][p["attributes"]["POSITION"]] for p in prims]
doc["nodes"][doc["scenes"][0]["nodes"][0]]["extras"] = {"gteki": {
    "contract": CONTRACT, "id": ASSET, "family": "interior", "variant": "B1-B7", "version": "0.1.0",
    "generator": "tools/blender/build_shinjuku_interior.py", "params": {"allow_below_floor": True},
    "bounds_m": {key: [fn(p[key][i] for p in positions) for i in range(3)] for key, fn in (("min",min),("max",max))},
    "triangles": sum(doc["accessors"][p["indices"]]["count"] // 3 for p in prims),
    "dimension_basis": "Shinjuku station layout", "fidelity": "original interpretation",
    "navigation": "render-only", "provenance": "Original procedural Blender art", "license": "CC-BY-4.0",
}}
path.write_bytes(encode_glb(doc, binary))
