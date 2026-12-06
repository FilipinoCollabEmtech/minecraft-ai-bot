"""Build a prismarine-style block atlas + resolved model data from minecraft-assets.

Usage:
  python tools/build_atlas.py <minecraft-assets-data-dir> <output-dir>

Input is e.g. data/26.1 from PrismarineJS/minecraft-assets.
Outputs textures.png and blockStates.js (window.BLOCK_STATES = ...).
"""
import json
import math
import pathlib
import sys
from PIL import Image, ImageDraw


def next_power_of_two(n):
    if n <= 1:
        return 1
    n -= 1
    n |= n >> 1
    n |= n >> 2
    n |= n >> 4
    n |= n >> 8
    n |= n >> 16
    return n + 1


def clean_name(name):
    if not isinstance(name, str):
        return None
    name = name.split(":", 1)[-1]
    if "/" in name:
        name = name.rsplit("/", 1)[-1]
    return name


def unwrap_texture(ref):
    if isinstance(ref, dict):
        return ref.get("sprite")
    return ref


def build_atlas(blocks_dir):
    files = sorted(p for p in blocks_dir.glob("*.png"))
    tiles = []
    for path in files:
        img = Image.open(path).convert("RGBA")
        # Animated textures are vertical strips; keep the first frame only.
        frame_h = min(img.width, img.height)
        img = img.crop((0, 0, img.width, frame_h))
        tiles.append({"name": path.stem, "img": img, "w": img.width, "h": frame_h})

    missing = Image.new("RGBA", (16, 16), (255, 0, 255, 255))
    d = ImageDraw.Draw(missing)
    d.rectangle((0, 0, 15, 15), outline=(0, 0, 0, 255))
    tiles.insert(0, {"name": "missing", "img": missing, "w": 16, "h": 16})

    area = sum(t["w"] * t["h"] for t in tiles)
    max_w = max(t["w"] for t in tiles)
    width = next_power_of_two(max(max_w, math.ceil(math.sqrt(area))))
    tiles.sort(key=lambda t: -t["h"])

    shelf_x = shelf_y = shelf_h = 0
    for tile in tiles:
        if shelf_x + tile["w"] > width:
            shelf_x = 0
            shelf_y += shelf_h
            shelf_h = 0
        tile["x"] = shelf_x
        tile["y"] = shelf_y
        shelf_x += tile["w"]
        shelf_h = max(shelf_h, tile["h"])
    height = next_power_of_two(shelf_y + shelf_h)

    atlas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    index = {}
    for tile in tiles:
        atlas.paste(tile["img"], (tile["x"], tile["y"]))
        index[tile["name"]] = {
            "u": tile["x"] / width,
            "v": tile["y"] / height,
            "su": tile["w"] / width,
            "sv": tile["h"] / height,
        }
    return atlas, index


def load_models(path):
    return json.loads(pathlib.Path(path).read_text(encoding="utf-8"))


def get_model(name, models, atlas_index, cache, stack=()):
    name = clean_name(name)
    if name in cache:
        return cache[name]
    if name in stack or name not in models:
        return {"textures": {}, "elements": []}

    raw = models[name]
    textures = {}
    elements = []
    axes = {}
    ao = raw.get("ambientocclusion", True)

    if raw.get("parent"):
        parent = get_model(raw["parent"], models, atlas_index, cache, stack + (name,))
        textures.update(parent.get("textures", {}))
        elements = parent.get("elements", [])
        axes.update(parent.get("axes", {}))

    for key, value in raw.get("textures", {}).items():
        value = unwrap_texture(value)
        while isinstance(value, str) and value.startswith("#"):
            value = unwrap_texture(raw.get("textures", {}).get(value[1:]))
        clean = clean_name(value)
        if clean in atlas_index:
            textures[key] = atlas_index[clean]

    if "elements" in raw:
        elements = raw["elements"]
    for axis in ("x", "y", "z"):
        if axis in raw:
            axes[axis] = raw[axis]

    resolved_faces = []
    for element in elements:
        faces = {}
        for face_name, face in (element.get("faces") or {}).items():
            ref = unwrap_texture(face.get("texture"))
            uv_tex = None
            if isinstance(ref, str) and ref.startswith("#"):
                uv_tex = textures.get(ref[1:])
            elif clean_name(ref) in atlas_index:
                uv_tex = atlas_index[clean_name(ref)]
            if not uv_tex:
                continue

            frm = element.get("from", [0, 0, 0])
            to = element.get("to", [16, 16, 16])
            uv = face.get("uv") or {
                "north": [to[0], 16 - to[1], frm[0], 16 - frm[1]],
                "east": [frm[2], 16 - to[1], to[2], 16 - frm[1]],
                "south": [frm[0], 16 - to[1], to[0], 16 - frm[1]],
                "west": [frm[2], 16 - to[1], frm[2], 16 - frm[1]],
                "up": [frm[0], frm[2], to[0], to[2]],
                "down": [to[0], frm[2], frm[0], to[2]],
            }[face_name]

            tex = {
                "u": uv_tex["u"] + uv[0] * uv_tex["su"] / 16,
                "v": uv_tex["v"] + uv[1] * uv_tex["sv"] / 16,
                "su": (uv[2] - uv[0]) * uv_tex["su"] / 16,
                "sv": (uv[3] - uv[1]) * uv_tex["sv"] / 16,
                "bu": uv_tex["u"] + uv_tex["su"] / 2,
                "bv": uv_tex["v"] + uv_tex["sv"] / 2,
            }
            out = {"texture": tex}
            if "tintindex" in face:
                out["tintindex"] = face["tintindex"]
            if "cullface" in face:
                out["cullface"] = face["cullface"]
            if "rotation" in face:
                out["rotation"] = face["rotation"]
            faces[face_name] = out

        resolved_faces.append({
            "from": element.get("from", [0, 0, 0]),
            "to": element.get("to", [16, 16, 16]),
            "faces": faces,
        })

    model = {"textures": textures, "elements": resolved_faces, "ao": ao, "axes": axes}
    cache[name] = model
    return model


def first_variant(state):
    if not state:
        return None
    if "variants" in state:
        values = list(state["variants"].values())
        if not values:
            return None
        value = values[0]
        return value[0] if isinstance(value, list) else value
    if "multipart" in state:
        for part in state["multipart"]:
            apply = part.get("apply")
            if isinstance(apply, list):
                return apply[0] if apply else None
            return apply
    return None


def main():
    if len(sys.argv) != 3:
        raise SystemExit("usage: build_atlas.py <assets-dir> <output-dir>")
    src = pathlib.Path(sys.argv[1])
    out = pathlib.Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)

    atlas, atlas_index = build_atlas(src / "blocks")
    atlas.save(out / "textures.png")

    models = load_models(src / "blocks_models.json")
    states = load_models(src / "blocks_states.json")
    cache = {}
    resolved = {}
    for name, state in states.items():
        variant = first_variant(state)
        model_name = variant.get("model") if variant else None
        if not model_name:
            continue
        model = get_model(model_name, models, atlas_index, cache)
        resolved[name] = {
            "variants": {"": [{"model": {
                "elements": model["elements"],
                "textures": model["textures"],
                "axes": model.get("axes", {}),
            }}]}
        }

    (out / "blockStates.js").write_text(
        "window.BLOCK_STATES = " + json.dumps(resolved, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )
    print(f"atlas={atlas.width}x{atlas.height} tiles={len(atlas_index)} blocks={len(resolved)}")


if __name__ == "__main__":
    main()
