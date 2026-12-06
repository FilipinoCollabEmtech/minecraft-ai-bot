# World Viewer

Standalone 3D renderer for the chunks the bot has loaded. The Rust bot writes `world_state.js` in this folder every 2 game-seconds; the viewer polls it and rebuilds the scene.

## Run

1. Start the bot (from `D:\Projects\Minecraft_Ai`):

```powershell
powershell -File D:\Projects\Minecraft_Ai\run.ps1
```

2. Open `viewer\index.html` in a browser. Double-clicking the file works — no web server needed.

Three.js and the Minecraft assets are bundled locally, so the viewer works offline.

## Textures and models

The rendering approach follows [PrismarineJS/prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer): a pre-generated texture atlas plus block-state/model data, with instanced textured cubes.

- `assets\textures.png` — 1024×512 block texture atlas, loaded with `flipY = false` so UV offsets in the model data address it directly.
- `assets\blockStates.js` — per-block models/UVs wrapped as `window.BLOCK_STATES`.
- Grass, leaves, water and redstone use the same tint approach prismarine uses: grayscale atlas textures colored at render time.
- `assets\steve.png` and `assets\hud\` — the player skin and the health/food icons drawn on the nameplate above the bot.

Blocks without a model in `blockStates.js` fall back to a flat color.

## Controls

- **Left-drag** — look around
- **WASD / arrows** — fly horizontally
- **Space / E** — fly up, **Shift / Q** — fly down
- **Scroll** — adjust fly speed
- **Focus bot** — third-person camera near the bot
- **Top view** — overhead view of the bot area
- **Cutaway: on/off** — hide blocks above the bot so it stays visible underground
- **Textures: on/off** — switch between textured and flat-color blocks
- **First person / Third person** — ride the bot using its exported yaw/pitch, or return to free-fly

The Steve figure with the nametag, hearts and hunger bar is the bot; wire boxes are loaded chunk bounds.

## Data flow

`src/world_viewer.rs` is a bevy plugin added in `src/main.rs`. On azalea's `GameTick` schedule it:

- reads the local player's `Position`, `LookDirection` and `WorldName`
- takes a 5×5 chunk area around the bot and a vertical slice from `bot.y - 8` to `bot.y + 24`
- encodes each block as a two-character palette index per layer
- atomically rewrites `viewer/world_state.js` as `window.WORLD_STATE = {...};`

The viewer only reads that file; it never talks to the network or the bot process directly.

## Limits

- Renders a 5×5 chunk window around the bot, not the entire loaded world.
- Uses 1.21.4 models/textures; blocks added in later versions render as flat colors.
- Snapshot cadence is 2 seconds; camera movement is independent of the bot.
- No biome-based per-region tinting, block rotations, or animated textures yet.
