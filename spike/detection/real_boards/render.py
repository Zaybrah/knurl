"""Blender: the darts, and how much light their shadow takes from the board, seen by the camera of the photo. Started by make.py.
usage: blender -b --factory-startup -P render.py -- <folder with job.json> <CPU|OPTIX|CUDA> [inside]

`inside` also draws the part of every point that is inside the board, as it was for models 0.4.0 and 0.5.0: see make.py.

For every picture it writes <name>.npz: `dart` (RGBA), `shade` (the light left on the board) and `level` (the light on a
grey board). The points, barrels and shafts are those of made_up/render.py; the flights are new.
"""
import json, math, os, sys, time
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ARGS = sys.argv[sys.argv.index("--") + 1:]
FOLDER, DEVICE = ARGS[0].replace("\\", "/").rstrip("/") + "/", ARGS[1]
FLIGHT = '''    sheet = material(tex=FOLDER + d["file"], rough=d["rough"], alpha=d["alpha"]); sheet.node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = .5
    outline = WING[d["shape"]] if d["shape"] in ("standard", "slim", "kite", "pear") else None; n, m = 20, 9
    for w, (lift, twist, wave, off) in enumerate(d["bend"]):
        v, f, uv = [], [], []
        for q in range(n + 1):
            t = q / n; edge = np.interp(t, [p[0] for p in outline], [p[1] for p in outline]) if outline else np.interp(t, [0, .3, .6, .85, 1], [0, .45, .9, 1, .8])
            for s in range(m):
                r = edge * s / (m - 1); y = lift * r * r + twist * r * (t - .5) * 2 + wave * math.sin(t * 6.3 + w) * r
                v.append(((d["shaft_r"] * .5 + r * d["flight_w"]) * MM, y * MM, (z + t * d["flight_len"]) * MM)); uv.append(((w + .02 + .96 * t) / 4, 1 - .02 - .96 * r))
        f = [(i * m + s, i * m + s + 1, (i + 1) * m + s + 1, (i + 1) * m + s) for i in range(n) for s in range(m - 1)]
        mesh(v, f, sheet, uv, smooth=True, world=M @ Matrix.Rotation(w * math.pi / 2 + math.radians(off), 4, "Z"))


'''
SRC = open(os.path.join(HERE, "../made_up/render.py"), encoding="utf8").read(); SRC = SRC[:SRC.index("    A, B = np.array(d[\"flight_col\"])")]
for a, b in (('material(d["barrel_col"], metal=d["metal"], rough=.4)', 'material(d["barrel_col"], metal=d["metal"], rough=.2)'), ("r *= .9\n", "r *= .86\n"), ("n, L, R = 40,", "n, L, R = 90,"), ('os.makedirs(W + kind + "/raw", exist_ok=True)', "")):
    assert SRC.count(a) == 1, a; SRC = SRC.replace(a, b)
sys.argv = ["render.py", "--", "x", "CYCLES", "0", "1"]
exec(SRC + FLIGHT)
if DEVICE != "CPU":
    prefs = bpy.context.preferences.addons["cycles"].preferences; prefs.compute_device_type = DEVICE; prefs.get_devices(); found = [d for d in prefs.devices if d.type == DEVICE]
    if not found: raise SystemExit(f"NO {DEVICE} CARD FOUND")
    for d in prefs.devices: d.use = d.type == DEVICE
    S.cycles.device = "GPU"; S.cycles.denoising_use_gpu = True; print("CARD", found[0].name, flush=True)
S.render.threads = 12; S.render.image_settings.file_format = "OPEN_EXR"; S.render.image_settings.color_mode = "RGBA"; S.render.image_settings.color_depth = "16"
# Metal needs something to reflect: a room with light and dark in it. Everything else gets even light.
nt = S.world.node_tree; even = nt.nodes["Background"]; even.inputs[0].default_value = (1, 1, 1, 1); new = nt.nodes.new
room, ramp, spots, where, turn, ray, mix = (new("ShaderNode" + x) for x in ("Background", "ValToRGB", "TexNoise", "TexCoord", "Mapping", "LightPath", "MixShader"))
spots.inputs["Scale"].default_value = 3.2; spots.inputs["Detail"].default_value = 1; ramp.color_ramp.elements[0].position = .47; ramp.color_ramp.elements[0].color = (.03, .03, .03, 1); ramp.color_ramp.elements[1].position = .56
for a, b in ((where.outputs["Generated"], turn.inputs["Vector"]), (turn.outputs["Vector"], spots.inputs["Vector"]), (spots.outputs[0], ramp.inputs[0]), (ramp.outputs[0], room.inputs[0]), (ray.outputs["Is Glossy Ray"], mix.inputs[0]), (even.outputs[0], mix.inputs[1]), (room.outputs[0], mix.inputs[2]), (mix.outputs[0], nt.nodes["World Output"].inputs[0])): nt.links.new(a, b)


def lamp(at, size, energy):
    l = bpy.data.lights.new("l", "POINT"); l.energy = energy; l.shadow_soft_size = size * MM; o = bpy.data.objects.new("l", l); S.collection.objects.link(o); o.location = Vector(at) * MM


def shot(side, samples, clear=False):
    S.render.resolution_x = S.render.resolution_y = side; S.cycles.samples = samples; S.render.film_transparent = clear; S.render.filepath = FOLDER + "now.exr"; bpy.ops.render.render(write_still=True)
    i = bpy.data.images.load(FOLDER + "now.exr"); i.colorspace_settings.is_data = True; v = np.empty(side * side * 4, np.float32); i.pixels.foreach_get(v); bpy.data.images.remove(i); return v.reshape(side, side, 4)[::-1]


