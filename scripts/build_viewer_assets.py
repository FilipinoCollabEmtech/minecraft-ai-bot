#!/usr/bin/env python3
"""Build the World Viewer's block atlas from a Minecraft client jar.

The viewer used assets baked for an older release, so every block added since
then rendered as a flat colour. This script reads the client jar the server
itself runs and writes the same two files the viewer already loads:

    viewer/assets/textures.png     16px tile atlas
    viewer/assets/blockStates.js   window.BLOCK_STATES = { ... }

It keeps the format the current renderer expects: one representative state per
block, resolved model parents, face UVs expressed inside a tile cell, and
`tintindex`/`rotation`/`cullface` passed through untouched.

Usage:
    python scripts/build_viewer_assets.py --jar client.jar --out viewer/assets

The jar can be fetched from Mojang's version manifest for the server version
(see the README's "Textures and models" section).
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import sys
import zipfile
from collections import OrderedDict

try:
    from PIL import Image
except ImportError:  # pragma: no cover - Pillow is present on this machine
    sys.exit("Pillow is required: python -m pip install pillow")

TILE = 16
ATLAS_COLS = 64
NS = "minecraft:"
MISSING_COLOR = (255, 0, 255, 255)


def asset_name(value: str) -> str:
    value = value.strip()
    if value.startswith("#"):
        return value
    if value.startswith(NS):
        value = value[len(NS):]
    return value


def model_path(name: str) -> str:
    name = asset_name(name)
    return f"assets/minecraft/models/{name}.json" if "/" in name else f"assets/minecraft/models/block/{name}.json"


def blockstate_path(name: str) -> str:
    return f"assets/minecraft/blockstates/{asset_name(name)}.json"


def texture_path(name: str) -> str:
    name = asset_name(name)
    if not name.startswith(("block/", "item/")):
        name = "block/" + name
    return f"assets/minecraft/textures/{name}.png"


class Jar:
    def __init__(self, path: str):
        self.zip = zipfile.ZipFile(path)
        self.names = set(self.zip.namelist())

    def json(self, path: str):
        if path not in self.names:
            return None
        with self.zip.open(path) as handle:
            return json.load(handle)

    def read(self, path: str):
        if path not in self.names:
            return None
        with self.zip.open(path) as handle:
            return handle.read()

    def close(self):
        self.zip.close()


def load_model(jar: Jar, name: str, seen: set[str] | None = None):
    """Resolve a model's parent chain into (found, elements, textures).

    `elements` comes from the most specific model that declares them; textures
    are merged parent-first so a child's entry wins. `found` is separate from
    `elements`: many block entities (chests, shulker boxes, banners) have a
    model with a `particle` texture and no elements, which the renderer draws
    as a textured box. Only a genuinely missing model gets a flat colour.
    """
    seen = seen or set()
    key = asset_name(name)
    if key in seen or len(seen) > 24:
        return False, None, {}
    seen.add(key)

    data = jar.json(model_path(key))
    if data is None:
        return False, None, {}

    elements = data.get("elements")
    textures = {}
    parent = data.get("parent")
    if parent:
        _, parent_elements, parent_textures = load_model(jar, parent, seen)
        textures.update(parent_textures)
        if elements is None:
            elements = parent_elements

    for variable, value in (data.get("textures") or {}).items():
        if isinstance(value, str):
            textures[variable] = value
    return True, elements, textures


def resolve_texture(textures: dict, value: str, depth: int = 0) -> str | None:
    if not isinstance(value, str) or depth > 24:
        return None
    if value.startswith("#"):
        return resolve_texture(textures, textures.get(value[1:]), depth + 1)
    # A handful of 26.3 models name the variable directly (`"texture": "all"`)
    # instead of `#all`. Treat a value that matches a texture variable as one.
    if value in textures:
        return resolve_texture(textures, textures[value], depth + 1)
    return asset_name(value)


def choose_variant(state: dict):
    """The one state the renderer will ever use, with its model and rotation."""
    variants = state.get("variants")
    if isinstance(variants, dict):
        preferred = (
            variants.get("")
            or variants.get("axis=y")
            or variants.get("snowy=false")
            or variants.get("half=bottom,shape=straight")
            or variants.get("type=bottom")
            or next(iter(variants.values()), None)
        )
        if isinstance(preferred, list):
            preferred = preferred[0] if preferred else None
        if isinstance(preferred, dict):
            return {
                "model": preferred.get("model"),
                "x": preferred.get("x"),
                "y": preferred.get("y"),
            }

    multipart = state.get("multipart")
    if isinstance(multipart, list) and multipart:
        part = next((p for p in multipart if "when" not in p), multipart[0])
        apply = part.get("apply")
        if isinstance(apply, list):
            apply = apply[0] if apply else None
        if isinstance(apply, dict):
            return {
                "model": apply.get("model"),
                "x": apply.get("x"),
                "y": apply.get("y"),
            }
    return None


class Atlas:
    def __init__(self):
        self.keys: list[str] = []
        self.index: dict[str, int] = {}
        self.images: dict[str, Image.Image] = {}
        self.missing: set[str] = set()
        self.scaled: set[str] = set()
        self.animated: set[str] = set()

    def add(self, key: str, jar: Jar):
        if key in self.index:
            return
        path = texture_path(key)
        data = jar.read(path)
        if data is None:
            self.missing.add(key)
            image = Image.new("RGBA", (TILE, TILE), MISSING_COLOR)
            # A small checker so a genuinely unknown texture is obvious.
            for y in range(0, TILE, 8):
                for x in range(0, TILE, 8):
                    if (x // 8 + y // 8) % 2 == 0:
                        for yy in range(y, y + 8):
                            for xx in range(x, x + 8):
                                image.putpixel((xx, yy), (24, 24, 24, 255))
        else:
            source = Image.open(io.BytesIO(data))
            source.load()
            source = source.convert("RGBA")
            width, height = source.size
            if height > width and height % width == 0:
                source = source.crop((0, 0, width, width))
                self.animated.add(key)
            if source.size != (TILE, TILE):
                source = source.resize((TILE, TILE), Image.Resampling.NEAREST)
                self.scaled.add(key)
            image = source
        self.index[key] = len(self.keys)
        self.keys.append(key)
        self.images[key] = image

    def layout(self):
        cols = ATLAS_COLS
        rows = max(1, math.ceil(len(self.keys) / cols))
        rows = 1 << (rows - 1).bit_length()  # square-ish power of two
        return cols, rows

    def save(self, path: str):
        cols, rows = self.layout()
        atlas = Image.new("RGBA", (cols * TILE, rows * TILE), (0, 0, 0, 0))
        for i, key in enumerate(self.keys):
            tx, ty = i % cols, i // cols
            atlas.paste(self.images[key], (tx * TILE, ty * TILE))
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        atlas.save(path, optimize=True)
        return cols, rows


def uv_for(base_u, base_v, tile_su, tile_sv, uv):
    """Turn a model's 0..16 UV rect into an atlas rect inside one tile."""
    if not uv:
        return {
            "u": base_u,
            "v": base_v,
            "su": tile_su,
            "sv": tile_sv,
        }
    a, b, c, d = (float(v) for v in uv)
    return {
        "u": base_u + (a / 16.0) * tile_su,
        "v": base_v + (b / 16.0) * tile_sv,
        "su": ((c - a) / 16.0) * tile_su,
        "sv": ((d - b) / 16.0) * tile_sv,
    }


