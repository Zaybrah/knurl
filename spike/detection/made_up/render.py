"""Blender: makes the pictures of scenes.json. usage: blender -b --factory-startup -P render.py -- <folder: train, check or another> <engine> <from> <to> [stop at HH:MM]

One unit is 100 mm; the board lies in the plane z = 0 with the 20 up (+y) and the player at +z. Skips what is there
already, so it can be started again. Labels: the four calibration points and the tips, as DeepDarts has them.
"""
import ctypes, datetime, json, math, os, shutil, sys, tempfile, time
import bpy
import numpy as np
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Matrix, Vector

W = os.environ.get("KNURL_MADE_UP", os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../../knurl-work/synth")).replace("\\", "/") + "/"
a = sys.argv[sys.argv.index("--") + 1:]
kind, engine, first, last = a[0], a[1], int(a[2]), int(a[3])
until = a[4] if len(a) > 4 else None
SIDE, MM = 800, .01
KEEP = float(os.environ.get("KNURL_KEEP_GB", "30"))  # stops when less than this is free on the disk
os.makedirs(W + kind + "/raw", exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
S.render.engine = engine
S.render.resolution_x = S.render.resolution_y = SIDE
S.render.image_settings.file_format = "PNG"; S.render.image_settings.compression = 15
S.view_settings.view_transform = "Standard"
if engine == "CYCLES":
    S.cycles.samples = 40; S.cycles.use_denoising = True; S.cycles.max_bounces = 4; S.cycles.transparent_max_bounces = 12
    S.render.threads_mode = "FIXED"; S.render.threads = 10; S.render.use_persistent_data = False
else:
    S.eevee.taa_render_samples = 24; S.eevee.use_shadows = True
    if "shadow_pool_size" in S.eevee.bl_rna.properties: S.eevee.shadow_pool_size = os.environ.get("KNURL_SHADOW_POOL", "512")
S.world = bpy.data.worlds.new("w"); S.world.use_nodes = True
images = {}


def image(path):
    if path not in images:
        if len(images) > 30:
            old = images.pop(next(iter(images))); bpy.data.images.remove(old)
        images[path] = bpy.data.images.load(path)
    return images[path]


def material(col=None, tex=None, metal=0., rough=.6, alpha=1., cols=None):
    m = bpy.data.materials.new("m"); m.use_nodes = True; nt = m.node_tree; p = nt.nodes["Principled BSDF"]
    p.inputs["Metallic"].default_value = metal; p.inputs["Roughness"].default_value = rough; p.inputs["Alpha"].default_value = alpha
    if tex:
        t = nt.nodes.new("ShaderNodeTexImage"); t.image = image(tex); t.extension = "REPEAT"; nt.links.new(t.outputs["Color"], p.inputs["Base Color"])
    elif cols:
        v = nt.nodes.new("ShaderNodeVertexColor"); v.layer_name = "c"; nt.links.new(v.outputs["Color"], p.inputs["Base Color"])
    else: p.inputs["Base Color"].default_value = (*col, 1)
    p.inputs["Specular IOR Level"].default_value = .25 if tex else .5
    return m


def mesh(verts, faces, mat, uv=None, cols=None, smooth=False, world=None):
    me = bpy.data.meshes.new("x"); me.from_pydata([tuple(v) for v in verts], [], faces); me.materials.append(mat)
    if uv is not None:
        l = me.uv_layers.new()
        for loop in me.loops: l.data[loop.index].uv = uv[loop.vertex_index]
    if cols is not None:
        c = me.color_attributes.new("c", "FLOAT_COLOR", "POINT")
        for i, v in enumerate(cols): c.data[i].color = (*v, 1)
    if smooth: me.shade_smooth()
    o = bpy.data.objects.new("x", me); S.collection.objects.link(o)
    if world is not None: o.matrix_world = world
    return o


def disc(r0, r1, z, mat, uv, n=128):
    v, f, t = [], [], []
    for r in (r0, r1):
        for k in range(n):
            x, y = r * math.sin(2 * math.pi * k / n), r * math.cos(2 * math.pi * k / n); v.append((x * MM, y * MM, z * MM)); t.append(uv(x, y))
    for k in range(n): f.append((k, n + k, n + (k + 1) % n, (k + 1) % n)[::-1])
    return mesh(v, f, mat, t)


def turned(profile, mat, world, n=20):
    """A round body around z from (z, radius) pairs."""
    v = [(r * MM * math.cos(2 * math.pi * k / n), r * MM * math.sin(2 * math.pi * k / n), z * MM) for z, r in profile for k in range(n)]
    f = [(i * n + k, i * n + (k + 1) % n, (i + 1) * n + (k + 1) % n, (i + 1) * n + k) for i in range(len(profile) - 1) for k in range(n)]
    f += [tuple(range(n))[::-1], tuple(range((len(profile) - 1) * n, len(profile) * n))]
    return mesh(v, f, mat, smooth=True, world=world)


# Half a wing: along the shaft from 0 (front) to 1 (back), and how far out.
WING = {"standard": [(0, 0), (.22, .75), (.34, 1), (.86, 1), (1, .72), (1, 0)], "slim": [(0, 0), (.25, .55), (.4, .66), (.9, .66), (1, .5), (1, 0)], "kite": [(0, 0), (.42, 1), (1, .3), (1, 0)],
        "pear": [(0, 0), (.2, .4), (.45, .85), (.65, 1), (.85, .92), (1, .55), (1, 0)], "fantail": [(0, 0), (.3, .3), (.8, 1), (1, 1), (.93, 0)], "heart": [(0, 0), (.25, .6), (.55, 1), (.85, .95), (1, .6), (.88, 0)]}


def dart(d):
    yaw, pitch = math.radians(d["yaw"]), math.radians(d["pitch"])
    axis = Vector((math.sin(yaw), math.sin(pitch), math.cos(yaw) * math.cos(pitch))).normalized()
    turn = Vector((0, 0, 1)).rotation_difference(axis).to_matrix().to_4x4()
    M = Matrix.Translation((d["x"] * MM, d["y"] * MM, 0)) @ turn @ Matrix.Rotation(math.radians(d["roll"]), 4, "Z")
    z = d["point"] - d["depth"]
    turned([(-d["depth"], .15), (0, .8), (3, 1.1), (z, 1.15)], material(tuple(d["point_col"]) if "point_col" in d else (.05, .05, .05) if d["point_dark"] else (.6, .6, .6), metal=.9, rough=.35), M, 12)
    n, L, R = 40, d["barrel"], d["barrel_r"]; prof = []
    for k in range(n + 1):
        t = k / n; r = {"straight": min(1, .62 + t * 6, .7 + (1 - t) * 5), "bomb": .62 + .38 * math.sin(math.pi * min(1, .12 + t * .95)), "torpedo": min(1, .6 + t * 3) * (1 - .3 * max(0, t - .3))}[d["taper"]]
        if d["rings"] and .15 < t < .85 and int(t * d["rings"] * 2) % 2: r *= .9
        prof.append((z + t * L, R * r))
    turned(prof, material(d["barrel_col"], metal=d["metal"], rough=.4), M); z += L
    turned([(z, d["shaft_r"]), (z + d["shaft"], d["shaft_r"] * .85)], material(d["shaft_col"], metal=d["shaft_metal"], rough=.35), M, 14)
    z += d["shaft"] - d["flight_len"] * .35
    A, B = np.array(d["flight_col"]), np.array(d["flight_col2"]); mat = material(cols=True, rough=d["rough"], alpha=d["alpha"])
    outline = WING[d["shape"]]; steps = 7
    for w in range(4):
        v, f, c = [], [], []
        for q in range(steps + 1):
            t = q / steps; edge = np.interp(t, [p[0] for p in outline], [p[1] for p in outline]) if d["shape"] not in ("fantail", "heart") else np.interp(t, [0, .3, .6, .85, 1], [0, .45, .9, 1, .8])
            for s in range(5):
                r = edge * s / 4; v.append(((d["shaft_r"] * .5 + r * d["flight_w"]) * MM, 0, (z + t * d["flight_len"]) * MM))
                mix = {"plain": 0, "halves": float(w % 2), "stripe": float(int(t * 6) % 2), "edge": float(s >= 3), "fade": t}[d["pattern"]]; c.append(tuple(A * (1 - mix) + B * mix))
        f = [(i * 5 + s, i * 5 + s + 1, (i + 1) * 5 + s + 1, (i + 1) * 5 + s) for i in range(steps) for s in range(4)]
        mesh(v, f, mat, cols=c, world=M @ Matrix.Rotation(w * math.pi / 2, 4, "Z"))


def warm(k):
    """A lamp's colour from its temperature, roughly."""
    t = (k - 2600) / 4200; return (1, .62 + .36 * t, .34 + .66 * t)


def build(s):
    for o in list(bpy.data.objects): bpy.data.objects.remove(o)
    for group in (bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras):
        for x in list(group): group.remove(x)
    d = W + kind + "/"; tex = material(tex=f"{d}board{s['board']:04d}.jpg", rough=s["gloss"]); uv = lambda x, y: (.5 + x / 700, .5 + y / 700)
    disc(0.01, 225.5, 0, tex, uv); back = -38
    if s["surround"]: disc(224, s["surround"], -3, tex, uv)
    turned([(back, s["surround"] or 225.5), (-3.2 if s["surround"] else -.2, s["surround"] or 225.5)], material(tuple(s["rim"]), rough=.9), Matrix.Identity(4), 96)
    q = 3000; mesh([(-q * MM, -q * MM, back * MM), (q * MM, -q * MM, back * MM), (q * MM, q * MM, back * MM), (-q * MM, q * MM, back * MM)], [(0, 1, 2, 3)], material(tex=f"{d}wall{s['wall']:03d}.jpg", rough=.9), [(0, 0), (8, 0), (8, 8), (0, 8)])
    for x in s["darts"]: dart(x)
    cam = bpy.data.objects.new("c", bpy.data.cameras.new("c")); S.collection.objects.link(cam); S.camera = cam
    t, b = math.radians(s["tilt"]), math.radians(s["side"]); at = Vector((math.sin(t) * math.sin(b), math.sin(t) * math.cos(b), math.cos(t))) * s["dist"] * MM
    # Held upright, whichever side it stands on.
    fwd = -at.normalized(); right = fwd.cross(Vector((0, 1, 0))).normalized(); up = right.cross(fwd)
    rot = Matrix((right, up, -fwd)).transposed().to_4x4() @ Matrix.Rotation(math.radians(s["roll"]), 4, "Z")
    cam.matrix_world = Matrix.Translation(at) @ rot; cam.data.sensor_width = 36; cam.data.lens = 50; cam.data.clip_end = 500; cam.data.clip_start = .01
    bpy.context.view_layer.update()
    cal = [Vector((1.70 * math.sin(math.radians(g)), 1.70 * math.cos(math.radians(g)), 0)) for g in (-9, 171, 261, 81)]
    see = lambda p: np.array(world_to_camera_view(S, cam, p)[:2]) - .5
    # As the page cuts it: the farthest calibration point at 37.7% of the side.
    cam.data.lens *= .377 / max(np.hypot(*see(p)) for p in cal) * s["zoom"]; cam.data.shift_x, cam.data.shift_y = s["off"]
    bpy.context.view_layer.update()
    for l in s["lamps"]:
        L = bpy.data.lights.new("l", "POINT"); L.energy = 1000 * l["power"] * 10; L.shadow_soft_size = l["size"] * MM; L.color = warm(l["kelvin"])
        o = bpy.data.objects.new("l", L); S.collection.objects.link(o); o.location = at + right * .25 + up * .3 if l.get("flash") else Vector(l["at"]) * MM
    bg = S.world.node_tree.nodes["Background"]; bg.inputs[0].default_value = (1, .96, .9, 1); bg.inputs[1].default_value = s["ambient"]
    out = lambda p: [float(v) for v in (lambda c: (c[0], 1 - c[1]))(world_to_camera_view(S, cam, p))]
    return [out(p) for p in cal] + [out(Vector((x["x"] * MM, x["y"] * MM, 0))) for x in s["darts"]]


def render():
    """Renders, and tells whether Blender left out shadows. It only says so in its own output, not to Python."""
    sys.stdout.flush(); flush = ctypes.CDLL("ucrtbase" if os.name == "nt" else None).fflush; flush(None)
    keep = [os.dup(1), os.dup(2)]
    with tempfile.TemporaryFile() as f:
        for fd in (1, 2): os.dup2(f.fileno(), fd)
        try: bpy.ops.render.render(write_still=True)
        finally:
            sys.stdout.flush(); flush(None)
            for fd, k in zip((1, 2), keep): os.dup2(k, fd); os.close(k)
        f.seek(0); return b"Shadow buffer full" in f.read()


scenes = json.load(open(W + kind + "/scenes.json"))[first:last]
t0, made, dim = time.time(), 0, 0
for s in scenes:
    png, lab = f"{W}{kind}/raw/{s['name']}.png", f"{W}{kind}/raw/{s['name']}.json"
    if os.path.exists(lab): continue
    if until:
        h, m = map(int, until.split(":")); now = datetime.datetime.now()
        if (now.hour * 60 + now.minute - h * 60 - m) % 1440 < 720: print("STOP: it is", until); break
    if shutil.disk_usage(W).free < KEEP * 1e9: print(f"STOP: less than {KEEP:g} GB free"); break
    xy = build(s); S.render.filepath = png; lost = render(); dim += lost
    json.dump({"xy": xy, "scene": {k: s[k] for k in ("tilt", "side", "dist", "light", "seed", "dark") if k in s}, "shadows_missing": lost}, open(lab + ".tmp", "w")); os.replace(lab + ".tmp", lab)
    made += 1
    if made % 25 == 0 or made < 4: print(f"MADE {made} {(time.time() - t0) / made:.2f} s each", flush=True)
print("DONE", made, f"{(time.time() - t0) / max(1, made):.2f} s each, {dim} with missing shadows", flush=True)