def grow(x, n):
    """A small smooth picture, n times as large."""
    s = len(x); at = (np.arange(s * n) + .5) / n - .5; i = np.clip(np.floor(at).astype(int), 0, s - 2); f = np.clip(at - i, 0, 1); r = x[i] * (1 - f)[:, None] + x[i + 1] * f[:, None]; return r[:, i] * (1 - f) + r[:, i + 1] * f


t0, n = time.time(), 0
for s in json.load(open(FOLDER + "job.json")):
    done = FOLDER + s["name"] + ".npz"
    if os.path.exists(done): continue
    for o in list(bpy.data.objects): bpy.data.objects.remove(o)
    for group in (bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras, bpy.data.images):
        for x in list(group): group.remove(x)
    images.clear(); q = 700; board = mesh([(-q * MM, -q * MM, 0), (q * MM, -q * MM, 0), (q * MM, q * MM, 0), (-q * MM, q * MM, 0)], [(0, 1, 2, 3)], material((.5, .5, .5), rough=1), [(0, 0), (1, 0), (1, 1), (0, 1)])
    board.data.materials[0].node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 0; board.data.materials.append(material(tex=f"{FOLDER}{s['name']}-board.png", rough=.9))
    for j, d in enumerate(s["darts"]): dart(dict(d, file=f"{s['name']}-flight{j}.png"))
    darts = [o for o in bpy.data.objects if o != board]; A, R, t = np.array(s["K"]), np.array(s["R"]), np.array(s["t"]); eye = -R.T @ t
    cam = bpy.data.objects.new("c", bpy.data.cameras.new("c")); S.collection.objects.link(cam); S.camera = cam; to = np.eye(4); to[:3, :3] = R.T @ np.diag([1, -1, -1]); to[:3, 3] = eye * MM; cam.matrix_world = Matrix(to.tolist())
    c = cam.data; c.sensor_width = 36; c.lens = A[0, 0] * 36 / SIDE; c.shift_x = (SIDE / 2 - A[0, 2]) / SIDE; c.shift_y = (A[1, 2] - SIDE / 2) / SIDE; c.clip_start = .01; c.clip_end = 1000; S.render.resolution_x = S.render.resolution_y = SIDE; bpy.context.view_layer.update()
    for d, want in zip(s["darts"], s["xy"][4:]):
        v = world_to_camera_view(S, cam, Vector((d["x"] * MM, d["y"] * MM, 0))); off = max(abs(v[0] - want[0]), abs(1 - v[1] - want[1])) * SIDE
        if off > 1 + 2 * s["fit_px"]: raise SystemExit(f"{s['name']}: a tip is {off:.1f} px away from its label")
    l = s["lamp"]; ang = math.radians(l["angle"]); far = l["aside"]
    if l["kind"] == "ring":
        for k in range(16): lamp((far * math.sin(k * math.pi / 8), far * math.cos(k * math.pi / 8), l["height"]), l["size"], 562 * (far / 380) ** 2)
    elif l["kind"] == "flash": lamp(eye + R.T @ np.array([math.sin(ang) * far, -math.cos(ang) * far, 0]), l["size"], 10000 * (np.linalg.norm(eye) / 1000) ** 2)
    else: at = np.array([math.sin(ang) * far, math.cos(ang) * far, l["height"]]); lamp(at, l["size"], 10000 * (np.linalg.norm(at) / 1000) ** 2)
    # How much light the lamps give on the board, so that the even light gets exactly its share.
    even.inputs[1].default_value = room.inputs[1].default_value = 0; board.data.polygons[0].material_index = 0; board.visible_camera = True
    for o in darts: o.hide_render = True
    lit = shot(100, 16)[..., 0]; x, y = np.clip(np.array(s["xy"][:4]).mean(0) * 100, 8, 91).astype(int); lit = float(np.median(lit[y - 6:y + 7, x - 6:x + 7]))
    if lit <= 0: raise SystemExit(f"{s['name']}: no light on the board")
    glow = 2 * lit * l["ambient"] / (1 - l["ambient"]); even.inputs[1].default_value = glow; room.inputs[1].default_value = 1.5 * (lit + .5 * glow); turn.inputs["Location"].default_value = [(s["seed"] >> k) % 97 / 7 for k in (0, 7, 14)]
    level = grow(shot(200, 32)[..., :3].mean(2), SIDE // 200)
    for o in darts: o.hide_render = False; o.visible_camera = False
    shade = np.clip(shot(SIDE, 48)[..., :3].mean(2) / np.maximum(level, 1e-6), 0, 1); board.data.polygons[0].material_index = 1; board.visible_camera = False
    for o in darts: o.visible_camera = True
    # The board isn't in this picture, but it still has to hide what is inside it.
    if "inside" not in ARGS[2:]: board.visible_camera = board.is_holdout = True
    np.savez(done[:-4] + ".part.npz", dart=shot(SIDE, 48, clear=True).astype(np.float16), shade=shade.astype(np.float16), level=level.astype(np.float16)); os.replace(done[:-4] + ".part.npz", done); n += 1
print("DONE", n, f"{(time.time() - t0) / max(1, n):.2f} s each", flush=True)