CHEST_SKINS = OrderedDict(
    chest="chest_normal",
    trapped_chest="chest_trapped",
    ender_chest="chest_ender",
)

# Entity skins the viewer's hand-built mob models use. Names are the atlas keys
# `entities.js` exposes; the chests share the same folder.
ENTITY_SKINS = OrderedDict([
    ("zombie", "zombie/zombie.png"),
    ("drowned", "zombie/drowned.png"),
    ("enderman", "enderman/enderman.png"),
    ("skeleton", "skeleton/skeleton.png"),
    ("creeper", "creeper/creeper.png"),
    ("spider", "spider/spider.png"),
    ("cow", "cow/cow_temperate.png"),
    ("pig", "pig/pig_temperate.png"),
    ("sheep", "sheep/sheep.png"),
    ("sheep_wool", "sheep/sheep_wool.png"),
    ("chicken", "chicken/chicken_temperate.png"),
    ("slime", "slime/slime.png"),
    ("squid", "squid/squid.png"),
    ("glow_squid", "squid/glow_squid.png"),
    ("dolphin", "dolphin/dolphin.png"),
    ("bat", "bat/bat.png"),
    ("cod", "fish/cod.png"),
    ("nautilus", "nautilus/nautilus.png"),
    ("chest_normal", "chest/normal.png"),
    ("chest_trapped", "chest/trapped.png"),
    ("chest_ender", "chest/ender.png"),
])

