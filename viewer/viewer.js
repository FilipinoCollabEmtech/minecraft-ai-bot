/* World Viewer — renders chunk snapshots and Steve bot avatar with health/food bars. */
(() => {
  "use strict";

  const canvasHost = document.getElementById("viewport");

  let scene, camera, renderer, worldGroup, botGroup, lineGroup, entityGroup, overlayGroup, digGroup;
  /// Called with `{x, y, z}` when the user clicks a block in pick mode.
  let pickHandler = null;
  /// The block the `Break block` button is working on, if any.
  let digTarget = null;
  let digPoll = 0;
  let digPicking = false;
  /// Bottom-centre inspect picker: on while `1` is toggled, card data in
  /// `inspectTarget`.
  let inspectMode = false;
  let inspectTarget = null;
  let inspectMissTimer = 0;
  let selectGroup = null;
  let steveParts = null;
  let statusCanvas = null;
  let statusCtx = null;
  let statusTexture = null;
  let lastStatusKey = "";
  let hudIconsReady = false;
  const hudIcons = {};

  let lastUpdated = -1;
  // The last snapshot, kept for the inspect picker: block names come from the
  // palette, not from the geometry.
  let lastChunks = null;
  let lastPalette = null;
  let lastEntities = [];
  let lastBot = null;
  /// Entity markers keyed by the server's entity id. The 10 Hz motion feed
  /// moves these; only a snapshot adds or removes them.
  const entityMarkers = new Map();
  /// Read time of the last applied snapshot, in epoch milliseconds. Motion
  /// frames older than this are already baked into it and must not move
  /// anything backwards.
  let lastSnapshotMs = 0;
  /// Server time of the newest applied motion frame. A snapshot whose
  /// components were read before this is older than what is on screen.
  let lastMotionT = 0;
  let snapshotRetry = 0;
  let framed = false;
  let cutaway = true;
  let texturesEnabled = true;
  let firstPerson = false;
  let atlasTexture = null;
  /// Maps a texture rect from the source atlas into the padded atlas.
  let atlasUV = null;
  let opaqueAtlasMaterial = null;
  let translucentAtlasMaterial = null;
  /// Dropped-item sprites live in their own atlas. A block item reuses the
  /// block geometry instead, so this is only for tools, food and the like.
  let itemAtlasTexture = null;
  let itemMaterial = null;
  const itemGeometries = new Map();
  const materialCache = new Map();
  const geometryCache = new Map();
  let lastBotPos = null;
  let fpsFrames = 0;
  let fpsStamp = 0;
  let walkPhase = 0;
  let walkEnergy = 0;
  let yaw = 0.7;
  let pitch = -0.35;
  /// Minecraft yaw in degrees (0 = south/+Z, 90 = west/-X) to the Y rotation a
  /// three.js object needs when its own forward is -Z (the camera and the Steve
  /// rig both are). three's forward is `(-sin θ, -cos θ)`; Minecraft's is
  /// `(-sin y, +cos y)`, so `θ = π - y`. Using `θ = y` matches only east and
  /// west and points north/south backwards, which reads as "the look is
  /// mirrored on one axis".
  function mcYaw(yawDeg) {
    return Math.PI - THREE.MathUtils.degToRad(yawDeg || 0);
  }
  let flySpeed = 24;
  const keys = new Set();
  const clock = new THREE.Clock();
  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  // Returned when every face of a masked variant is hidden; never meshed.
  const emptyGeometry = new THREE.BufferGeometry();

  const FACE_BIT = { north: 1, south: 2, east: 4, west: 8, up: 16, down: 32 };
  // Order defines the face bit: index b is `1 << b`.
  const NEIGHBOURS = [
    ["north", 0, 0, -1],
    ["south", 0, 0, 1],
    ["east", 1, 0, 0],
    ["west", -1, 0, 0],
    ["up", 0, 1, 0],
    ["down", 0, -1, 0],
  ];

  const BLOCK_COLORS = {
    "minecraft:air": null,
    "minecraft:stone": 0x7d8590,
    "minecraft:cobblestone": 0x6d737c,
    "minecraft:mossy_cobblestone": 0x5f7359,
    "minecraft:dirt": 0x8d6744,
    "minecraft:grass_block": 0x8fd65b,
    "minecraft:grass": 0x8fd65b,
    "minecraft:short_grass": 0x99de60,
    "minecraft:tall_grass": 0x99de60,
    "minecraft:fern": 0x82cf54,
    "minecraft:leaf_litter": 0xc48c4d,
    "minecraft:podzol": 0x6e5134,
    "minecraft:sand": 0xe6d69c,
    "minecraft:sandstone": 0xe3cf8e,
    "minecraft:gravel": 0x98958f,
    "minecraft:bedrock": 0x24262c,
    "minecraft:coal_ore": 0x50545c,
    "minecraft:iron_ore": 0xb59a78,
    "minecraft:gold_ore": 0xd9ad55,
    "minecraft:diamond_ore": 0x5fc7c7,
    "minecraft:emerald_ore": 0x4fbf77,
    "minecraft:redstone_ore": 0xb85252,
    "minecraft:lapis_ore": 0x4b69bd,
    "minecraft:water": 0x458ef7,
    "minecraft:lava": 0xe0742e,
    "minecraft:oak_log": 0x8a6840,
    "minecraft:oak_planks": 0xc7a36d,
    "minecraft:oak_leaves": 0x73c449,
    "minecraft:birch_log": 0xd4cab0,
    "minecraft:birch_leaves": 0x98cf63,
    "minecraft:spruce_log": 0x634c35,
    "minecraft:spruce_leaves": 0x5cb36a,
    "minecraft:glass": 0x9fd4e8,
    "minecraft:snow_block": 0xf2f6fb,
    "minecraft:snow": 0xf2f6fb,
    "minecraft:ice": 0x9ec9ef,
    "minecraft:netherrack": 0x8a3f42,
    "minecraft:nether_bricks": 0x5e3034,
    "minecraft:end_stone": 0xd6d1a5,
    "minecraft:bricks": 0x9b5a48,
    "minecraft:stone_bricks": 0x81858e,
    "minecraft:deepslate": 0x555a63,
    "minecraft:poppy": 0xd64541,
    "minecraft:dandelion": 0xf4d03f,
    "minecraft:torch": 0xf5b041,
  };

  function colorFor(name) {
    // The exporter writes bare block ids (`oak_log`); the palette below is keyed
    // with the namespace, so try both spellings before falling back to a hash.
    if (name in BLOCK_COLORS) return BLOCK_COLORS[name];
    if (`minecraft:${name}` in BLOCK_COLORS) return BLOCK_COLORS[`minecraft:${name}`];
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
    const hue = Math.abs(hash % 360) / 360;
    return new THREE.Color().setHSL(hue, 0.42, 0.48).getHex();
  }

  function isTranslucentBlock(name) {
    const k = name.replace(/^minecraft:/, "");
    return (
      k === "water" ||
      k === "bubble_column" ||
      k === "ice" ||
      k === "frosted_ice" ||
      k === "slime_block" ||
      k === "honey_block" ||
      k === "nether_portal" ||
      k === "tinted_glass" ||
      k.includes("stained_glass")
    );
  }

  function isAirName(name) {
    return !name || name === "air" || name.endsWith(":air") || name === "cave_air" || name === "void_air";
  }

  /// True when a block fills its whole cell — the only case where it can hide a
  /// neighbour's face. Flowers, torches, slabs and stairs must not: treating
  /// them as solid would erase the ground around them.
  const cellCache = new Map();
  function occupiesCell(name) {
    const cached = cellCache.get(name);
    if (cached !== undefined) return cached;

    let full = true;
    if (texturesEnabled && window.BLOCK_STATES) {
      const rawKey = name.replace(/^minecraft:/, "");
      const blockKey = resolveBlockStateKey(rawKey) || rawKey;
      const model = firstVariant(window.BLOCK_STATES[blockKey])?.model;
      if (model) {
        const elements = Array.isArray(model.elements) ? model.elements : [];
        full = elements.length === 0 || elements.some((el) =>
          el.from && el.to && el.faces &&
          el.from[0] === 0 && el.from[1] === 0 && el.from[2] === 0 &&
          el.to[0] === 16 && el.to[1] === 16 && el.to[2] === 16 &&
          ["north", "south", "east", "west", "up", "down"].every((f) => el.faces[f])
        );
      }
    }
    cellCache.set(name, full);
    return full;
  }

  const chunkKey = (cx, cz) => (cx + 32768) * 65536 + (cz + 32768);

  /// Full cubes whose texture is see-through (leaves, glass). They must not
  /// hide a neighbour's face, or looking through them shows the missing face
  /// as a hole. They still hide their own faces against the same block, so a
  /// canopy or a glass wall stays one surface instead of six per block.
  function isSelfCulling(name) {
    const k = name.replace(/^minecraft:/, "");
    return k.includes("leaves") || k.includes("glass");
  }

  /// Dense palette-index grids, one per chunk, so a face can ask what sits on
  /// the other side of it. Anything outside the grids (unloaded chunk, above
  /// the cutaway plane) reads as air and keeps its faces.
  function indexChunks(data, cutoff) {
    const chunks = new Map();
    for (const chunk of data.chunks || []) {
      let yMin = Infinity;
      let yMax = -Infinity;
      for (const layer of chunk.layers || []) {
        if (layer.y > cutoff) continue;
        if (layer.y < yMin) yMin = layer.y;
        if (layer.y > yMax) yMax = layer.y;
      }
      if (!Number.isFinite(yMin)) continue;

      const height = yMax - yMin + 1;
      const ids = new Uint16Array(16 * height * 16);
      for (const layer of chunk.layers || []) {
        if (layer.y > cutoff) continue;
        const blocks = layer.blocks || "";
        const rowBase = (layer.y - yMin) << 8;
        for (let i = 0; i < blocks.length; i += 2) {
          ids[rowBase + (i >> 1)] = decodeBase36(blocks[i]) * 36 + decodeBase36(blocks[i + 1]);
        }
      }
      chunks.set(chunkKey(chunk.x, chunk.z), { yMin, height, ids });
    }
    return chunks;
  }

  /// Palette entries are whole block states (`{id, props}`) since the exporter
  /// started keeping facing and friends; older snapshots and the fixture write
  /// bare id strings. Every read goes through these two helpers.
  function paletteId(entry) {
    if (typeof entry === "string") return entry;
    return entry?.id || "unknown";
  }

  function paletteProps(entry) {
    return entry && typeof entry === "object" ? entry.props || null : null;
  }

  /// Degrees to turn a block model whose front is +Z onto its `facing` state.
  /// Only chests are turned today: their texture has a latch on one side, so
  /// the default model would show it on the back half the time.
  function stateYaw(name, props) {
    if (!props || !String(name).includes("chest")) return 0;
    switch (props.facing) {
      case "north": return 180;
      case "east": return -90;
      case "west": return 90;
      default: return 0;
    }
  }

  function idAt(chunks, x, y, z) {
    const chunk = chunks.get(chunkKey(x >> 4, z >> 4));
    if (!chunk) return 0;
    const ly = y - chunk.yMin;
    if (ly < 0 || ly >= chunk.height) return 0;
    return chunk.ids[(ly << 8) | ((z & 15) << 4) | (x & 15)];
  }

  /// Which of the six faces a neighbour hides. An opaque neighbour hides the
  /// face outright; a see-through block (translucent or cutout) hides faces
  /// only against the same block, so a wall of glass still reads as one pane
  /// rather than six and leaf faces do not z-fight with each other.
  function faceMask(chunks, x, y, z, id, opaque, selfCull) {
    let mask = 0;
    for (let b = 0; b < 6; b++) {
      const [, dx, dy, dz] = NEIGHBOURS[b];
      const other = idAt(chunks, x + dx, y + dy, z + dz);
      if (other === 0) continue;
      if (opaque[other]) mask |= 1 << b;
      else if (other === id && selfCull[other]) mask |= 1 << b;
    }
    return mask;
  }

  /// True when the cell an entity stands in — feet and waist — is solid.
  function insideSolid(chunks, entity, opaque) {
    const x = Math.floor(entity.x);
    const z = Math.floor(entity.z);
    const feet = Math.floor(entity.y + 0.1);
    const waist = Math.floor(entity.y + 0.9);
    for (const y of [feet, waist]) {
      const id = idAt(chunks, x, y, z);
      if (id > 0 && opaque[id]) return true;
    }
    return false;
  }

  function firstVariant(state) {
    if (!state) return null;
    if (state.variants) {
      const preferred =
        state.variants[""] ||
        state.variants["axis=y"] ||
        state.variants["snowy=false"] ||
        state.variants["half=bottom,shape=straight"] ||
        state.variants["type=bottom"] ||
        Object.values(state.variants)[0];
      return Array.isArray(preferred) ? preferred[0] : preferred;
    }
    if (state.multipart) {
      const part = state.multipart.find((p) => !p.when) || state.multipart[0];
      const apply = part?.apply;
      return Array.isArray(apply) ? apply[0] : apply;
    }
    return null;
  }

  const HORIZON_COLOR = 0xb3d9f2;

  function makeSkyTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, "#5b9be8");
    grad.addColorStop(0.45, "#87ceeb");
    grad.addColorStop(0.72, "#b3d9f2");
    grad.addColorStop(1.0, "#d8ecfa");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 4, 256);
    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    if ("colorSpace" in tex) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function tintFor(name, tintIndex) {
    const k = name.replace(/^minecraft:/, "");
    if (tintIndex === undefined || tintIndex === null) return 0xffffff;
    if (k === "cherry_leaves") return 0xffffff;
    if (k === "pale_oak_leaves") return 0xdce6d8;
    if (k === "leaf_litter") return 0xc48c4d;
    if (k === "water" || k === "bubble_column" || k === "water_cauldron") return 0x458ef7;
    if (k === "birch_leaves") return 0x9ed964;
    if (k === "spruce_leaves") return 0x68bf73;
    if (k.includes("leaves") || k === "vine" || k === "lily_pad") return 0x7fd44c;
    if (
      k.includes("grass") ||
      k.includes("fern") ||
      k === "sugar_cane" ||
      k === "bush" ||
      k === "wildflowers" ||
      k === "pink_petals" ||
      k === "bamboo_sapling" ||
      k.includes("stem")
    ) {
      return 0x9be35b;
    }
    if (k.includes("redstone_wire")) return 0xff4b4b;
    return 0xffffff;
  }

  function resolveBlockStateKey(rawKey) {
    const bs = window.BLOCK_STATES;
    if (!bs) return null;
    if (bs[rawKey]) return rawKey;
    // Safety net for a block from a future server release: approximate the
    // shaped variants with the plain block until the atlas is regenerated.
    if (rawKey.endsWith("_wool_stairs")) return rawKey.replace("_stairs", "");
    if (rawKey.endsWith("_wool_slab")) return rawKey.replace("_slab", "");
    if (rawKey.endsWith("_concrete_stairs")) return rawKey.replace("_stairs", "");
    if (rawKey.endsWith("_concrete_slab")) return rawKey.replace("_slab", "");
    return null;
  }

  // --- atlas gutter ---------------------------------------------------------
  //
  // The atlas packs 16px tiles edge to edge, with no gutter, and more than half
  // its pixels are transparent. Mipmapping blends a tile's transparent
  // neighbour into its edge texels; the opaque material discards those with
  // `alphaTest`, so the terrain shows random holes a few blocks away. Rebuild
  // the atlas once with each tile padded by edge-clamped pixels, then remap
  // every texture rect into its padded cell. The drawing stays a single atlas
  // and a single material, so the scene cost is unchanged.
  const ATLAS_TILE = 16;
  const ATLAS_PAD = 4;

  function buildPaddedAtlas(image, width, height) {
    const cols = Math.floor(width / ATLAS_TILE);
    const rows = Math.floor(height / ATLAS_TILE);
    if (cols < 1 || rows < 1) return null;

    const cell = ATLAS_TILE + ATLAS_PAD * 2;
    const canvas = document.createElement("canvas");
    canvas.width = cols * cell;
    canvas.height = rows * cell;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;

    const last = ATLAS_TILE - 1;
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        const sx = tx * ATLAS_TILE;
        const sy = ty * ATLAS_TILE;
        const dx = tx * cell + ATLAS_PAD;
        const dy = ty * cell + ATLAS_PAD;
        // Centre, then clamp the edge rows/columns into the gutter so a mip
        // sample just outside the tile still sees the tile's own colour.
        ctx.drawImage(image, sx, sy, ATLAS_TILE, ATLAS_TILE, dx, dy, ATLAS_TILE, ATLAS_TILE);
        ctx.drawImage(image, sx, sy, ATLAS_TILE, 1, dx, dy - ATLAS_PAD, ATLAS_TILE, ATLAS_PAD);
        ctx.drawImage(image, sx, sy + last, ATLAS_TILE, 1, dx, dy + ATLAS_TILE, ATLAS_TILE, ATLAS_PAD);
        ctx.drawImage(image, sx, sy, 1, ATLAS_TILE, dx - ATLAS_PAD, dy, ATLAS_PAD, ATLAS_TILE);
        ctx.drawImage(image, sx + last, sy, 1, ATLAS_TILE, dx + ATLAS_TILE, dy, ATLAS_PAD, ATLAS_TILE);
        ctx.drawImage(image, sx, sy, 1, 1, dx - ATLAS_PAD, dy - ATLAS_PAD, ATLAS_PAD, ATLAS_PAD);
        ctx.drawImage(image, sx + last, sy, 1, 1, dx + ATLAS_TILE, dy - ATLAS_PAD, ATLAS_PAD, ATLAS_PAD);
        ctx.drawImage(image, sx, sy + last, 1, 1, dx - ATLAS_PAD, dy + ATLAS_TILE, ATLAS_PAD, ATLAS_PAD);
        ctx.drawImage(image, sx + last, sy + last, 1, 1, dx + ATLAS_TILE, dy + ATLAS_TILE, ATLAS_PAD, ATLAS_PAD);
      }
    }
    return {
      canvas,
      cols,
      rows,
      cell,
      width: canvas.width,
      height: canvas.height,
      sourceWidth: width,
      sourceHeight: height,
    };
  }

  function atlasMapper(atlas) {
    const invW = 1 / atlas.width;
    const invH = 1 / atlas.height;
    return (tex) => {
      const ua = tex.u * atlas.sourceWidth;
      const ub = (tex.u + tex.su) * atlas.sourceWidth;
      const va = tex.v * atlas.sourceHeight;
      const vb = (tex.v + tex.sv) * atlas.sourceHeight;
      const u0 = Math.min(ua, ub);
      const u1 = Math.max(ua, ub);
      const v0 = Math.min(va, vb);
      const v1 = Math.max(va, vb);
      // Every block texture rect sits inside one 16px tile.
      const tx = Math.min(atlas.cols - 1, Math.max(0, Math.floor(Math.min(u0, atlas.sourceWidth - 1e-6) / ATLAS_TILE)));
      const ty = Math.min(atlas.rows - 1, Math.max(0, Math.floor(Math.min(v0, atlas.sourceHeight - 1e-6) / ATLAS_TILE)));
      const baseX = tx * atlas.cell + ATLAS_PAD - tx * ATLAS_TILE;
      const baseY = ty * atlas.cell + ATLAS_PAD - ty * ATLAS_TILE;
      const nu0 = (baseX + u0) * invW;
      const nu1 = (baseX + u1) * invW;
      const nv0 = (baseY + v0) * invH;
      const nv1 = (baseY + v1) * invH;
      // Negative su/sv means the face is mirrored; keep the direction.
      return {
        u: tex.su < 0 ? nu1 : nu0,
        v: tex.sv < 0 ? nv1 : nv0,
        su: tex.su < 0 ? nu0 - nu1 : nu1 - nu0,
        sv: tex.sv < 0 ? nv0 - nv1 : nv1 - nv0,
      };
    };
  }

  function pushFace(buffers, faceName, bounds, tex, tintHex, faceRotDeg, elementRot, variantRot, faceMask) {
    const [x0, y0, z0, x1, y1, z1] = bounds;
    let corners;
    let nx = 0, ny = 0, nz = 0;

    switch (faceName) {
      case "north":
        nx = 0; ny = 0; nz = -1;
        corners = [
          [x1, y1, z0],
          [x0, y1, z0],
          [x0, y0, z0],
          [x1, y0, z0],
        ];
        break;
      case "south":
        nx = 0; ny = 0; nz = 1;
        corners = [
          [x0, y1, z1],
          [x1, y1, z1],
          [x1, y0, z1],
          [x0, y0, z1],
        ];
        break;
      case "east":
        nx = 1; ny = 0; nz = 0;
        corners = [
          [x1, y1, z1],
          [x1, y1, z0],
          [x1, y0, z0],
          [x1, y0, z1],
        ];
        break;
      case "west":
        nx = -1; ny = 0; nz = 0;
        corners = [
          [x0, y1, z0],
          [x0, y1, z1],
          [x0, y0, z1],
          [x0, y0, z0],
        ];
        break;
      case "up":
        nx = 0; ny = 1; nz = 0;
        corners = [
          [x0, y1, z0],
          [x1, y1, z0],
          [x1, y1, z1],
          [x0, y1, z1],
        ];
        break;
      case "down":
        nx = 0; ny = -1; nz = 0;
        corners = [
          [x0, y0, z1],
          [x1, y0, z1],
          [x1, y0, z0],
          [x0, y0, z0],
        ];
        break;
      default:
        return;
    }

    if (faceMask && (faceMask & FACE_BIT[faceName])) {
      // Only a face lying on the block boundary can be hidden by the block
      // next door; an inset face (slab top, stair step) looks into its own
      // cell and must stay.
      const plane = faceName === "north" ? z0
        : faceName === "south" ? z1
          : faceName === "east" ? x1
            : faceName === "west" ? x0
              : faceName === "up" ? y1
                : y0;
      if (Math.abs(Math.abs(plane) - 0.5) < 1e-6) return;
    }

    const u0 = tex.u;
    const v0 = tex.v;
    const u1 = tex.u + tex.su;
    const v1 = tex.v + tex.sv;
    let uvs = [
      [u0, v0],
      [u1, v0],
      [u1, v1],
      [u0, v1],
    ];
    if (faceRotDeg) {
      const steps = (((faceRotDeg / 90) | 0) % 4 + 4) % 4;
      for (let s = 0; s < steps; s++) {
        uvs = [uvs[3], uvs[0], uvs[1], uvs[2]];
      }
    }

    const normalVec = new THREE.Vector3(nx, ny, nz);
    const pt = new THREE.Vector3();

    const transformPoint = (p) => {
      pt.set(p[0], p[1], p[2]);
      if (elementRot && elementRot.angle) {
        const ox = ((elementRot.origin?.[0] ?? 8) / 16) - 0.5;
        const oy = ((elementRot.origin?.[1] ?? 8) / 16) - 0.5;
        const oz = ((elementRot.origin?.[2] ?? 8) / 16) - 0.5;
        pt.x -= ox; pt.y -= oy; pt.z -= oz;
        const rad = THREE.MathUtils.degToRad(elementRot.angle);
        if (elementRot.rescale) {
          const scale = 1 / Math.cos(Math.abs(rad));
          if (elementRot.axis === "x") { pt.y *= scale; pt.z *= scale; }
          else if (elementRot.axis === "y") { pt.x *= scale; pt.z *= scale; }
          else if (elementRot.axis === "z") { pt.x *= scale; pt.y *= scale; }
        }
        const axis = elementRot.axis === "x"
          ? new THREE.Vector3(1, 0, 0)
          : elementRot.axis === "z"
            ? new THREE.Vector3(0, 0, 1)
            : new THREE.Vector3(0, 1, 0);
        pt.applyAxisAngle(axis, rad);
        pt.x += ox; pt.y += oy; pt.z += oz;
      }
      if (variantRot?.x) pt.applyAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(-variantRot.x));
      if (variantRot?.y) pt.applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(-variantRot.y));
      return [pt.x, pt.y, pt.z];
    };

    if (elementRot && elementRot.angle) {
      const axis = elementRot.axis === "x"
        ? new THREE.Vector3(1, 0, 0)
        : elementRot.axis === "z"
          ? new THREE.Vector3(0, 0, 1)
          : new THREE.Vector3(0, 1, 0);
      normalVec.applyAxisAngle(axis, THREE.MathUtils.degToRad(elementRot.angle)).normalize();
    }
    if (variantRot?.x) normalVec.applyAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(-variantRot.x));
    if (variantRot?.y) normalVec.applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(-variantRot.y));
    normalVec.normalize();

    const c = new THREE.Color(tintHex);
    const transformed = corners.map(transformPoint);
    const baseVertex = buffers.positions.length / 3;

    for (let i = 0; i < 4; i++) {
      buffers.positions.push(transformed[i][0], transformed[i][1], transformed[i][2]);
      buffers.normals.push(normalVec.x, normalVec.y, normalVec.z);
      buffers.uvs.push(uvs[i][0], uvs[i][1]);
      buffers.colors.push(c.r, c.g, c.b);
    }
    buffers.indices.push(
      baseVertex, baseVertex + 3, baseVertex + 2,
      baseVertex, baseVertex + 2, baseVertex + 1
    );
  }

  function geometryFor(name, mask = 0, yaw = 0) {
    if (!texturesEnabled || !window.BLOCK_STATES) return boxGeometry;
    const cacheKey = `${mask ? `${name}#${mask}` : name}${yaw ? `#y${yaw}` : ""}`;
    if (geometryCache.has(cacheKey)) return geometryCache.get(cacheKey);

    const rawKey = name.replace(/^minecraft:/, "");
    const blockKey = resolveBlockStateKey(rawKey) || rawKey;
    const variant = firstVariant(window.BLOCK_STATES[blockKey]);
    const model = variant?.model;
    if (!model) {
      geometryCache.set(cacheKey, boxGeometry);
      return boxGeometry;
    }

    const buffers = { positions: [], normals: [], uvs: [], colors: [], indices: [] };
    // Chests keep their `facing` on the block state, not in a variant, so the
    // caller passes the yaw the model needs here. Both turns add up.
    const variantRot = (variant.x || variant.y || yaw)
      ? { x: variant.x || 0, y: (variant.y || 0) + yaw }
      : null;
    // A block-entity model points at its own skin instead of the block atlas,
    // so its UVs are already final and must not be remapped into a tile.
    const remapUV = model.skin ? (tex) => tex : (atlasUV ? atlasUV : (tex) => tex);
    const elements = Array.isArray(model.elements) ? model.elements : [];
    const seenFullCube = new Set();

    if (elements.length > 0) {
      for (const el of elements) {
        if (!el.from || !el.to || !el.faces) continue;
        let x0 = el.from[0] / 16 - 0.5;
        let y0 = el.from[1] / 16 - 0.5;
        let z0 = el.from[2] / 16 - 0.5;
        let x1 = el.to[0] / 16 - 0.5;
        let y1 = el.to[1] / 16 - 0.5;
        let z1 = el.to[2] / 16 - 0.5;

        const key = `${el.from.join(",")}:${el.to.join(",")}`;
        if (seenFullCube.has(key)) {
          const pad = 0.002;
          x0 -= pad; y0 -= pad; z0 -= pad;
          x1 += pad; y1 += pad; z1 += pad;
        }
        seenFullCube.add(key);

        for (const [faceName, face] of Object.entries(el.faces)) {
          const tex = face?.texture;
          if (!tex || !Number.isFinite(tex.u) || !Number.isFinite(tex.su)) continue;
          const tint = tintFor(name, face.tintindex);
          pushFace(buffers, faceName, [x0, y0, z0, x1, y1, z1], remapUV(tex), tint, face.rotation || 0, el.rotation || null, variantRot, mask);
        }
      }
    } else {
      const raw =
        model.textures?.all ||
        model.textures?.side ||
        model.textures?.top ||
        model.textures?.particle;
      if (raw && Number.isFinite(raw.u)) {
        const tex = atlasUV ? atlasUV(raw) : raw;
        const isFluid = blockKey === "water" || blockKey === "lava" || blockKey === "bubble_column";
        const isChest = blockKey.includes("chest");
        const bounds = isFluid
          ? [-0.5, -0.5, -0.5, 0.5, 0.375, 0.5]
          : isChest
            ? [-0.4375, -0.5, -0.4375, 0.4375, 0.375, 0.4375]
            : [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];
        const tint = blockKey === "water" || blockKey === "bubble_column" ? 0x3f76e4 : 0xffffff;
        for (const faceName of ["north", "south", "east", "west", "up", "down"]) {
          pushFace(buffers, faceName, bounds, tex, tint, 0, null, null, mask);
        }
      }
    }

    if (buffers.positions.length === 0) {
      geometryCache.set(cacheKey, emptyGeometry);
      return emptyGeometry;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(buffers.positions, 3));
    geom.setAttribute("normal", new THREE.Float32BufferAttribute(buffers.normals, 3));
    geom.setAttribute("uv", new THREE.Float32BufferAttribute(buffers.uvs, 2));
    geom.setAttribute("color", new THREE.Float32BufferAttribute(buffers.colors, 3));
    geom.setIndex(buffers.indices);
    geom.computeBoundingSphere();

    geometryCache.set(cacheKey, geom);
    return geom;
  }

  /// Chests are block entities: their model points at an entity skin rather
  /// than a block texture, and `geometryFor` left its UVs in skin space.
  function blockModelSkin(name) {
    const rawKey = (name || "").replace(/^minecraft:/, "");
    const blockKey = resolveBlockStateKey(rawKey) || rawKey;
    return firstVariant(window.BLOCK_STATES[blockKey])?.model?.skin || null;
  }

  function materialsFor(name, geom) {
    if (texturesEnabled && geom !== boxGeometry) {
      const skin = blockModelSkin(name);
      if (skin) {
        const mat = entitySkinMaterial(skin);
        if (mat) return mat;
      }
    }
    if (texturesEnabled && opaqueAtlasMaterial && translucentAtlasMaterial && geom !== boxGeometry) {
      return isTranslucentBlock(name) ? translucentAtlasMaterial : opaqueAtlasMaterial;
    }

    const key = `flat:${name}`;
    if (materialCache.has(key)) return materialCache.get(key);
    const translucent = isTranslucentBlock(name);
    const mat = new THREE.MeshLambertMaterial({
      color: colorFor(name),
      transparent: translucent,
      opacity: translucent ? 0.72 : 1.0,
      depthWrite: !translucent,
    });
    mat.userData.cached = true;
    materialCache.set(key, mat);
    return mat;
  }

  // --- Steve Skin Geometry Builder (64x64 Minecraft player UV layout) ---
  function makeSkinBox(material, wPx, hPx, dPx, tx, ty, inflate = 0) {
    const PX = 1.8 / 32; // 32 px tall = 1.80 blocks
    const hw = (wPx * PX) / 2 + inflate;
    const hh = (hPx * PX) / 2 + inflate;
    const hd = (dPx * PX) / 2 + inflate;

    const uvBox = (x, y, w, h) => ({
      u: x / 64,
      v: y / 64,
      su: w / 64,
      sv: h / 64,
    });

    const buffers = { positions: [], normals: [], uvs: [], colors: [], indices: [] };
    const bounds = [-hw, -hh, -hd, hw, hh, hd];
    // Facing -Z (north): north = front, south = back, east (+X) = Steve's right side, west (-X) = Steve's left side
    pushFace(buffers, "north", bounds, uvBox(tx + dPx, ty + dPx, wPx, hPx), 0xffffff, 0, null, null);
    pushFace(buffers, "south", bounds, uvBox(tx + dPx + wPx + dPx, ty + dPx, wPx, hPx), 0xffffff, 0, null, null);
    pushFace(buffers, "east", bounds, uvBox(tx, ty + dPx, dPx, hPx), 0xffffff, 0, null, null);
    pushFace(buffers, "west", bounds, uvBox(tx + dPx + wPx, ty + dPx, dPx, hPx), 0xffffff, 0, null, null);
    pushFace(buffers, "up", bounds, uvBox(tx + dPx, ty, wPx, dPx), 0xffffff, 0, null, null);
    pushFace(buffers, "down", bounds, uvBox(tx + dPx + wPx, ty, wPx, dPx), 0xffffff, 0, null, null);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(buffers.positions, 3));
    geom.setAttribute("normal", new THREE.Float32BufferAttribute(buffers.normals, 3));
    geom.setAttribute("uv", new THREE.Float32BufferAttribute(buffers.uvs, 2));
    geom.setAttribute("color", new THREE.Float32BufferAttribute(buffers.colors, 3));
    geom.setIndex(buffers.indices);
    return new THREE.Mesh(geom, material);
  }

  let steveMaterial = null;

  /// One shared skin material per scene. A cloned rig shares geometry and
  /// material, so ten other players cost ten transform trees and one texture.
  function steveSkinMaterial() {
    if (steveMaterial) return steveMaterial;
    const skinTex = new THREE.TextureLoader().load("assets/steve.png");
    skinTex.flipY = false;
    skinTex.magFilter = THREE.NearestFilter;
    skinTex.minFilter = THREE.NearestFilter;
    skinTex.generateMipmaps = false;
    if ("colorSpace" in skinTex) skinTex.colorSpace = THREE.SRGBColorSpace;

    steveMaterial = new THREE.MeshLambertMaterial({
      map: skinTex,
      vertexColors: true,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
    });
    steveMaterial.userData.cached = true;
    return steveMaterial;
  }

  /// A full Steve rig with the feet at the group origin, split into pivots so
  /// the walk cycle can swing the limbs.
  function buildSteveCharacter() {
    const PX = 1.8 / 32;
    const character = new THREE.Group();
    const skinMat = steveSkinMaterial();

    // Head (8x8x8) + outer hat layer (32, 0), pivot at neck y = 24*PX
    const headPivot = new THREE.Group();
    headPivot.position.set(0, 24 * PX, 0);
    const headMesh = makeSkinBox(skinMat, 8, 8, 8, 0, 0, 0);
    headMesh.position.set(0, 4 * PX, 0);
    const hatMesh = makeSkinBox(skinMat, 8, 8, 8, 32, 0, 0.014);
    hatMesh.position.set(0, 4 * PX, 0);
    headPivot.add(headMesh, hatMesh);

    // Torso (8x12x4), y = 12..24*PX
    const torso = makeSkinBox(skinMat, 8, 12, 4, 16, 16, 0);
    torso.position.set(0, 18 * PX, 0);

    // Arms (4x12x4), pivot at shoulder y = 22*PX
    const rightArmPivot = new THREE.Group();
    rightArmPivot.position.set(6 * PX, 22 * PX, 0);
    const rightArm = makeSkinBox(skinMat, 4, 12, 4, 40, 16, 0);
    rightArm.position.set(0, -4 * PX, 0);
    rightArmPivot.add(rightArm);

    const leftArmPivot = new THREE.Group();
    leftArmPivot.position.set(-6 * PX, 22 * PX, 0);
    const leftArm = makeSkinBox(skinMat, 4, 12, 4, 32, 48, 0);
    leftArm.position.set(0, -4 * PX, 0);
    leftArmPivot.add(leftArm);

    // Legs (4x12x4), pivot at hip y = 12*PX
    const rightLegPivot = new THREE.Group();
    rightLegPivot.position.set(2 * PX, 12 * PX, 0);
    const rightLeg = makeSkinBox(skinMat, 4, 12, 4, 0, 16, 0);
    rightLeg.position.set(0, -6 * PX, 0);
    rightLegPivot.add(rightLeg);

    const leftLegPivot = new THREE.Group();
    leftLegPivot.position.set(-2 * PX, 12 * PX, 0);
    const leftLeg = makeSkinBox(skinMat, 4, 12, 4, 16, 48, 0);
    leftLeg.position.set(0, -6 * PX, 0);
    leftLegPivot.add(leftLeg);

    character.add(headPivot, torso, rightArmPivot, leftArmPivot, rightLegPivot, leftLegPivot);
    return { character, headPivot, rightArmPivot, leftArmPivot, rightLegPivot, leftLegPivot };
  }

  let playerTemplate = null;

  /// Another player: a cloned Steve rig plus a name tag. Cloning keeps the
  /// geometry shared, so only the tag canvas is new per unique name.
  function playerMarker(name) {
    if (!playerTemplate) playerTemplate = buildSteveCharacter().character;
    const group = new THREE.Group();
    group.add(playerTemplate.clone());
    const tag = nameTagSprite(name || "player");
    tag.position.set(0, 2.3, 0);
    group.add(tag);
    return group;
  }

  const nameTagTemplates = new Map();

  function nameTagSprite(text) {
    let template = nameTagTemplates.get(text);
    if (template) return template.clone();

    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    ctx.font = "bold 30px ui-monospace, Consolas, monospace";
    const width = Math.min(250, ctx.measureText(text).width + 30);
    ctx.fillStyle = "rgba(8, 12, 22, .66)";
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect((256 - width) / 2, 12, width, 40, 10);
    else ctx.rect((256 - width) / 2, 12, width, 40);
    ctx.fill();
    ctx.fillStyle = "#eaf2ff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 128, 33);

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    if ("colorSpace" in tex) tex.colorSpace = THREE.SRGBColorSpace;

    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
    mat.userData.cached = true;
    template = new THREE.Sprite(mat);
    template.scale.set(2.4, 0.6, 1);
    template.renderOrder = 10;
    nameTagTemplates.set(text, template);
    return template.clone();
  }

  const MOB_COLORS = {
    zombie: 0x3f7d3f,
    husk: 0x9c8a5e,
    skeleton: 0xc8c8c8,
    stray: 0xb8d8e0,
    creeper: 0x54b04a,
    spider: 0x3a2a1c,
    cave_spider: 0x2a2230,
    enderman: 0x16161f,
    villager: 0xb08968,
    cow: 0x4a3a2a,
    sheep: 0xe4e4e4,
    pig: 0xe09a9a,
    chicken: 0xe8e0d0,
    item: 0xf0d060,
    experience_orb: 0x7ff0a0,
  };

  const mobTemplates = new Map();
  const mobTextures = new Map();

  /// A 16x16 noise swatch in the mob's colour, so its body reads as a pixel
  /// texture instead of a flat box. Deterministic per kind: no shimmer between
  /// snapshots.
  function mobTexture(key, baseHex) {
    const cached = mobTextures.get(key);
    if (cached) return cached;

    const size = 16;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    const base = new THREE.Color(baseHex);
    let seed = 2166136261;
    for (let i = 0; i < key.length; i++) seed = ((seed ^ key.charCodeAt(i)) * 16777619) >>> 0;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const shade = 0.76 + rand() * 0.46;
        ctx.fillStyle = `rgb(${Math.round(base.r * 255 * shade)},${Math.round(base.g * 255 * shade)},${Math.round(base.b * 255 * shade)})`;
        ctx.fillRect(x, y, 1, 1);
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    if ("colorSpace" in tex) tex.colorSpace = THREE.SRGBColorSpace;
    mobTextures.set(key, tex);
    return tex;
  }

  /// Sprite atlas for dropped items that are not blocks. Nearest and no
  /// mipmaps: an item is a flat icon, and mip levels eat its outline.
  function loadItemAtlas() {
    itemAtlasTexture = new THREE.TextureLoader().load("assets/items.png", () => {
      if ("colorSpace" in itemAtlasTexture) itemAtlasTexture.colorSpace = THREE.SRGBColorSpace;
      itemAtlasTexture.needsUpdate = true;
      itemMaterial = new THREE.MeshBasicMaterial({
        map: itemAtlasTexture,
        alphaTest: 0.5,
        side: THREE.DoubleSide,
      });
      itemMaterial.userData.cached = true;
      // Anything drawn before the atlas arrived was a box; rebuild it.
      lastUpdated = -1;
    });
    itemAtlasTexture.flipY = false;
    itemAtlasTexture.magFilter = THREE.NearestFilter;
    itemAtlasTexture.minFilter = THREE.NearestFilter;
    itemAtlasTexture.generateMipmaps = false;
  }

  /// One quad with the item's rect baked into its UVs, so every sprite shares
  /// the atlas texture and a single material.
  function itemSpriteGeometry(id) {
    const name = id.replace(/^minecraft:/, "");
    const cached = itemGeometries.get(name);
    if (cached) return cached;
    // The bake keys every entry by its full id, the same way the snapshot
    // reports it; a bare "iron_axe" would never match.
    const rect = window.ITEM_TEXTURES && window.ITEM_TEXTURES[`minecraft:${name}`];
    if (!rect) return null;

    const half = 0.25;
    const u0 = rect.u;
    const u1 = rect.u + rect.su;
    const v0 = rect.v;
    const v1 = rect.v + rect.sv;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute([
      -half, 0, 0,
      half, 0, 0,
      half, half * 2, 0,
      -half, half * 2, 0,
    ], 3));
    // flipY is off, so v grows downwards in the image: the quad's bottom edge
    // takes the bottom row of the tile.
    geom.setAttribute("uv", new THREE.Float32BufferAttribute([
      u0, v1,
      u1, v1,
      u1, v0,
      u0, v0,
    ], 2));
    geom.setIndex([0, 1, 2, 0, 2, 3]);
    geom.computeBoundingSphere();
    itemGeometries.set(name, geom);
    return geom;
  }

  /// A dropped item. Block items reuse the block model as a mini block (the
  /// viewer already has the geometry and atlas); everything else is a
  /// camera-facing sprite from the item atlas.
  function itemMarker(entity) {
    const id = (entity.item || "").replace(/^minecraft:/, "");
    const key = `item:${id}`;
    const template = mobTemplates.get(key);
    if (template) return template.clone();

    const group = new THREE.Group();
    const blockKey = id ? resolveBlockStateKey(id) || id : "";
    if (blockKey && window.BLOCK_STATES && window.BLOCK_STATES[blockKey]) {
      // Block geometry is modelled from its 0..1 corner, so the mesh is offset
      // to centre the shrunken block on the item's position, and the spin goes
      // on a pivot for the same reason.
      const geom = geometryFor(id);
      const mesh = new THREE.Mesh(geom, materialsFor(id, geom));
      const size = 0.28;
      mesh.scale.setScalar(size);
      mesh.position.set(-size / 2, 0.02, -size / 2);
      const pivot = new THREE.Group();
      pivot.rotation.y = Math.PI / 4;
      pivot.add(mesh);
      group.add(pivot);
    } else {
      const geom = id ? itemSpriteGeometry(id) : null;
      if (!geom || !itemMaterial) {
        // Unknown id or the atlas has not loaded yet: the old box is better
        // than nothing, and the snapshot rebuild swaps it once the atlas lands.
        return mobMarker("minecraft:item");
      }
      const mesh = new THREE.Mesh(geom, itemMaterial);
      mesh.position.y = 0.1;
      mesh.userData.billboard = true;
      group.add(mesh);
    }
    mobTemplates.set(key, group);
    return group.clone();
  }

  function entityMarker(entity) {
    if ((entity.kind || "") === "minecraft:item" && entity.item) return itemMarker(entity);
    return mobMarker(entity.kind);
  }

  // --- entity models ------------------------------------------------------
  //
  // The jar ships entity skins but no models (models are code in the client),
  // so the common mobs are built here from the vanilla box layout. Part
  // positions are skin pixels from the feet, y up; each tuple is
  // [skinU, skinV, cx, cy, cz, w, h, d, rot?].

  const MOB_MODELS = {
    // Humanoids reuse the Steve layout; left limbs have their own skin regions
    // on the 64x64 player-style zombie skin.
    zombie: {
      skin: "zombie",
      parts: [
        [0, 0, 0, 28, 0, 8, 8, 8],
        [16, 16, 0, 18, 0, 8, 12, 4],
        [40, 16, 6, 18, 0, 4, 12, 4],
        [32, 48, -6, 18, 0, 4, 12, 4],
        [0, 16, 2, 6, 0, 4, 12, 4],
        [16, 48, -2, 6, 0, 4, 12, 4],
      ],
    },
    drowned: {
      skin: "drowned",
      parts: [
        [0, 0, 0, 28, 0, 8, 8, 8],
        [16, 16, 0, 18, 0, 8, 12, 4],
        [40, 16, 6, 18, 0, 4, 12, 4],
        [32, 48, -6, 18, 0, 4, 12, 4],
        [0, 16, 2, 6, 0, 4, 12, 4],
        [16, 48, -2, 6, 0, 4, 12, 4],
      ],
    },
    enderman: {
      skin: "enderman",
      parts: [
        [0, 0, 0, 28, 0, 8, 8, 8],
        [32, 16, 0, 36, 0, 8, 12, 4],
        [56, 0, 5, 27, 0, 2, 30, 2],
        [56, 0, -5, 27, 0, 2, 30, 2],
        [56, 0, 2, 15, 0, 2, 30, 2],
        [56, 0, -2, 15, 0, 2, 30, 2],
      ],
    },
    skeleton: {
      skin: "skeleton",
      parts: [
        [0, 0, 0, 28, 0, 8, 8, 8],
        [16, 16, 0, 18, 0, 8, 12, 4],
        [40, 16, 5, 18, 0, 2, 12, 2],
        [40, 16, -5, 18, 0, 2, 12, 2],
        [0, 16, 1, 6, 0, 2, 12, 2],
        [0, 16, -1, 6, 0, 2, 12, 2],
      ],
    },
    creeper: {
      skin: "creeper",
      parts: [
        [0, 0, 0, 22, 0, 8, 8, 8],
        [16, 16, 0, 12, 0, 8, 12, 4],
        [0, 16, 2, 3, 4, 4, 6, 4],
        [0, 16, -2, 3, 4, 4, 6, 4],
        [0, 16, 2, 3, -4, 4, 6, 4],
        [0, 16, -2, 3, -4, 4, 6, 4],
      ],
    },
    spider: {
      skin: "spider",
      parts: [
        [32, 4, 0, 9, -7, 8, 8, 8],
        [0, 0, 0, 9, 0, 6, 6, 6],
        [0, 12, 0, 9, 9, 10, 8, 12],
        [18, 0, 9, 9, -5, 16, 2, 2, [0, 0, -12]],
        [18, 0, 9, 9, -1, 16, 2, 2, [0, 0, -12]],
        [18, 0, 9, 9, 3, 16, 2, 2, [0, 0, -12]],
        [18, 0, 9, 9, 7, 16, 2, 2, [0, 0, -12]],
        [18, 0, -9, 9, -5, 16, 2, 2, [0, 0, 12]],
        [18, 0, -9, 9, -1, 16, 2, 2, [0, 0, 12]],
        [18, 0, -9, 9, 3, 16, 2, 2, [0, 0, 12]],
        [18, 0, -9, 9, 7, 16, 2, 2, [0, 0, 12]],
      ],
    },
    // Quadruped bodies are modelled upright and turned on their side, exactly
    // like ModelQuadruped, so the packed skin lands on the right faces.
    cow: {
      skin: "cow",
      parts: [
        [0, 0, 0, 20, -11, 8, 8, 6],
        [18, 4, 0, 17, 1, 12, 18, 10, [-90, 0, 0]],
        [0, 16, 4, 6, 6, 4, 12, 4],
        [0, 16, -4, 6, 6, 4, 12, 4],
        [0, 16, 4, 6, -6, 4, 12, 4],
        [0, 16, -4, 6, -6, 4, 12, 4],
      ],
    },
    pig: {
      skin: "pig",
      parts: [
        [0, 0, 0, 12, -6, 8, 8, 8],
        [28, 8, 0, 10, 0, 10, 16, 8, [-90, 0, 0]],
        [0, 16, 3, 3, 5, 4, 6, 4],
        [0, 16, -3, 3, 5, 4, 6, 4],
        [0, 16, 3, 3, -5, 4, 6, 4],
        [0, 16, -3, 3, -5, 4, 6, 4],
      ],
    },
    sheep: {
      skin: "sheep",
      parts: [
        [0, 0, 0, 18, -8, 6, 6, 8],
        // The wool head layer is a 6x6x6 cube: one pixel shallower than the
        // 6x6x8 skin head, so the face pokes out of the fleece like vanilla.
        [0, 0, 0, 18, -8, 6, 6, 6, null, 0.5, "sheep_wool"],
        [28, 8, 0, 15, 0, 8, 16, 6, [-90, 0, 0]],
        [0, 0, 0, 15, 0, 8, 16, 6, [-90, 0, 0], 0.5, "sheep_wool"],
        [0, 16, 3, 6, 5, 4, 12, 4],
        [0, 16, -3, 6, 5, 4, 12, 4],
        [0, 16, 3, 6, -5, 4, 12, 4],
        [0, 16, -3, 6, -5, 4, 12, 4],
      ],
    },
    chicken: {
      skin: "chicken",
      parts: [
        [0, 0, 0, 12, -4.5, 4, 6, 3],
        [14, 0, 0, 10, -5, 4, 2, 2],
        [14, 4, 0, 8, -5, 2, 2, 2],
        [0, 9, 0, 8, 0, 6, 8, 6, [-90, 0, 0]],
        [24, 13, 3.5, 7, 0, 1, 4, 6],
        [24, 13, -3.5, 7, 0, 1, 4, 6],
        [26, 0, 1.5, 2.5, 0.5, 3, 5, 3],
        [26, 0, -1.5, 2.5, 0.5, 3, 5, 3],
      ],
    },
    slime: {
      skin: "slime",
      scale: 0.62,
      parts: [[0, 0, 0, 8, 0, 16, 16, 16]],
    },
    // Bats are tiny (about half a block); the ears and both wing sections are
    // flat, zero-thickness planes in the vanilla mesh.
    bat: {
      skin: "bat",
      parts: [
        [0, 7, 0, 8.5, 0, 4, 3, 2],
        [1, 15, -2.5, 10.5, 0, 3, 5, 0],
        [8, 15, 2.5, 10.5, 0, 3, 5, 0],
        [0, 0, 0, 4.5, 0, 3, 5, 2],
        [16, 16, 0, 1, 0, 3, 2, 0],
        [12, 0, -2.5, 5.5, 0, 2, 7, 0],
        [16, 0, -6.5, 5, 0, 6, 8, 0],
        [12, 7, 2.5, 5.5, 0, 2, 7, 0],
        [16, 8, 6.5, 5, 0, 6, 8, 0],
      ],
    },
    // The squid's eight tentacles hang from the body; lift the whole model so
    // the tips rest on the ground instead of sinking into it.
    squid: {
      skin: "squid",
      parts: [
        [0, 0, 0, 26, 0, 12, 16, 12],
        [48, 0, 5, 19, 0, 2, 18, 2],
        [48, 0, 3.5355, 19, 3.5355, 2, 18, 2],
        [48, 0, 0, 19, 5, 2, 18, 2],
        [48, 0, -3.5355, 19, 3.5355, 2, 18, 2],
        [48, 0, -5, 19, 0, 2, 18, 2],
        [48, 0, -3.5355, 19, -3.5355, 2, 18, 2],
        [48, 0, 0, 19, -5, 2, 18, 2],
        [48, 0, 3.5355, 19, -3.5355, 2, 18, 2],
      ],
    },
    glow_squid: {
      skin: "glow_squid",
      parts: [
        [0, 0, 0, 26, 0, 12, 16, 12],
        [48, 0, 5, 19, 0, 2, 18, 2],
        [48, 0, 3.5355, 19, 3.5355, 2, 18, 2],
        [48, 0, 0, 19, 5, 2, 18, 2],
        [48, 0, -3.5355, 19, 3.5355, 2, 18, 2],
        [48, 0, -5, 19, 0, 2, 18, 2],
        [48, 0, -3.5355, 19, -3.5355, 2, 18, 2],
        [48, 0, 0, 19, -5, 2, 18, 2],
        [48, 0, 3.5355, 19, -3.5355, 2, 18, 2],
      ],
    },
    // Fish lie on their side in vanilla when out of water; keep the upright
    // swimming pose here so a cod on land still reads as a fish.
    cod: {
      skin: "cod",
      parts: [
        [11, 0, 0, 2, -1.5, 2, 4, 3],
        [0, 0, 0, 2.5, -3.5, 2, 3, 1],
        [0, 0, 0, 2, 3.5, 2, 4, 7],
        [22, 4, 2, 1, 0, 2, 0, 2, [0, 0, -45]],
        [22, 1, -2, 1, 0, 2, 0, 2, [0, 0, 45]],
        [20, -6, 0, 4.5, 2, 0, 1, 6],
        [22, 3, 0, 2, 9, 0, 4, 4],
      ],
    },
    // The 26.3 nautilus is a shell with a fleshy head poking out the front.
    // Its mesh is authored facing +Z (unlike the other mobs), so the whole
    // group gets a 180 degree base rotation before the entity yaw.
    nautilus: {
      skin: "nautilus",
      yawOffset: 180,
      parts: [
        [0, 0, 0, 13, 0, 14, 10, 16],
        [0, 26, 0, 4, 2, 14, 8, 20],
        [48, 26, 0, 4, 5, 14, 8, 0],
        [0, 54, 0, 4, 10.3, 10, 8, 14],
        [0, 76, 0, 4, 13.3, 10, 8, 0],
        [54, 62, 0, 2, 15.3, 10, 4, 4],
        [54, 54, 0, 6, 15.3, 10, 4, 4],
        [54, 70, 0, 4, 15.3, 6, 4, 4],
      ],
    },
  };

  const entityMaterials = new Map();
  const mobModelTemplates = new Map();

  // Slime's gel texture is drawn with alpha, so an alpha-tested cutout would
  // leave only the eyes floating. Draw it translucent instead.
  const SKIN_STYLE = {
    slime: { transparent: true, opacity: 0.72, alphaTest: 0.05, depthWrite: false },
  };

  function entitySkinMaterial(name) {
    if (entityMaterials.has(name)) return entityMaterials.get(name);
    const info = window.ENTITY_SKINS && window.ENTITY_SKINS[name];
    if (!info) return null;
    const tex = new THREE.TextureLoader().load(`assets/${info.file}`);
    tex.flipY = false;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    if ("colorSpace" in tex) tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshLambertMaterial({
      map: tex,
      vertexColors: true,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      ...(SKIN_STYLE[name] || {}),
    });
    mat.userData.cached = true;
    entityMaterials.set(name, mat);
    return mat;
  }

  /// One packed-skin box, centred on its own origin. Same UV layout the Steve
  /// rig uses, so `pushFace` does the face orientation.
  function skinBoxGeometry(wPx, hPx, dPx, u, v, texW, texH, inflate = 0) {
    const buffers = { positions: [], normals: [], uvs: [], colors: [], indices: [] };
    const hw = wPx / 32 + inflate;
    const hh = hPx / 32 + inflate;
    const hd = dPx / 32 + inflate;
    const bounds = [-hw, -hh, -hd, hw, hh, hd];
    const rect = (x, y, w, h) => ({ u: x / texW, v: y / texH, su: w / texW, sv: h / texH });
    const white = 0xffffff;
    pushFace(buffers, "north", bounds, rect(u + dPx, v + dPx, wPx, hPx), white, 0, null, null, 0);
    pushFace(buffers, "south", bounds, rect(u + dPx + wPx + dPx, v + dPx, wPx, hPx), white, 0, null, null, 0);
    pushFace(buffers, "east", bounds, rect(u, v + dPx, dPx, hPx), white, 0, null, null, 0);
    pushFace(buffers, "west", bounds, rect(u + dPx + wPx, v + dPx, dPx, hPx), white, 0, null, null, 0);
    pushFace(buffers, "up", bounds, rect(u + dPx, v, wPx, dPx), white, 0, null, null, 0);
    pushFace(buffers, "down", bounds, rect(u + dPx + wPx, v, wPx, dPx), white, 0, null, null, 0);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(buffers.positions, 3));
    geom.setAttribute("normal", new THREE.Float32BufferAttribute(buffers.normals, 3));
    geom.setAttribute("uv", new THREE.Float32BufferAttribute(buffers.uvs, 2));
    geom.setAttribute("color", new THREE.Float32BufferAttribute(buffers.colors, 3));
    geom.setIndex(buffers.indices);
    geom.computeBoundingSphere();
    return geom;
  }

  /// A mob built from MOB_MODELS, feet at the group origin. Cached per kind;
  /// callers clone it, so every zombie shares the same geometry and material.
  function mobModel(kind) {
    const key = (kind || "").replace(/^minecraft:/, "");
    const spec = MOB_MODELS[key];
    if (!spec || !entitySkinMaterial(spec.skin)) return null;
    const template = mobModelTemplates.get(key);
    if (template) return template.clone();

    const group = new THREE.Group();
    // Most meshes are authored facing -Z (so the entity yaw applies directly);
    // a model built the other way gets a fixed half turn inside the wrapper.
    const body = spec.yawOffset ? new THREE.Group() : group;
    if (spec.yawOffset) {
      body.rotation.y = THREE.MathUtils.degToRad(spec.yawOffset);
      group.add(body);
    }
    for (const part of spec.parts) {
      const [u, v, x, y, z, w, h, d, rot, inflate, skinName] = part;
      const skin = (skinName && window.ENTITY_SKINS[skinName]) || window.ENTITY_SKINS[spec.skin];
      const mat = entitySkinMaterial(skinName || spec.skin);
      if (!skin || !mat) continue;
      // Inflate is in skin pixels like the vanilla model, not blocks.
      const geom = skinBoxGeometry(w, h, d, u, v, skin.w, skin.h, (inflate || 0) / 32);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(x / 16, y / 16, z / 16);
      if (rot) {
        mesh.rotation.set(
          THREE.MathUtils.degToRad(rot[0]),
          THREE.MathUtils.degToRad(rot[1]),
          THREE.MathUtils.degToRad(rot[2])
        );
      }
      body.add(mesh);
    }
    if (spec.scale) group.scale.setScalar(spec.scale);
    mobModelTemplates.set(key, group);
    return group.clone();
  }

  /// Non-player entities get a box sized roughly to the mob, feet on the
  /// ground. Cached and cloned so a snapshot rebuild reuses geometry.
  function mobMarker(kind) {
    const key = (kind || "minecraft:unknown").replace(/^minecraft:/, "");
    if (texturesEnabled) {
      const model = mobModel(key);
      if (model) return model;
    }
    const template = mobTemplates.get(key);
    if (template) return template.clone();

    const small = key === "item" || key === "experience_orb";
    const wide = key.includes("spider") || key.includes("boat");
    const width = small ? 0.3 : wide ? 1.0 : 0.62;
    const height = small ? 0.3 : key === "player" ? 1.8 : key.includes("slime") ? 0.9 : 1.7;

    const color = MOB_COLORS[key] ?? colorFor(`minecraft:${key}`);
    const mat = new THREE.MeshLambertMaterial({ map: mobTexture(key, color) });
    mat.userData.cached = true;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, width), mat);
    mesh.position.y = height / 2;

    const group = new THREE.Group();
    group.add(mesh);
    mobTemplates.set(key, group);
    return group.clone();
  }

  function makeBotMarker() {
    const built = buildSteveCharacter();
    const group = new THREE.Group();
    group.add(built.character);

    // Floating Nametag + Health + Food Bar Sprite above Steve's head
    statusCanvas = document.createElement("canvas");
    statusCanvas.width = 360;
    statusCanvas.height = 84;
    statusCtx = statusCanvas.getContext("2d");
    statusTexture = new THREE.CanvasTexture(statusCanvas);
    statusTexture.magFilter = THREE.NearestFilter;
    statusTexture.minFilter = THREE.NearestFilter;
    statusTexture.generateMipmaps = false;
    if ("colorSpace" in statusTexture) statusTexture.colorSpace = THREE.SRGBColorSpace;

    const spriteMat = new THREE.SpriteMaterial({
      map: statusTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    spriteMat.userData.cached = true;
    const statusSprite = new THREE.Sprite(spriteMat);
    statusSprite.position.set(0, 2.38, 0);
    statusSprite.scale.set(2.45, 0.57, 1);
    statusSprite.renderOrder = 10;
    group.add(statusSprite);

    steveParts = built;

    loadHudIcons();
    updateStatusSprite("JaxBot", 20, 20);
    group.visible = false;
    return group;
  }

  function loadHudIcons() {
    const names = ["heart_empty", "heart_full", "heart_half", "food_empty", "food_full", "food_half"];
    let loaded = 0;
    for (const n of names) {
      const img = new Image();
      img.onload = () => {
        loaded++;
        if (loaded === names.length) {
          hudIconsReady = true;
          lastStatusKey = "";
          const bot = window.WORLD_STATE?.bot;
          if (bot) updateStatusSprite(bot.name || "JaxBot", bot.health ?? 20, bot.food ?? 20);
        }
      };
      img.src = `assets/hud/${n}.png`;
      hudIcons[n] = img;
    }
  }

  function drawFallbackHeart(ctx, x, y, size, state) {
    ctx.fillStyle = "#1a0a0d";
    ctx.fillRect(x + 2, y + 2, size - 4, size - 4);
    if (state === 0) return;
    ctx.fillStyle = "#e83434";
    const w = state === 1 ? Math.floor((size - 4) / 2) : size - 4;
    ctx.fillRect(x + 2, y + 2, w, size - 5);
  }

  function drawFallbackFood(ctx, x, y, size, state) {
    ctx.fillStyle = "#1c120a";
    ctx.fillRect(x + 2, y + 2, size - 4, size - 4);
    if (state === 0) return;
    ctx.fillStyle = "#c97b36";
    const w = state === 1 ? Math.floor((size - 4) / 2) : size - 4;
    ctx.fillRect(x + 2, y + 2, w, size - 5);
  }

  function updateStatusSprite(name, health, food) {
    if (!statusCtx || !statusTexture) return;
    const hVal = Math.max(0, Math.min(20, Math.round(health ?? 20)));
    const fVal = Math.max(0, Math.min(20, Math.round(food ?? 20)));
    const key = `${name}:${hVal}:${fVal}:${hudIconsReady}`;
    if (key === lastStatusKey) return;
    lastStatusKey = key;

    const w = statusCanvas.width;
    const h = statusCanvas.height;
    const ctx = statusCtx;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    // Translucent dark HUD backdrop
    ctx.fillStyle = "rgba(10, 14, 24, 0.78)";
    ctx.fillRect(4, 4, w - 8, h - 8);
    ctx.strokeStyle = "rgba(120, 155, 220, 0.45)";
    ctx.lineWidth = 2;
    ctx.strokeRect(4, 4, w - 8, h - 8);

    // Nametag + numeric readout
    ctx.font = "bold 17px ui-monospace, Consolas, monospace";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#f2f6ff";
    ctx.textAlign = "left";
    ctx.fillText(name || "JaxBot", 16, 12);

    ctx.font = "bold 14px ui-monospace, Consolas, monospace";
    ctx.textAlign = "right";
    ctx.fillStyle = "#ff7b7b";
    ctx.fillText(`${hVal}/20`, w / 2 - 10, 14);
    ctx.fillStyle = "#e6a45c";
    ctx.fillText(`${fVal}/20`, w - 16, 14);

    // 10 Hearts (left) + 10 Food drumsticks (right)
    const iconSize = 15;
    const step = 15.5;
    const heartsStartX = 14;
    const barY = 44;

    for (let i = 0; i < 10; i++) {
      const hx = Math.round(heartsStartX + i * step);
      const pts = hVal - i * 2;
      const state = pts >= 2 ? 2 : pts === 1 ? 1 : 0;
      if (hudIconsReady) {
        ctx.drawImage(hudIcons.heart_empty, hx, barY, iconSize, iconSize);
        if (state === 2) ctx.drawImage(hudIcons.heart_full, hx, barY, iconSize, iconSize);
        else if (state === 1) ctx.drawImage(hudIcons.heart_half, hx, barY, iconSize, iconSize);
      } else {
        drawFallbackHeart(ctx, hx, barY, iconSize, state);
      }
    }

    const foodStartX = w - 14 - 9 * step - iconSize;
    for (let i = 0; i < 10; i++) {
      const fx = Math.round(foodStartX + i * step);
      const pts = fVal - i * 2;
      const state = pts >= 2 ? 2 : pts === 1 ? 1 : 0;
      if (hudIconsReady) {
        ctx.drawImage(hudIcons.food_empty, fx, barY, iconSize, iconSize);
        if (state === 2) ctx.drawImage(hudIcons.food_full, fx, barY, iconSize, iconSize);
        else if (state === 1) ctx.drawImage(hudIcons.food_half, fx, barY, iconSize, iconSize);
      } else {
        drawFallbackFood(ctx, fx, barY, iconSize, state);
      }
    }

    statusTexture.needsUpdate = true;
  }

  function configureAtlas(tex) {
    tex.flipY = false;
    tex.magFilter = THREE.NearestFilter;
    // Mipmaps on: with a nearest minification filter the terrain turned into
    // white-noise aliasing a few blocks away, which reads as "no texture".
    // Nearest across mip levels keeps the texels crisp.
    tex.minFilter = THREE.NearestMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = renderer?.capabilities.getMaxAnisotropy?.() ?? 1;
    if ("colorSpace" in tex) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
  }

  const SETTINGS_KEY = "mcai.viewer.settings";

  /// Read the toggles before the first mesh build, so a reload keeps the view
  /// the user left. Private mode and a corrupt entry both fall back to the
  /// defaults instead of throwing during init.
  function readSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
      if (!saved || typeof saved !== "object") return;
      if (typeof saved.cutaway === "boolean") cutaway = saved.cutaway;
      if (typeof saved.textures === "boolean") texturesEnabled = saved.textures;
    } catch { /* keep the defaults */ }
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ cutaway, textures: texturesEnabled }));
    } catch { /* storage blocked: the toggles still work for this session */ }
  }

  /// Push the current pair into the settings switches, so a toolbar change and
  /// a reload always show the state that is actually in use.
  function syncSettingsUi() {
    const cutBox = document.getElementById("set-cutaway");
    if (cutBox) cutBox.checked = cutaway;
    const texBox = document.getElementById("set-textures");
    if (texBox) texBox.checked = texturesEnabled;
  }

  function applyCutaway(on) {
    cutaway = on;
    syncSettingsUi();
    saveSettings();
    lastUpdated = -1;
    loadSnapshot();
  }

  function applyTextures(on) {
    texturesEnabled = on;
    cellCache.clear();
    geometryCache.clear();
    // The markers were built with the old look (mob skins vs flat boxes), so
    // they are rebuilt from the next snapshot rather than patched.
    for (const marker of entityMarkers.values()) dropMarker(marker);
    entityMarkers.clear();
    syncSettingsUi();
    saveSettings();
    lastUpdated = -1;
    loadSnapshot();
  }

  function setSettingsOpen(open) {
    const panel = document.getElementById("settings");
    const button = document.getElementById("btn-settings");
    if (!panel) return;
    panel.hidden = !open;
    button?.classList.toggle("on", open);
    button?.setAttribute("aria-expanded", String(open));
  }

  function init() {
    readSettings();
    syncSettingsUi();
    atlasTexture = new THREE.TextureLoader().load("assets/textures.png", () => {
      // Padding a canvas needs same-origin pixels; a file:// image taints the
      // canvas and WebGL would refuse to upload it. Offline then falls back to
      // the unpadded atlas with mipmaps off: no holes, slightly more aliasing.
      let atlas = null;
      const image = atlasTexture.image;
      if (image && image.width && location.protocol !== "file:") {
        atlas = buildPaddedAtlas(image, image.width, image.height);
      }
      if (atlas) {
        const source = atlasTexture;
        atlasTexture = new THREE.CanvasTexture(atlas.canvas);
        configureAtlas(atlasTexture);
        atlasUV = atlasMapper(atlas);
        source.dispose();
      } else {
        atlasUV = null;
        configureAtlas(atlasTexture);
        atlasTexture.generateMipmaps = false;
        atlasTexture.minFilter = THREE.NearestFilter;
      }

      opaqueAtlasMaterial = new THREE.MeshLambertMaterial({
        map: atlasTexture,
        vertexColors: true,
        alphaTest: 0.5,
        side: THREE.DoubleSide,
      });
      opaqueAtlasMaterial.userData.cached = true;

      translucentAtlasMaterial = new THREE.MeshLambertMaterial({
        map: atlasTexture,
        vertexColors: true,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      translucentAtlasMaterial.userData.cached = true;

      geometryCache.clear();
      lastUpdated = -1;
      loadSnapshot();
    });
    configureAtlas(atlasTexture);
    loadItemAtlas();
    loadIconSources();

    scene = new THREE.Scene();
    scene.background = makeSkyTexture();
    scene.fog = new THREE.Fog(HORIZON_COLOR, 140, 520);

    camera = new THREE.PerspectiveCamera(70, canvasHost.clientWidth / canvasHost.clientHeight, 0.1, 3000);
    camera.rotation.order = "YXZ";
    camera.position.set(0, 90, 90);

    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(canvasHost.clientWidth, canvasHost.clientHeight);
    if ("outputColorSpace" in renderer) renderer.outputColorSpace = THREE.SRGBColorSpace;
    canvasHost.appendChild(renderer.domElement);

    const sun = new THREE.DirectionalLight(0xfff6e0, 1.35);
    sun.position.set(80, 160, 60);
    scene.add(sun);
    scene.add(new THREE.HemisphereLight(0xdff2ff, 0x8ea878, 0.85));
    scene.add(new THREE.AmbientLight(0xffffff, 0.45));

    const grid = new THREE.GridHelper(512, 32, 0x3b4a70, 0x1d2540);
    grid.position.y = -0.5;
    scene.add(grid);

    worldGroup = new THREE.Group();
    lineGroup = new THREE.Group();
    entityGroup = new THREE.Group();
    // Job markup lives outside worldGroup so a snapshot rebuild does not wipe it.
    overlayGroup = new THREE.Group();
    // The dig marker gets its own group: `setOverlay` is the job panel's and
    // clears everything in `overlayGroup` on every edit.
    digGroup = new THREE.Group();
    // One reusable highlight box for the inspect picker.
    selectGroup = new THREE.Group();
    {
      const geometry = new THREE.BoxGeometry(1, 1, 1);
      const fill = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color: 0x63e6ff,
        transparent: true,
        opacity: 0.1,
        depthWrite: false,
      }));
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry),
        new THREE.LineBasicMaterial({ color: 0x63e6ff, transparent: true, opacity: 0.9, depthTest: false })
      );
      selectGroup.add(fill, edges);
      selectGroup.visible = false;
      selectGroup.renderOrder = 3;
    }
    botGroup = makeBotMarker();
    scene.add(worldGroup, lineGroup, entityGroup, overlayGroup, digGroup, selectGroup, botGroup);

    bindControls();
    // Debug handle: jump the free camera to a coordinate from the console.
    window.__viewer = {
      scene,
      camera,
      pose(x, y, z, yawDeg = 0, pitchDeg = 0) {
        camera.position.set(x, y, z);
        yaw = THREE.MathUtils.degToRad(yawDeg);
        pitch = THREE.MathUtils.degToRad(pitchDeg);
      },
      /// Block under a screen point, or null.
      cellAt,
      /// Colour marks over the world: `{cell:[x,y,z], color}` for one block,
      /// `{min:[..], max:[..], color}` for a region.
      setOverlay,
      /// Route the next click on the world to `fn(cell)`. Pass null to stop.
      onPick(fn) {
        // The job builder and the inspect picker both own the click; the panel
        // wins because it just armed a field.
        if (fn) setInspectMode(false);
        pickHandler = fn;
      },
    };
    window.addEventListener("resize", onResize);
    document.getElementById("btn-focus")?.addEventListener("click", focusBot);
    document.getElementById("btn-top")?.addEventListener("click", topView);
    document.getElementById("btn-reload")?.addEventListener("click", () => { lastUpdated = -1; loadSnapshot(); });
    document.getElementById("btn-settings")?.addEventListener("click", () => {
      setSettingsOpen(document.getElementById("settings")?.hidden ?? true);
    });
    document.getElementById("settings-close")?.addEventListener("click", () => setSettingsOpen(false));
    document.getElementById("set-cutaway")?.addEventListener("change", e => applyCutaway(e.currentTarget.checked));
    document.getElementById("set-textures")?.addEventListener("change", e => applyTextures(e.currentTarget.checked));
    document.addEventListener("pointerdown", e => {
      const panel = document.getElementById("settings");
      if (!panel || panel.hidden) return;
      if (panel.contains(e.target) || document.getElementById("btn-settings")?.contains(e.target)) return;
      setSettingsOpen(false);
    });
    document.getElementById("btn-fp")?.addEventListener("click", e => {
      firstPerson = !firstPerson;
      const label = e.currentTarget.querySelector(".lbl");
      const text = firstPerson ? "Third person" : "First person";
      if (label) label.textContent = text; else e.currentTarget.textContent = text;
      if (botGroup.visible || firstPerson) focusBot();
    });
    document.getElementById("btn-dig")?.addEventListener("click", startDigPick);
    document.getElementById("btn-inspect")?.addEventListener("click", () => setInspectMode(!inspectMode));
    document.getElementById("insp-close")?.addEventListener("click", closeInspect);

    loadSnapshot();
    setInterval(loadSnapshot, 1500);
    setInterval(pollMotion, 100);
    animate();
  }

  function bindControls() {
    const el = renderer.domElement;
    let dragging = false;
    let lastX = 0, lastY = 0;
    let travel = 0;

    el.addEventListener("mousedown", e => {
      if (e.button !== 0) return;
      dragging = true;
      travel = 0;
      lastX = e.clientX; lastY = e.clientY;
    });
    window.addEventListener("mouseup", e => {
      const wasDragging = dragging;
      dragging = false;
      // A click is a press that did not pan the camera: that is the one the job
      // builder wants, and the only case where the block under the cursor is
      // still the block the user aimed at.
      if (wasDragging && travel < 5) {
        if (inspectMode) {
          inspectAt(e.clientX, e.clientY);
        } else if (pickHandler) {
          const cell = cellAt(e.clientX, e.clientY);
          if (cell) pickHandler(cell);
        }
      }
    });
    window.addEventListener("mousemove", e => {
      if (!dragging) return;
      travel += Math.abs(e.clientX - lastX) + Math.abs(e.clientY - lastY);
      yaw -= (e.clientX - lastX) * 0.004;
      pitch -= (e.clientY - lastY) * 0.004;
      pitch = Math.max(-1.5, Math.min(1.5, pitch));
      lastX = e.clientX; lastY = e.clientY;
    });
    el.addEventListener("wheel", e => {
      e.preventDefault();
      flySpeed = Math.max(4, Math.min(160, flySpeed * (e.deltaY > 0 ? 0.9 : 1.1)));
    }, { passive: false });

    window.addEventListener("keydown", e => {
      keys.add(e.code);
      // A digit typed into the job form is text, not a shortcut.
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || "");
      if (!typing && !e.repeat && (e.code === "Digit1" || e.key === "1")) {
        e.preventDefault();
        setInspectMode(!inspectMode);
      }
      if (e.key === "Escape") {
        if (digPicking) stopDigPick();
        else if (inspectMode) setInspectMode(false);
        else if (!(document.getElementById("settings")?.hidden ?? true)) setSettingsOpen(false);
        else closeInspect();
      }
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    });
    window.addEventListener("keyup", e => keys.delete(e.code));
  }

  function onResize() {
    if (!renderer) return;
    const w = canvasHost.clientWidth, h = canvasHost.clientHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }

  function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.1);

    const forward = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const move = new THREE.Vector3();
    if (keys.has("KeyW") || keys.has("ArrowUp")) move.add(forward);
    if (keys.has("KeyS") || keys.has("ArrowDown")) move.sub(forward);
    if (keys.has("KeyD") || keys.has("ArrowRight")) move.add(right);
    if (keys.has("KeyA") || keys.has("ArrowLeft")) move.sub(right);
    if (keys.has("Space") || keys.has("KeyE")) move.y += 1;
    if (keys.has("ShiftLeft") || keys.has("ShiftRight") || keys.has("KeyQ")) move.y -= 1;
    if (move.lengthSq() > 0) camera.position.addScaledVector(move.normalize(), flySpeed * dt);

    if (steveParts && botGroup.visible) {
      walkEnergy = Math.max(0, walkEnergy - dt * 2.5);
      walkPhase += dt * (2.2 + walkEnergy * 9.0);
      const swing = Math.sin(walkPhase) * (0.04 + walkEnergy * 0.55);
      steveParts.rightArmPivot.rotation.x = swing;
      steveParts.leftArmPivot.rotation.x = -swing;
      steveParts.rightLegPivot.rotation.x = -swing;
      steveParts.leftLegPivot.rotation.x = swing;
    }

    camera.rotation.y = yaw;
    camera.rotation.x = pitch;

    // Dropped items are flat quads; make them face the camera so they read as
    // icons rather than as cards seen edge-on.
    entityGroup.traverse((object) => {
      if (object.userData.billboard) object.quaternion.copy(camera.quaternion);
    });

    renderer.render(scene, camera);

    fpsFrames++;
    const now = performance.now();
    if (!fpsStamp) fpsStamp = now;
    else if (now - fpsStamp >= 500) {
      const fps = (fpsFrames * 1000) / (now - fpsStamp);
      const stats = window.__viewerStats;
      const hidden = stats ? ` · ${stats.hidden} buried` : "";
      const fpsEl = document.getElementById("fps");
      if (fpsEl) fpsEl.textContent = `${Math.round(fps)} fps · ${(1000 / fps).toFixed(1)} ms${hidden}`;
      fpsFrames = 0;
      fpsStamp = now;
    }
  }

  function loadSnapshot() {
    document.getElementById("world-state-script")?.remove();
    const script = document.createElement("script");
    script.id = "world-state-script";
    script.src = `world_state.js?t=${Date.now()}`;
    const apply = () => {
      if (window.WORLD_STATE) applySnapshot(window.WORLD_STATE);
    };
    script.onload = apply;
    document.head.appendChild(script);
    // On file:// the load event can beat the script body; retry once after it lands.
    clearTimeout(snapshotRetry);
    snapshotRetry = setTimeout(apply, 300);
  }

  function clearGroup(group) {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse(obj => {
        if (obj.material) {
          const list = Array.isArray(obj.material) ? obj.material : [obj.material];
          list.forEach(m => { if (!m.userData?.cached) m.dispose(); });
        }
      });
    }
  }

  /// The server's entity index, stable for the life of the entity and the same
  /// number the motion feed carries. A snapshot from an older bot has no ids;
  /// those markers fall back to kind and position, so they are rebuilt each
  /// time — the behaviour before the feed existed.
  function entityKey(entity) {
    if (entity.id !== undefined && entity.id !== null) return `e${entity.id}`;
    return `${entity.kind}|${entity.name || ""}|${entity.x.toFixed(2)}|${entity.z.toFixed(2)}`;
  }

  /// Removes one marker and frees the materials it owns. Shared/cached
  /// materials (mob skins, name tags, item sprites) are kept for the next clone.
  function dropMarker(marker) {
    entityGroup.remove(marker);
    marker.traverse(obj => {
      if (!obj.material) return;
      const list = Array.isArray(obj.material) ? obj.material : [obj.material];
      list.forEach(m => { if (!m.userData?.cached) m.dispose(); });
    });
  }

  function applySnapshot(data) {
    if (data.updated === lastUpdated) return;
    lastUpdated = data.updated;
    lastSnapshotMs = data.updated_ms ?? 0;

    clearGroup(worldGroup);
    clearGroup(lineGroup);

    const palette = data.palette || [];
    const bot = data.bot || null;
    const cutoff = cutaway && bot ? Math.floor(bot.y) + 2 : Infinity;

    const opaque = new Uint8Array(palette.length);
    const selfCull = new Uint8Array(palette.length);
    for (let i = 1; i < palette.length; i++) {
      const name = paletteId(palette[i]);
      if (isAirName(name)) continue;
      if (isTranslucentBlock(name) || isSelfCulling(name)) {
        selfCull[i] = 1;
        continue;
      }
      if (!occupiesCell(name)) continue;
      // A block with no geometry (light, barrier, structure_void) is invisible
      // in the world. If it counted as solid it would cull the faces of every
      // block around it, which is what put rectangular holes in the floor.
      if (geometryFor(name) === emptyGeometry) continue;
      opaque[i] = 1;
    }

    const chunks = indexChunks(data, cutoff);
    lastChunks = chunks;
    lastPalette = palette;
    // The block scan can finish a second after these components were read, so
    // the snapshot may be older than the last motion frame. In that case the
    // live position wins and the snapshot only refreshes kind/health/filters.
    const snapshotMs = data.updated_ms ?? 0;
    const liveWins = lastMotionT > snapshotMs;
    const prevBot = lastBot;
    lastBot = bot;
    lastEntities = [];
    // Keyed by `palette index << 6 | face mask`, so every block sharing a name
    // and a visible-face set batches into one instanced mesh.
    const instances = new Map();
    let hidden = 0;

    for (const chunk of data.chunks || []) {
      for (const layer of chunk.layers || []) {
        if (layer.y > cutoff) continue;
        const blocks = layer.blocks || "";
        const y = layer.y;
        for (let i = 0; i < blocks.length; i += 2) {
          const idx = decodeBase36(blocks[i]) * 36 + decodeBase36(blocks[i + 1]);
          if (idx === 0 || idx >= palette.length) continue;
          if (isAirName(paletteId(palette[idx]))) continue;
          const local = i >> 1;
          const worldX = chunk.x * 16 + (local & 15);
          const worldZ = chunk.z * 16 + (local >> 4);
          const mask = faceMask(chunks, worldX, y, worldZ, idx, opaque, selfCull);
          if (mask === 63) {
            hidden++;
            continue;
          }
          const key = (idx << 6) | mask;
          let entry = instances.get(key);
          if (!entry) {
            const name = paletteId(palette[idx]);
            const props = paletteProps(palette[idx]);
            entry = {
              name,
              mask,
              yaw: stateYaw(name, props),
              data: [],
              cells: [],
              count: 0,
            };
            instances.set(key, entry);
          }
          // Column-major translation, written straight into the instance
          // buffer: no Matrix4 per block.
          entry.data.push(
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            worldX + 0.5, y + 0.5, worldZ + 0.5, 1
          );
          // Kept for picking: a ray hits an instance index, and the job builder
          // needs the block coordinate behind it.
          entry.cells.push(worldX, y, worldZ);
          entry.count++;
        }
      }

      const height = Math.max(1, (data.y_max ?? 70) - (data.y_min ?? 60) + 1);
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(16, height, 16)),
        new THREE.LineBasicMaterial({ color: 0x5066a0, transparent: true, opacity: 0.35 })
      );
      edges.position.set(chunk.x * 16 + 8, ((data.y_min ?? 0) + (data.y_max ?? 0)) / 2 + 0.5, chunk.z * 16 + 8);
      lineGroup.add(edges);
    }

    const ordered = [...instances.values()].sort(
      (a, b) => Number(isTranslucentBlock(a.name)) - Number(isTranslucentBlock(b.name))
    );

    for (const entry of ordered) {
      const geom = geometryFor(entry.name, entry.mask, entry.yaw);
      if (geom === emptyGeometry) continue;
      const mat = materialsFor(entry.name, geom);
      const mesh = new THREE.InstancedMesh(geom, mat, entry.count);
      mesh.instanceMatrix.array.set(entry.data);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.userData.cells = new Int32Array(entry.cells);
      mesh.renderOrder = isTranslucentBlock(entry.name) ? 2 : 0;
      worldGroup.add(mesh);
    }

    window.__viewerStats = { hidden, visible: ordered.reduce((n, e) => n + e.count, 0) };

    // Entity markers outlive a snapshot: the motion feed moves the ones that
    // are already drawn, so rebuilding them every 2 s would defeat it and make
    // the mobs stutter. Reconcile by the server's entity id instead — add what
    // appeared, move what stayed, drop what left.
    const seen = new Set();
    for (const entity of data.entities || []) {
      // The cutaway hides terrain above the slice, so an entity up there would
      // float in clear air. Same for anything standing inside what is still
      // solid rock — that is a cave mob, not something on screen — and for
      // anything outside the exported slice, which has no ground to stand on.
      if (cutaway && entity.y > cutoff) continue;
      if (entity.y + 1 < (data.y_min ?? -Infinity) || entity.y > (data.y_max ?? Infinity) + 1) continue;
      const kind = entity.kind || "minecraft:unknown";
      if (kind !== "minecraft:player" && insideSolid(chunks, entity, opaque)) continue;

      const key = entityKey(entity);
      // A recycled index can come back as another kind (a despawned cod, a
      // spawned creeper). The motion feed carries no kind, so the snapshot is
      // the only place that can notice and rebuild.
      const look = `${kind}|${entity.name || ""}|${entity.item || ""}`;
      let marker = entityMarkers.get(key);
      if (marker && marker.userData.look !== look) {
        dropMarker(marker);
        entityMarkers.delete(key);
        marker = null;
      }
      const fresh = !marker;
      if (fresh) {
        marker = kind === "minecraft:player" ? playerMarker(entity.name) : entityMarker(entity);
        marker.userData.look = look;
        entityMarkers.set(key, marker);
        entityGroup.add(marker);
      }
      if (fresh || !liveWins) {
        marker.position.set(entity.x, entity.y, entity.z);
        // Vanilla yaw 0 faces +Z (south); the box models are built facing -Z.
        marker.rotation.y = mcYaw(entity.yaw ?? 0);
      } else {
        // Keep the marker where the motion feed put it and carry that spot
        // into the fresh record, so picking and the inspect card agree.
        const live = marker.userData.entity;
        if (live) {
          entity.x = live.x;
          entity.y = live.y;
          entity.z = live.z;
          entity.yaw = live.yaw;
          entity.distance = undefined;
        }
      }
      // Picking walks up from the hit mesh to this record; it is the same
      // record the motion feed mutates in place.
      marker.userData.entity = entity;
      marker.userData.isBot = kind === "minecraft:player" && !!bot && !!entity.name && entity.name === bot.name;
      lastEntities.push(entity);
      seen.add(key);
    }
    for (const [key, marker] of entityMarkers) {
      if (seen.has(key)) continue;
      dropMarker(marker);
      entityMarkers.delete(key);
    }
    if (window.__viewerStats) window.__viewerStats.entities = entityMarkers.size;

    if (bot) {
      if (liveWins && prevBot) {
        // Keep the frame the motion feed drew; the snapshot components predate
        // the scan. The next motion frame moves it again in ~100 ms.
        bot.x = prevBot.x;
        bot.y = prevBot.y;
        bot.z = prevBot.z;
        bot.yaw = prevBot.yaw;
        bot.pitch = prevBot.pitch;
      } else {
        if (lastBotPos && Math.hypot(bot.x - lastBotPos.x, bot.z - lastBotPos.z) > 0.05) {
          walkEnergy = 1;
        }
        lastBotPos = { x: bot.x, y: bot.y, z: bot.z };
        botGroup.position.set(bot.x, bot.y, bot.z);
      }

      botGroup.visible = !firstPerson;
      // The bot has no entry in `entities` (it is the camera's subject), so it
      // gets its own pickable record.
      botGroup.userData.entity = {
        kind: "minecraft:player",
        name: bot.name || "bot",
        x: bot.x,
        y: bot.y,
        z: bot.z,
        yaw: bot.yaw || 0,
        health: bot.health,
        food: bot.food,
        gamemode: bot.gamemode,
        distance: 0,
      };
      botGroup.userData.isBot = true;
      if (steveParts) {
        steveParts.character.rotation.y = mcYaw(bot.yaw);
        steveParts.headPivot.rotation.x = THREE.MathUtils.degToRad(-(bot.pitch || 0));
      }
      updateStatusSprite(bot.name || "JaxBot", bot.health ?? 20, bot.food ?? 20);

      if (!framed) {
        framed = true;
        camera.position.set(bot.x + 8, bot.y + 5.5, bot.z + 8);
        aimAt(new THREE.Vector3(bot.x, bot.y + 1.4, bot.z));
      }
      if (firstPerson) {
        camera.position.set(bot.x, bot.y + 1.62, bot.z);
        yaw = mcYaw(bot.yaw);
        pitch = THREE.MathUtils.degToRad(-(bot.pitch || 0));
      }
    } else {
      botGroup.visible = false;
      botGroup.userData.entity = null;
    }

    // Keep an open entity card on the entity it names, and its highlight box
    // on the new position.
    refreshInspect();
  }

  // --- motion between snapshots --------------------------------------------
  //
  // The snapshot is 2 s of chunk scanning; this feed is only transforms, so it
  // runs at 10 Hz. Without it the bot teleports a couple of blocks at a time
  // and the mobs look frozen between samples.

  let motionInFlight = false;

  function applyMotion(data) {
    if (!data || !Number.isFinite(data.t)) return;
    // A frame older than the snapshot on screen would drag things backwards.
    if (data.t <= lastSnapshotMs) return;
    lastMotionT = data.t;

    const bot = data.bot;
    if (bot && lastBot) {
      if (lastBotPos && Math.hypot(bot.x - lastBotPos.x, bot.z - lastBotPos.z) > 0.02) {
        walkEnergy = 1;
      }
      lastBotPos = { x: bot.x, y: bot.y, z: bot.z };
      lastBot.x = bot.x;
      lastBot.y = bot.y;
      lastBot.z = bot.z;
      lastBot.yaw = bot.yaw;
      lastBot.pitch = bot.pitch;

      botGroup.visible = !firstPerson;
      botGroup.position.set(bot.x, bot.y, bot.z);
      if (botGroup.userData.entity) {
        botGroup.userData.entity.x = bot.x;
        botGroup.userData.entity.y = bot.y;
        botGroup.userData.entity.z = bot.z;
        botGroup.userData.entity.yaw = bot.yaw;
      }
      if (steveParts) {
        steveParts.character.rotation.y = mcYaw(bot.yaw ?? 0);
        steveParts.headPivot.rotation.x = THREE.MathUtils.degToRad(-(bot.pitch || 0));
      }
      // In first person the camera rides the eyes but keeps the viewer's own
      // yaw/pitch: syncing those at 10 Hz would fight the mouse.
      if (firstPerson) camera.position.set(bot.x, bot.y + 1.62, bot.z);
    }

    for (const [id, x, y, z, yaw] of data.e || []) {
      const marker = entityMarkers.get(`e${id}`);
      if (!marker) continue;
      marker.position.set(x, y, z);
      marker.rotation.y = mcYaw(yaw ?? 0);
      const record = marker.userData.entity;
      if (record) {
        record.x = x;
        record.y = y;
        record.z = z;
        record.yaw = yaw;
        // The snapshot distance goes stale between samples; let the inspect
        // card compute it from the live positions instead.
        record.distance = undefined;
      }
    }
    refreshInspect();
  }

  /// Same origin on the LAN, loopback from a `file://` page. One request in
  /// flight at a time: a slow frame is skipped rather than queued.
  async function pollMotion() {
    if (motionInFlight || document.visibilityState === "hidden") return;
    motionInFlight = true;
    try {
      const response = await fetch(`${API}/motion`, { cache: "no-store" });
      if (response.ok) applyMotion(await response.json());
    } catch {
      // An older bot without the route still works at snapshot speed.
    } finally {
      motionInFlight = false;
    }
  }

  /// Block under a screen point, or null when the ray misses the exported world.
  ///
  /// Every block is drawn as an instance of a shared geometry, so the hit gives
  /// an instance index; the mesh carries the cell it belongs to, built alongside
  /// the instance matrix.
  function cellAt(clientX, clientY) {
    if (!renderer) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(worldGroup.children, false);
    if (hits.length === 0) return null;

    const hit = hits[0];
    const cells = hit.object.userData.cells;
    if (cells && hit.instanceId !== undefined) {
      const at = hit.instanceId * 3;
      return { x: cells[at], y: cells[at + 1], z: cells[at + 2] };
    }

    // Un-instanced fallback: step back along the face normal so a hit exactly on
    // a face plane lands in the block it belongs to, not the neighbour.
    const point = hit.point;
    const normal = hit.face?.normal;
    return {
      x: Math.floor(normal && Math.abs(normal.x) > 0.5 ? point.x - normal.x * 0.5 : point.x),
      y: Math.floor(normal && Math.abs(normal.y) > 0.5 ? point.y - normal.y * 0.5 : point.y),
      z: Math.floor(normal && Math.abs(normal.z) > 0.5 ? point.z - normal.z * 0.5 : point.z),
    };
  }

  const overlayMaterials = new Map();

  function overlayMaterial(color, opacity) {
    const key = `${color}:${opacity}`;
    let material = overlayMaterials.get(key);
    if (!material) {
      material = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthWrite: false,
      });
      overlayMaterials.set(key, material);
    }
    return material;
  }

  /// Replace the job markup drawn over the world.
  ///
  /// Marks are `{cell:[x,y,z], color}` for one block and
  /// `{min:[x,y,z], max:[x,y,z], color}` for a region, so the panel can show a
  /// sapling area, its spots and both chests at once in different colours.
  function setOverlay(marks) {
    if (!overlayGroup) return;
    for (const child of [...overlayGroup.children]) {
      overlayGroup.remove(child);
      child.geometry?.dispose();
    }

    for (const mark of marks || []) {
      const color = mark.color ?? 0x63e6ff;
      if (Array.isArray(mark.min) && Array.isArray(mark.max)) {
        const size = new THREE.Vector3(
          Math.abs(mark.max[0] - mark.min[0]) + 1,
          Math.abs(mark.max[1] - mark.min[1]) + 1,
          Math.abs(mark.max[2] - mark.min[2]) + 1
        );
        const centre = new THREE.Vector3(
          (mark.min[0] + mark.max[0]) / 2 + 0.5,
          (mark.min[1] + mark.max[1]) / 2 + 0.5,
          (mark.min[2] + mark.max[2]) / 2 + 0.5
        );
        const box = new THREE.BoxGeometry(size.x, size.y, size.z);
        const fill = new THREE.Mesh(box, overlayMaterial(color, 0.07));
        fill.position.copy(centre);
        const edges = new THREE.LineSegments(
          new THREE.EdgesGeometry(box),
          new THREE.LineBasicMaterial({ color })
        );
        edges.position.copy(centre);
        overlayGroup.add(fill, edges);
      } else if (Array.isArray(mark.cell)) {
        const [x, y, z] = mark.cell;
        const box = new THREE.BoxGeometry(1.03, 1.03, 1.03);
        const fill = new THREE.Mesh(box, overlayMaterial(color, 0.5));
        fill.position.set(x + 0.5, y + 0.5, z + 0.5);
        const edges = new THREE.LineSegments(
          new THREE.EdgesGeometry(box),
          new THREE.LineBasicMaterial({ color })
        );
        edges.position.copy(fill.position);
        overlayGroup.add(fill, edges);
      }
    }
  }

  function decodeBase36(ch) {
    const v = parseInt(ch, 36);
    return Number.isNaN(v) ? 0 : v;
  }

  // --- break a block -------------------------------------------------------
  //
  // The bot does the walking and the digging; the page picks the block and
  // narrates the stages the bot reports back. `/dig` answers as soon as the
  // work is queued, because a request that blocked for the length of a dig
  // could not show progress, so the status line is polled from `/state` until
  // the task closes.

  // Same origin when the bot serves the page (loopback or LAN), which is how a
  // phone reaches the API at all: `127.0.0.1` on a phone is the phone. A
  // `file://` page has no origin, so loopback is the only thing left to try.
  const API = location.protocol === "file:" ? "http://127.0.0.1:8788" : location.origin;

  // --- telemetry HUD -------------------------------------------------------
  //
  // One `/state` read a second fills the panel in the top-right. Same endpoint
  // the job panel uses; this side only reads. A hidden tab does not poll, which
  // matters when the page is a phone in a pocket.

  const t = {
    dot: document.getElementById("t-dot"),
    name: document.getElementById("t-name"),
    health: document.getElementById("t-health"),
    food: document.getElementById("t-food"),
    mode: document.getElementById("t-mode"),
    pos: document.getElementById("t-pos"),
    sense: document.getElementById("t-sense"),
    slots: document.getElementById("t-slots"),
    job: document.getElementById("t-job"),
  };

  function setField(el, text, title) {
    if (!el) return;
    el.textContent = text;
    if (title !== undefined) el.title = title;
  }

  /// Ten vanilla hearts or drumsticks from the jar's own HUD sprites, half
  /// icons included — the same meter the game draws above the bot's head.
  function setMeter(el, value, base) {
    if (!el) return;
    if (value === null || value === undefined || Number.isNaN(Number(value))) {
      el.replaceChildren("–");
      el.title = "";
      el.classList.remove("t-low");
      return;
    }
    const points = Math.max(0, Math.min(20, Math.round(Number(value))));
    el.replaceChildren();
    const nodes = [];
    for (let i = 0; i < 10; i++) {
      const left = points - i * 2;
      const state = left >= 2 ? "full" : left === 1 ? "half" : "empty";
      const img = document.createElement("img");
      img.src = `assets/hud/${base}_${state}.png`;
      img.alt = "";
      img.draggable = false;
      nodes.push(img);
    }
    el.append(...nodes);
    el.classList.toggle("t-low", points <= 6);
    el.title = `${points} / 20`;
  }

  function clearTelemetry() {
    if (t.dot) t.dot.className = "t-dot offline";
    setMeter(t.health, null, "heart");
    setMeter(t.food, null, "food");
    for (const key of ["mode", "pos", "sense", "slots", "job"]) {
      setField(t[key], "-", "");
    }
  }

  async function pollTelemetry() {
    if (document.visibilityState === "hidden") return;
    let state;
    try {
      const response = await fetch(`${API}/state`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      state = await response.json();
    } catch {
      clearTelemetry();
      return;
    }
    if (!state || !state.online) {
      clearTelemetry();
      return;
    }

    const bot = state.bot || {};
    const sense = state.sense || {};
    const slots = state.slots || {};
    const task = state.task;

    if (t.dot) {
      t.dot.className = "t-dot " + (state.busy ? "busy" : "online");
      t.dot.title = state.busy ? "busy" : "online";
    }
    setMeter(t.health, bot.health, "heart");
    setMeter(t.food, bot.food, "food");
    setField(t.mode, `${bot.gamemode ?? "?"}${bot.instant_break ? " · instant" : ""}`);
    setField(
      t.pos,
      `${Number(bot.x).toFixed(1)} ${Number(bot.y).toFixed(1)} ${Number(bot.z).toFixed(1)}`,
    );
    setField(t.sense, `${Number(sense.hz || 0).toFixed(1)} Hz · ${sense.age_ms ?? "–"} ms`);
    setField(t.slots, `${slots.used ?? "–"} / ${slots.total ?? "–"}`);
    if (task) {
      setField(t.job, `${task.kind || "task"} · ${task.stage || "?"}`, task.detail || "");
    } else {
      setField(t.job, "idle", "");
    }
  }

  pollTelemetry();
  setInterval(pollTelemetry, 1000);

  // --- inspect picker ------------------------------------------------------
  //
  // A bottom-centre toggle bound to `1`. One click raycasts entities (players,
  // mobs, dropped items) and the block instance grid, then shows a small card.
  // Nothing here polls: block and entity data come from the snapshot already in
  // memory, and only the inventory button touches the control API.

  const shortName = (id) => String(id || "unknown").replace(/^minecraft:/, "").replace(/_/g, " ");

  /// Blocks whose contents the bot can read through `/container`. The API has
  /// the same list; keeping it here just decides whether the card offers the
  /// button at all.
  const CONTAINER_IDS = new Set([
    "chest", "trapped_chest", "ender_chest", "barrel", "dispenser", "dropper",
    "hopper", "furnace", "blast_furnace", "smoker", "brewing_stand", "beacon",
    "crafter",
  ]);
  function isContainerName(name) {
    const key = String(name || "").replace(/^minecraft:/, "");
    return CONTAINER_IDS.has(key) || key.endsWith("shulker_box");
  }

  function setInspectMode(on) {
    inspectMode = !!on;
    if (inspectMode && digPicking) stopDigPick();
    const button = document.getElementById("btn-inspect");
    if (button) {
      button.classList.toggle("on", inspectMode);
      button.setAttribute("aria-pressed", inspectMode ? "true" : "false");
    }
    if (renderer) renderer.domElement.style.cursor = inspectMode ? "crosshair" : "";
    if (!inspectMode) closeInspect();
  }

  function closeInspect() {
    inspectTarget = null;
    const card = document.getElementById("inspect");
    if (card) card.hidden = true;
    const miss = document.getElementById("inspect-miss");
    if (miss) miss.hidden = true;
    clearTimeout(inspectMissTimer);
    if (selectGroup) selectGroup.visible = false;
  }

  function flashInspectMiss() {
    const el = document.getElementById("inspect-miss");
    if (!el) return;
    el.hidden = false;
    clearTimeout(inspectMissTimer);
    inspectMissTimer = setTimeout(() => { el.hidden = true; }, 1200);
  }

  function formatPos(entity) {
    const axis = (v) => (Number.isFinite(v) ? v.toFixed(1) : "?");
    return `${axis(entity.x)} ${axis(entity.y)} ${axis(entity.z)}`;
  }

  function entityDistance(entity) {
    if (Number.isFinite(entity.distance)) return entity.distance;
    if (!lastBot) return null;
    return Math.hypot(entity.x - lastBot.x, entity.y - lastBot.y, entity.z - lastBot.z);
  }

  function nearestEntity(prev) {
    let best = null;
    let bestDistance = 8;
    for (const entity of lastEntities) {
      if ((entity.kind || "") !== (prev.kind || "")) continue;
      if ((entity.name || null) !== (prev.name || null)) continue;
      const d = Math.hypot(entity.x - prev.x, entity.y - prev.y, entity.z - prev.z);
      if (d < bestDistance) {
        bestDistance = d;
        best = entity;
      }
    }
    return best;
  }

  /// Nearest thing under the cursor: an entity if it is in front of the block,
  /// otherwise the block instance the ray hit.
  function pickScene(clientX, clientY) {
    if (!renderer || !camera) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, camera);

    let entityHit = null;
    const targets = [];
    if (botGroup && botGroup.visible) targets.push(botGroup);
    if (entityGroup) targets.push(...entityGroup.children);
    if (targets.length) {
      for (const hit of raycaster.intersectObjects(targets, true)) {
        let node = hit.object;
        while (node && !node.userData?.entity) node = node.parent;
        if (node?.userData?.entity) {
          entityHit = { hit, node };
          break;
        }
      }
    }

    const blockHit = worldGroup
      ? raycaster.intersectObjects(worldGroup.children, false)[0] || null
      : null;

    if (entityHit && (!blockHit || entityHit.hit.distance <= blockHit.distance + 0.25)) {
      return {
        type: "entity",
        entity: entityHit.node.userData.entity,
        isBot: !!entityHit.node.userData.isBot,
        distance: entityHit.hit.distance,
      };
    }
    if (!blockHit) return null;

    const cells = blockHit.object.userData.cells;
    if (!cells || blockHit.instanceId === undefined) return null;
    const at = blockHit.instanceId * 3;
    const x = cells[at];
    const y = cells[at + 1];
    const z = cells[at + 2];
    const id = lastChunks ? idAt(lastChunks, x, y, z) : 0;
    const paletteEntry = lastPalette ? lastPalette[id] : null;
    return {
      type: "block",
      cell: [x, y, z],
      name: paletteId(paletteEntry),
      props: paletteProps(paletteEntry),
      distance: blockHit.distance,
    };
  }

  function inspectAt(clientX, clientY) {
    const pick = pickScene(clientX, clientY);
    if (!pick) {
      flashInspectMiss();
      return;
    }
    showInspect(pick);
  }

  function row(field, label, value) {
    const line = document.createElement("div");
    line.className = "row";
    if (field) line.dataset.field = field;
    const key = document.createElement("span");
    key.textContent = label;
    const val = document.createElement("b");
    val.textContent = value;
    line.append(key, val);
    return line;
  }

  function setRow(field, text) {
    const value = document.querySelector(`#insp-body [data-field="${field}"] b`);
    if (value) value.textContent = text;
  }

  function actionButton(label, className, handler) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    if (className) button.className = className;
    button.addEventListener("click", handler);
    return button;
  }

  function placeSelectBox(pick) {
    if (!selectGroup) return;
    if (!pick) {
      selectGroup.visible = false;
      return;
    }
    if (pick.type === "block") {
      const [x, y, z] = pick.cell;
      selectGroup.position.set(x + 0.5, y + 0.5, z + 0.5);
      selectGroup.scale.set(1.02, 1.02, 1.02);
    } else {
      const entity = pick.entity;
      const kind = entity.kind || "";
      const height = kind.includes("player") ? 1.8 : kind.includes("item") ? 0.35 : 1.4;
      selectGroup.position.set(entity.x, entity.y + height / 2, entity.z);
      selectGroup.scale.set(0.9, height, 0.9);
    }
    selectGroup.visible = true;
  }

  function showInspect(pick) {
    inspectTarget = pick;
    const card = document.getElementById("inspect");
    const title = document.getElementById("insp-title");
    const body = document.getElementById("insp-body");
    const actions = document.getElementById("insp-actions");
    const inventory = document.getElementById("insp-inventory");
    if (!card || !title || !body || !actions || !inventory) return;

    body.replaceChildren();
    actions.replaceChildren();
    inventory.replaceChildren();
    inventory.hidden = true;

    if (pick.type === "block") {
      const [x, y, z] = pick.cell;
      // Distance to the bot, not to the orbiting camera: the camera can be 13
      // blocks out while the bot is standing next to the block.
      const distance = lastBot
        ? Math.hypot(x + 0.5 - lastBot.x, y + 0.5 - lastBot.y, z + 0.5 - lastBot.z)
        : pick.distance;
      title.textContent = shortName(pick.name);
      body.append(
        row("id", "id", pick.name),
        row("pos", "position", `${x} ${y} ${z}`),
        row("chunk", "chunk", `${x >> 4}, ${z >> 4}`),
        row("distance", "distance", `${distance.toFixed(1)} m`)
      );
      // Jade-style state rows: one line per property the exporter recorded,
      // sorted so the card does not jump around between snapshots.
      const props = pick.props || null;
      if (props && Object.keys(props).length) {
        for (const key of Object.keys(props).sort()) {
          body.append(row(`state-${key}`, key, String(props[key])));
        }
      }
      actions.append(actionButton("Copy coords", "", () => {
        const text = `${x} ${y} ${z}`;
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(() => {});
      }));
      if (isContainerName(pick.name)) {
        const button = actionButton("Contents", "primary", () => {
          if (!inventory.hidden) {
            inventory.hidden = true;
            button.textContent = "Contents";
            return;
          }
          inventory.hidden = false;
          button.textContent = "Hide contents";
          loadContainer(inventory, pick.cell);
        });
        actions.append(button);
      }
    } else {
      const entity = pick.entity;
      const live = pick.isBot && lastBot ? lastBot : null;
      const kind = entity.kind || "minecraft:unknown";
      const living = kind.includes("player") || (kind !== "minecraft:item" && kind !== "minecraft:experience_orb");
      title.textContent = entity.name || shortName(entity.item || kind);
      body.append(
        row("kind", "kind", kind),
        ...(entity.item ? [row("item", "item", entity.item)] : []),
        row("pos", "position", formatPos(live || entity)),
        row("distance", "distance", pick.isBot ? "0.0 m" : `${(entityDistance(entity) ?? pick.distance).toFixed(1)} m`)
      );
      const health = live?.health ?? entity.health;
      if (living && Number.isFinite(health)) {
        body.append(row("health", "health", `${Math.round(health)} / 20`));
      }
      if ((live?.food ?? entity.food) !== undefined) {
        body.append(row("food", "food", String(live?.food ?? entity.food)));
      }
      if ((live?.gamemode ?? entity.gamemode) !== undefined) {
        body.append(row("mode", "mode", String(live?.gamemode ?? entity.gamemode)));
      }
      if (kind.includes("player") && Number.isFinite(entity.yaw)) {
        body.append(row("yaw", "yaw", `${Math.round(entity.yaw)}°`));
      }

      actions.append(actionButton("Focus", "", () => {
        camera.position.set(entity.x + 6, entity.y + 4, entity.z + 6);
        aimAt(new THREE.Vector3(entity.x, entity.y + 1.2, entity.z));
      }));
      if (pick.isBot) {
        actions.append(actionButton("Inventory", "primary", () => {
          if (inventory.hidden) {
            inventory.hidden = false;
            loadInventory(inventory);
          } else {
            inventory.hidden = true;
          }
        }));
      }
    }

    placeSelectBox(pick);
    card.hidden = false;
  }

  function refreshInspect() {
    const card = document.getElementById("inspect");
    if (!inspectTarget || !card || card.hidden) return;
    if (inspectTarget.type !== "entity") return;

    let entity = inspectTarget.entity;
    if (inspectTarget.isBot && lastBot) {
      entity = { ...entity, x: lastBot.x, y: lastBot.y, z: lastBot.z, yaw: lastBot.yaw, health: lastBot.health, food: lastBot.food, gamemode: lastBot.gamemode };
      inspectTarget.entity = entity;
    } else {
      const fresh = nearestEntity(entity);
      if (fresh) {
        entity = fresh;
        inspectTarget.entity = fresh;
      }
    }

    setRow("pos", formatPos(entity));
    if (Number.isFinite(entity.health)) setRow("health", `${Math.round(entity.health)} / 20`);
    if (entity.food !== undefined) setRow("food", String(entity.food));
    const distance = entityDistance(entity);
    if (distance !== null) setRow("distance", `${distance.toFixed(1)} m`);
    placeSelectBox(inspectTarget);
  }

  async function loadInventory(panel) {
    panel.replaceChildren(row("", "inventory", "loading…"));
    let state = null;
    try {
      const response = await fetch(`${API}/state`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      state = await response.json();
    } catch (error) {
      panel.replaceChildren(row("", "inventory", `unavailable: ${error.message}`));
      return;
    }
    renderInventory(panel, state);
  }

  // --- container contents ---------------------------------------------------
  //
  // A chest's slots only exist on the server, so the bot opens it for a couple
  // of ticks, copies the container half of the menu and closes it again. The
  // card never draws stale contents: every open re-reads, and any job or walk
  // in progress makes the API refuse rather than steal the bot's menu.

  async function loadContainer(panel, cell) {
    const [x, y, z] = cell;
    panel.replaceChildren(row("", "contents", "reading…"));
    try {
      const response = await fetch(`${API}/container?x=${x}&y=${y}&z=${z}`, {
        cache: "no-store",
        // Opening can wait on a server round trip; do not leave the card on
        // "reading…" forever if the connection stalls.
        signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
      renderContainer(panel, data, cell);
    } catch (error) {
      panel.replaceChildren(row("", "contents", `unavailable: ${error.message}`));
    }
  }

  function renderContainer(panel, data, cell) {
    panel.replaceChildren();
    const slots = Array.isArray(data.slots) ? data.slots : [];
    const size = Number.isFinite(data.size) && data.size > 0 ? data.size : 27;
    // Chests and barrels are 9 wide; a hopper is 5 and a furnace is 3. Anything
    // that does not divide into rows of 9 keeps a 9-wide grid.
    const cols = size === 5 ? 5 : size > 9 && size % 9 === 0 ? 9 : Math.min(9, size);

    const head = document.createElement("div");
    head.className = "inv-head";
    const label = document.createElement("span");
    label.textContent = `${shortName(data.id || "container")} · ${slots.length} / ${size}`;
    const refresh = actionButton("refresh", "", () => loadContainer(panel, cell));
    refresh.style.padding = "2px 7px";
    head.append(label, refresh);
    panel.append(head);

    const grid = document.createElement("div");
    grid.className = "inv-grid";
    grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    const bySlot = new Map(slots.map((slot) => [slot.slot, slot]));
    for (let index = 0; index < size; index++) {
      const slot = bySlot.get(index);
      const box = document.createElement("div");
      box.className = "inv-slot";
      if (!slot) box.classList.add("empty");
      const icon = slot ? slotIcon(slot.item) : null;
      if (icon) {
        icon.className = "icon";
        box.append(icon);
      } else {
        const text = document.createElement("span");
        const name = slot ? shortName(slot.item) : "";
        text.textContent = name.length > 12 ? `${name.slice(0, 11)}…` : name;
        box.append(text);
      }
      if (slot && slot.count > 1) {
        const count = document.createElement("span");
        count.className = "n";
        count.textContent = slot.count;
        box.append(count);
      }
      if (slot) box.title = `${slot.item} ×${slot.count} · slot ${slot.slot}`;
      grid.append(box);
    }
    panel.append(grid);
  }

  // --- inventory icons ------------------------------------------------------
  //
  // Block items have no sprite in items.png, so the HUD draws a small
  // isometric cube from the block's own faces. Tools, food and the rest keep
  // their sprite crop. Every icon is rendered once and cached as a canvas.

  const iconSources = { atlas: null, items: null, skins: new Map() };
  const iconCanvases = new Map();
  let lastInventory = null;

  function loadIconSources() {
    for (const [key, file] of [["atlas", "assets/textures.png"], ["items", "assets/items.png"]]) {
      const img = new Image();
      img.onload = () => {
        iconSources[key] = img;
        refreshInventory();
      };
      img.src = file;
    }
  }

  function skinIconImage(name) {
    const cached = iconSources.skins.get(name);
    if (cached) return cached;
    if (iconSources.skins.has(name)) return null; // still loading
    const info = window.ENTITY_SKINS && window.ENTITY_SKINS[name];
    if (!info) {
      iconSources.skins.set(name, 0);
      return null;
    }
    const img = new Image();
    img.onload = () => {
      iconSources.skins.set(name, img);
      refreshInventory();
    };
    img.src = `assets/${info.file}`;
    iconSources.skins.set(name, 0);
    return null;
  }

  function refreshInventory() {
    if (lastInventory && lastInventory.panel) {
      renderInventory(lastInventory.panel, lastInventory.state);
    }
  }

  /// Three visible faces of the block, preferring a full cube so a slab or
  /// torch still gets something recognisable instead of nothing.
  function iconFaces(model) {
    const elements = Array.isArray(model.elements) ? model.elements : [];
    const withAll = elements.find((el) => el.faces?.up && el.faces?.north && el.faces?.east);
    if (withAll) return withAll.faces;
    for (const el of elements) {
      const f = el.faces || {};
      const up = f.up || f.north || f.south || f.east || f.west;
      if (!up) continue;
      return {
        up,
        north: f.north || f.west || f.south || f.east || up,
        east: f.east || f.south || f.north || f.west || up,
      };
    }
    return null;
  }

  /// Map a face's unit square onto a parallelogram and shade the side faces so
  /// the cube reads as three dimensions.
  function paintFace(ctx, img, face, p00, p10, p01, shade) {
    const tex = face.texture;
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.setTransform(
      p10[0] - p00[0], p10[1] - p00[1],
      p01[0] - p00[0], p01[1] - p00[1],
      p00[0], p00[1]
    );
    ctx.drawImage(
      img,
      tex.u * img.width, tex.v * img.height,
      tex.su * img.width, tex.sv * img.height,
      0, 0, 1, 1
    );
    ctx.restore();
    if (!shade) return;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p00[0], p00[1]);
    ctx.lineTo(p10[0], p10[1]);
    ctx.lineTo(p10[0] + p01[0] - p00[0], p10[1] + p01[1] - p00[1]);
    ctx.lineTo(p01[0], p01[1]);
    ctx.closePath();
    ctx.fillStyle = `rgba(0,0,0,${shade})`;
    ctx.fill();
    ctx.restore();
  }

  function blockIconCanvas(id) {
    const key = id.replace(/^minecraft:/, "");
    const cached = iconCanvases.get(key);
    if (cached !== undefined) return cached;
    if (!window.BLOCK_STATES) return null;

    const blockKey = resolveBlockStateKey(key) || key;
    const model = firstVariant(window.BLOCK_STATES[blockKey])?.model;
    const faces = model && iconFaces(model);
    if (!faces) return null;
    const img = model.skin ? skinIconImage(model.skin) : iconSources.atlas;
    if (!img) return null;

    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d");

    // A torch, door, sapling or fence is too thin for a cube icon: draw its
    // representative (particle) tile flat, the way the hotbar would.
    const elements = Array.isArray(model.elements) ? model.elements : [];
    const slim = elements.length > 0 && !elements.some((el) => {
      const sizes = [0, 1, 2].map((axis) => (el.to[axis] ?? 0) - (el.from[axis] ?? 0));
      return Math.min(...sizes) >= 6;
    });
    const flat = slim && (model.textures?.particle || Object.values(model.textures || {})[0]);
    if (flat) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        img,
        flat.u * img.width, flat.v * img.height,
        flat.su * img.width, flat.sv * img.height,
        0, 0, 32, 32
      );
      iconCanvases.set(key, canvas);
      return canvas;
    }

    const top = faces.up;
    const left = faces.north || faces.up;
    const right = faces.east || faces.up;
    paintFace(ctx, img, top, [2, 9], [16, 2], [16, 16], 0);
    paintFace(ctx, img, left, [2, 9], [16, 16], [2, 23], 0.22);
    paintFace(ctx, img, right, [16, 16], [30, 9], [16, 30], 0.1);
    iconCanvases.set(key, canvas);
    return canvas;
  }

  function spriteIconCanvas(id) {
    const key = `sprite:${id}`;
    const cached = iconCanvases.get(key);
    if (cached !== undefined) return cached;
    const name = id.replace(/^minecraft:/, "");
    const tex = window.ITEM_TEXTURES && window.ITEM_TEXTURES[`minecraft:${name}`];
    if (!tex || !iconSources.items) return null;
    const img = iconSources.items;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(
      img,
      tex.u * img.width, tex.v * img.height,
      tex.su * img.width, tex.sv * img.height,
      0, 0, 32, 32
    );
    iconCanvases.set(key, canvas);
    return canvas;
  }

  /// A block id in the viewer's states is a mini block; everything else is a
  /// sprite if the jar has one.
  ///
  /// The icon bitmaps are cached, but a `<canvas>` node can only be in one grid
  /// cell at a time, so each call gets its own canvas painted from the cache.
  /// Returning the cached node directly made every stack of the same item show
  /// its icon only in the last cell.
  function slotIcon(id) {
    if (!id) return null;
    const name = id.replace(/^minecraft:/, "");
    const isBlock = !!(window.BLOCK_STATES && window.BLOCK_STATES[resolveBlockStateKey(name) || name]);
    const source = isBlock ? blockIconCanvas(id) : spriteIconCanvas(id);
    if (!source) return null;
    const canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    canvas.getContext("2d").drawImage(source, 0, 0);
    return canvas;
  }

  function renderInventory(panel, state) {
    lastInventory = { panel, state };
    panel.replaceChildren();
    const slots = Array.isArray(state.inventory) ? state.inventory : [];
    const total = state.slots?.total ?? 41;
    const used = state.slots?.used ?? slots.length;

    const head = document.createElement("div");
    head.className = "inv-head";
    const label = document.createElement("span");
    label.textContent = `${state.online ? "inventory" : "offline"} · ${used} / ${total}`;
    const refresh = actionButton("refresh", "", () => loadInventory(panel));
    refresh.style.padding = "2px 7px";
    head.append(label, refresh);
    panel.append(head);

    const grid = document.createElement("div");
    grid.className = "inv-grid";
    const bySlot = new Map(slots.map((slot) => [slot.slot, slot]));
    const selected = state.bot?.selected_hotbar;
    // Azalea's player menu keeps the 36 inventory slots at 9..44: 27 storage,
    // then the hotbar at 36..44. Looping 0..total drew the crafting and armour
    // cells and cut off the last four hotbar slots.
    for (let index = 9; index <= 44; index++) {
      const slot = bySlot.get(index);
      const cell = document.createElement("div");
      cell.className = "inv-slot";
      if (!slot) cell.classList.add("empty");
      const hot = slot && slot.hotbar !== null && slot.hotbar !== undefined;
      if (hot) {
        cell.classList.add("hotbar");
        if (slot.hotbar === selected) cell.classList.add("selected");
      }
      const icon = slot ? slotIcon(slot.item) : null;
      if (icon) {
        icon.className = "icon";
        cell.append(icon);
      }
      if (!icon) {
        const text = document.createElement("span");
        const name = slot ? shortName(slot.item) : "";
        text.textContent = name.length > 12 ? `${name.slice(0, 11)}…` : name;
        cell.append(text);
      }
      if (slot && slot.count > 1) {
        const count = document.createElement("span");
        count.className = "n";
        count.textContent = slot.count;
        cell.append(count);
      }
      if (slot) cell.title = `${slot.item} ×${slot.count} · slot ${slot.slot}`;
      grid.append(cell);
    }
    panel.append(grid);
  }

  function startDigPick() {
    if (digPicking) {
      stopDigPick();
      return;
    }
    if (inspectMode) setInspectMode(false);
    digPicking = true;
    setHint("click a block to break — Esc to cancel");
    pickHandler = cell => {
      stopDigPick();
      digAt(cell);
    };
  }

  function stopDigPick() {
    digPicking = false;
    pickHandler = null;
    setHint(null);
  }

  function setHint(text) {
    const hint = document.getElementById("job-hint");
    if (!hint) return;
    hint.hidden = !text;
    if (text) hint.textContent = text;
  }

  async function digAt(cell) {
    digTarget = cell;
    markDig(cell, 0x63e6ff);
    showDig(`dig ${cell.x} ${cell.y} ${cell.z} — sending`, "");
    try {
      const response = await fetch(`${API}/dig`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(cell),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      markDig(cell, 0xff7b7b);
      showDig(`dig did not start: ${error.message}`, "bad");
      return;
    }
    clearTimeout(digPoll);
    pollDig();
  }

  async function pollDig() {
    let task = null;
    try {
      const response = await fetch(`${API}/state`, { cache: "no-store" });
      if (response.ok) task = (await response.json()).task;
    } catch {
      // The bot may be restarting; the last line stays on screen.
      return;
    }

    if (!task) {
      showDig("no task reported — the bot is not connected", "bad");
      return;
    }
    // A stale task from an earlier dig is not this one; wait for ours.
    const target = task.target;
    const mine =
      digTarget && target &&
      target.x === digTarget.x && target.y === digTarget.y && target.z === digTarget.z;
    if (task.kind !== "dig" || !mine) return;

    const seconds = (task.elapsed_ms / 1000).toFixed(1);
    const text = `dig ${digTarget.x} ${digTarget.y} ${digTarget.z}\n${task.stage}  ${task.detail}\n${seconds}s`;
    if (task.finished) {
      showDig(text, task.ok ? "ok" : "bad");
      markDig(digTarget, task.ok ? 0x4ade80 : 0xff7b7b);
      return;
    }
    showDig(text, "");
    digPoll = setTimeout(pollDig, 350);
  }

  function showDig(text, kind) {
    const el = document.getElementById("dig-status");
    if (!el) return;
    el.hidden = false;
    el.textContent = text;
    el.className = kind;
  }

  function markDig(cell, color) {
    if (!digGroup) return;
    for (const child of [...digGroup.children]) {
      digGroup.remove(child);
      child.geometry?.dispose();
    }
    const geometry = new THREE.BoxGeometry(1.02, 1.02, 1.02);
    const fill = new THREE.Mesh(geometry, overlayMaterial(color, 0.16));
    fill.position.set(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry),
      new THREE.LineBasicMaterial({ color })
    );
    edges.position.copy(fill.position);
    digGroup.add(fill, edges);
  }

  function aimAt(target) {
    const dx = target.x - camera.position.x;
    const dy = target.y - camera.position.y;
    const dz = target.z - camera.position.z;
    yaw = Math.atan2(-dx, -dz);
    pitch = Math.atan2(dy, Math.hypot(dx, dz));
  }

  function focusBot() {
    const p = botGroup.position;
    if (firstPerson) {
      camera.position.set(p.x, p.y + 1.62, p.z);
      yaw = steveParts ? steveParts.character.rotation.y : 0;
      pitch = 0;
    } else {
      camera.position.set(p.x + 8, p.y + 5.5, p.z + 8);
      aimAt(new THREE.Vector3(p.x, p.y + 1.4, p.z));
    }
    botGroup.visible = !firstPerson;
  }

  function topView() {
    if (!botGroup.visible) return;
    const p = botGroup.position;
    camera.position.set(p.x, p.y + 90, p.z + 0.01);
    yaw = 0; pitch = -1.5;
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();