SKIN_SIZE = 64  # every chest skin and most mob skins are 64x64 or 64x32


def skin_face_rects(u: int, v: int, w: int, h: int, d: int):
    """Vanilla box unwrap in skin pixels: face name -> (x, y, w, h).

    Same layout `ModelPart.addBox` uses, so the chest elements below address
    `entity/chest/*.png` exactly the way the game does.
    """
    return OrderedDict([
        ("up", (u + d, v, w, d)),
        ("down", (u + d + w, v, w, d)),
        ("east", (u, v + d, d, h)),
        ("north", (u + d, v + d, w, h)),
        ("west", (u + d + w, v + d, d, h)),
        ("south", (u + d + w + d, v + d, w, h)),
    ])


def skin_element(box_from, box_to, u, v, skin=SKIN_SIZE):
    width = box_to[0] - box_from[0]
    height = box_to[1] - box_from[1]
    depth = box_to[2] - box_from[2]
    faces = OrderedDict()
    for face_name, (x, y, w, h) in skin_face_rects(u, v, width, height, depth).items():
        faces[face_name] = {"texture": OrderedDict(
            u=x / skin, v=y / skin, su=w / skin, sv=h / skin
        )}
    return OrderedDict([("from", list(box_from)), ("to", list(box_to)), ("faces", faces)])


def chest_model(skin: str):
    """A closed chest: 14/16 block base, 5px lid and the front latch.

    Chests are block entities with `builtin/entity` models, so the jar's block
    models have no elements at all and used to render as a full cube of the
    particle texture. `viewer.js` sees `skin` and materials the geometry with
    the same PNG the game uses.

    Boxes and texture offsets are the 26.3 `ChestModel.createSingleBodyLayer()`
    values, already in the viewer's y-up block pixels (vanilla renders this
    model without a y flip). The latch is its own 2x4x1 box on the +Z front, so
    omitting it left a chest with a blank lid.
    """
    return OrderedDict([
        ("skin", skin),
        ("textures", OrderedDict()),
        ("elements", [
            skin_element((1, 0, 1), (15, 10, 15), 0, 19),
            skin_element((1, 9, 1), (15, 14, 15), 0, 0),
            # Vanilla pose (0, 9, 1) + box (7, -2, 14) size (2, 4, 1).
            skin_element((7, 7, 15), (9, 11, 16), 0, 0),
        ]),
    ])


ENTITY_PREFIX = "assets/minecraft/textures/entity/"

# Vanilla HUD icons for the health/food meters. The jar's 26.3 sprites replace
# the older grey hearts the viewer shipped with.
HUD_ICONS = OrderedDict([
    ("heart_empty", "gui/sprites/hud/heart/container.png"),
    ("heart_full", "gui/sprites/hud/heart/full.png"),
    ("heart_half", "gui/sprites/hud/heart/half.png"),
    ("food_empty", "gui/sprites/hud/food_empty.png"),
    ("food_full", "gui/sprites/hud/food_full.png"),
    ("food_half", "gui/sprites/hud/food_half.png"),
])


def bake_hud_icons(jar: Jar, out_dir: str):
    folder = os.path.join(out_dir, "hud")
    os.makedirs(folder, exist_ok=True)
    saved = 0
    for name, rel in HUD_ICONS.items():
        data = jar.read("assets/minecraft/textures/" + rel)
        if data is None:
            print(f"  hud icon missing: {rel}")
            continue
        with open(os.path.join(folder, f"{name}.png"), "wb") as handle:
            handle.write(data)
        saved += 1
    print(f"hud icons: {saved}")


def bake_entity_skins(jar: Jar, out_dir: str):
    """Copy the entity skins the hand-built mob models texture themselves with.

    Mob skins are small (a few hundred bytes) and need their full resolution,
    so they stay individual files instead of joining the 16px block atlas. The
    generated `entities.js` carries the file name and the skin size, which is
    all a model needs to turn packed pixel UVs into texture coordinates.
    """
    folder = os.path.join(out_dir, "entities")
    os.makedirs(folder, exist_ok=True)
    manifest = OrderedDict()
    for name, rel in ENTITY_SKINS.items():
        data = jar.read(ENTITY_PREFIX + rel)
        if data is None:
            print(f"  entity skin missing: {rel}")
            continue
        image = Image.open(io.BytesIO(data))
        with open(os.path.join(folder, f"{name}.png"), "wb") as handle:
            handle.write(data)
        manifest[name] = OrderedDict(
            file=f"entities/{name}.png", w=image.size[0], h=image.size[1]
        )
        image.close()

    payload = "window.ENTITY_SKINS = " + json.dumps(
        manifest, separators=(",", ":"), ensure_ascii=False
    ) + ";\n"
    with open(os.path.join(out_dir, "entities.js"), "w", encoding="utf-8", newline="\n") as handle:
        handle.write(payload)
    print(f"entity skins: {len(manifest)}")
    return manifest


def bake(jar: Jar, out_dir: str):
    states = sorted(
        name[len("assets/minecraft/blockstates/"):-5]
        for name in jar.names
        if name.startswith("assets/minecraft/blockstates/") and name.endswith(".json")
    )
    atlas = Atlas()
    resolved: dict[str, dict] = {}
    flat: list[str] = []
    unresolved: list[tuple[str, str]] = []
    boxish: list[str] = []

    invisible = {"air", "cave_air", "void_air", "light", "barrier", "structure_void"}
    banner_colors = {
        "white", "orange", "magenta", "light_blue", "yellow", "lime", "pink",
        "gray", "light_gray", "cyan", "purple", "blue", "brown", "green",
        "red", "black",
    }

    for block in states:
        state = jar.json(blockstate_path(block))
        if not isinstance(state, dict):
            continue
        variant = choose_variant(state)
        if not variant or not variant.get("model"):
            resolved[block] = {"textures": {}, "elements": []}
            flat.append(block)
            continue

        found, elements, textures = load_model(jar, variant["model"])
        if not found or block in invisible:
            # No model at all, or an invisible block: the renderer must draw
            # nothing rather than a missing-texture box.
            resolved[block] = {"textures": {}, "elements": []}
            flat.append(block)
            continue
        if elements is None:
            # A block entity (chest, shulker box, banner, fluid): its model is
            # only a `particle` texture. Keep the texture and let the viewer's
            # empty-elements branch draw the box.
            elements = []
            boxish.append(block)

        resolved_vars: dict[str, str] = {}
        for variable, value in textures.items():
            path = resolve_texture(textures, value)
            if path is None:
                continue
            resolved_vars[variable] = path

        if block.endswith("banner"):
            color = block[: -len("_banner")]
            if color.endswith("_wall"):
                color = color[: -len("_wall")]
            if color in banner_colors:
                resolved_vars["particle"] = f"block/{color}_wool"

        for path in resolved_vars.values():
            atlas.add(path, jar)

        baked_textures = OrderedDict()
        for variable, path in resolved_vars.items():
            tile = atlas.index.get(path)
            if tile is None:
                continue
            # Filled after the layout is known; keep the tile index for now.
            baked_textures[variable] = tile

        baked_elements = []
        for element in elements:
            if not isinstance(element, dict):
                continue
            if not element.get("from") or not element.get("to") or not element.get("faces"):
                continue
            faces = OrderedDict()
            for face_name, face in element["faces"].items():
                if not isinstance(face, dict):
                    continue
                path = resolve_texture(textures, face.get("texture"))
                tile = atlas.index.get(path) if path else None
                if tile is None:
                    if path:
                        unresolved.append((block, path))
                    continue
                uv = face.get("uv")
                if uv and (float(uv[2]) == float(uv[0]) or float(uv[3]) == float(uv[1])):
                    # A zero-width UV is a face of a zero-thickness plane (the
                    # other side of that plane is drawn separately). Keeping it
                    # would only add degenerate triangles.
                    continue
                baked = OrderedDict()
                if "uv" in face:
                    baked["uv"] = face["uv"]
                baked["texture"] = tile
                if face.get("tintindex") is not None:
                    baked["tintindex"] = face["tintindex"]
                if face.get("cullface"):
                    baked["cullface"] = face["cullface"]
                if face.get("rotation"):
                    baked["rotation"] = face["rotation"]
                faces[face_name] = baked
            if not faces:
                continue
            baked_element = OrderedDict()
            baked_element["from"] = element["from"]
            baked_element["to"] = element["to"]
            baked_element["faces"] = faces
            if element.get("rotation"):
                baked_element["rotation"] = element["rotation"]
            if element.get("shade") is False:
                baked_element["shade"] = False
            baked_elements.append(baked_element)

        variant_out = {"model": {"textures": baked_textures, "elements": baked_elements}}
        if variant.get("x"):
            variant_out["x"] = variant["x"]
        if variant.get("y"):
            variant_out["y"] = variant["y"]
        resolved[block] = variant_out

    cols, rows = atlas.save(os.path.join(out_dir, "textures.png"))
    tile_su, tile_sv = 1.0 / cols, 1.0 / rows

    baked_states = OrderedDict()
    for block in states:
        entry = resolved.get(block)
        if entry is None:
            continue
        if "model" not in entry:
            baked_states[block] = {
                "variants": {"": [{"model": {"textures": {}, "elements": [], "ao": True}}]}
            }
            continue
        model = entry["model"]
        textures_out = OrderedDict()
        for variable, tile in model["textures"].items():
            tx, ty = tile % cols, tile // cols
            textures_out[variable] = uv_for(tx * tile_su, ty * tile_sv, tile_su, tile_sv, None)
        elements_out = []
        for element in model["elements"]:
            faces_out = OrderedDict()
            for face_name, face in element["faces"].items():
                tile = face["texture"]
                tx, ty = tile % cols, tile // cols
                baked_face = OrderedDict()
                if "uv" in face:
                    baked_face["uv"] = face["uv"]
                baked_face["texture"] = uv_for(
                    tx * tile_su, ty * tile_sv, tile_su, tile_sv, face.get("uv")
                )
                if "tintindex" in face:
                    baked_face["tintindex"] = face["tintindex"]
                if "cullface" in face:
                    baked_face["cullface"] = face["cullface"]
                if "rotation" in face:
                    baked_face["rotation"] = face["rotation"]
                faces_out[face_name] = baked_face
            baked_element = OrderedDict()
            baked_element["from"] = element["from"]
            baked_element["to"] = element["to"]
            baked_element["faces"] = faces_out
            if "rotation" in element:
                baked_element["rotation"] = element["rotation"]
            if element.get("shade") is False:
                baked_element["shade"] = False
            elements_out.append(baked_element)
        variant = {"model": {"textures": textures_out, "elements": elements_out}}
        if entry.get("x"):
            variant["x"] = entry["x"]
        if entry.get("y"):
            variant["y"] = entry["y"]
        baked_states[block] = {"variants": {"": [variant]}}

    # Block entities carry a `builtin/entity` model, so their block model has
    # no elements. Chests are common enough to model here; the rest keep the
    # particle-textured box fallback in the viewer.
    for block, skin in CHEST_SKINS.items():
        if block in baked_states:
            baked_states[block] = {
                "variants": {"": [{"model": chest_model(skin)}]}
            }

    payload = "window.BLOCK_STATES = " + json.dumps(
        baked_states, separators=(",", ":"), ensure_ascii=False
    ) + ";\n"
    with open(os.path.join(out_dir, "blockStates.js"), "w", encoding="utf-8", newline="\n") as handle:
        handle.write(payload)

    print(f"blocks: {len(baked_states)}  textures: {len(atlas.keys)}  atlas: {cols}x{rows} tiles")
    if flat:
        print(f"flat-colour blocks (no model): {len(flat)}: {', '.join(flat[:12])}")
    if atlas.missing:
        print(f"missing textures ({len(atlas.missing)}): {', '.join(sorted(atlas.missing)[:20])}")
    if atlas.scaled:
        print(f"scaled to {TILE}px ({len(atlas.scaled)}): {', '.join(sorted(atlas.scaled)[:12])}")
    if atlas.animated:
        print(f"animated, first frame only ({len(atlas.animated)}): {', '.join(sorted(atlas.animated)[:12])}")
    if unresolved:
        print(f"unresolved face textures ({len(unresolved)}): {unresolved[:12]}")
    return baked_states, atlas


ITEM_PREFIX = "assets/minecraft/textures/item/"


def bake_items(jar: Jar, out_dir: str):
    """One sprite rect per item, in an atlas of its own.

    A dropped item is a flat icon, so each texture gets the same 16 px tile as
    the blocks and `viewer.js` bakes the rect into a billboarded quad. Block
    items (a dropped log, a torch) keep the block model as a mini block and are
    not in here: their textures already live in the block atlas.
    """
    names = sorted(
        name[len(ITEM_PREFIX):-4]
        for name in jar.names
        if name.startswith(ITEM_PREFIX) and name.endswith(".png")
    )

    atlas = Atlas()
    for name in names:
        atlas.add(f"item/{name}", jar)

    cols, rows = atlas.save(os.path.join(out_dir, "items.png"))
    tile_su, tile_sv = 1.0 / cols, 1.0 / rows

    rects = OrderedDict()
    for name in names:
        tile = atlas.index.get(f"item/{name}")
        if tile is None:
            continue
        tx, ty = tile % cols, tile // cols
        rects[f"minecraft:{name}"] = OrderedDict(
            u=tx * tile_su,
            v=ty * tile_sv,
            su=tile_su,
            sv=tile_sv,
        )

    payload = "window.ITEM_TEXTURES = " + json.dumps(
        rects, separators=(",", ":"), ensure_ascii=False
    ) + ";\n"
    with open(os.path.join(out_dir, "items.js"), "w", encoding="utf-8", newline="\n") as handle:
        handle.write(payload)

    print(f"items: {len(rects)}  atlas: {cols}x{rows} tiles")
    if atlas.scaled:
        print(f"  resized to {TILE}px: {', '.join(sorted(atlas.scaled)[:8])}")
    if atlas.animated:
        print(f"  animated, first frame: {', '.join(sorted(atlas.animated)[:8])}")
    if atlas.missing:
        print(f"  missing: {', '.join(sorted(atlas.missing)[:8])}")
    return rects


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jar", required=True, help="Minecraft client jar to read")
    parser.add_argument("--out", default=os.path.join("viewer", "assets"), help="output directory")
    args = parser.parse_args()

    jar = Jar(args.jar)
    try:
        if not any(n.startswith("assets/minecraft/blockstates/") for n in jar.names):
            sys.exit("that jar has no assets/minecraft/blockstates - is it a client jar?")
        bake(jar, args.out)
        bake_items(jar, args.out)
        bake_entity_skins(jar, args.out)
        bake_hud_icons(jar, args.out)
    finally:
        jar.close()


if __name__ == "__main__":
    main()
