# World Viewer

Standalone 3D renderer for the chunks the bot has loaded. The Rust bot writes `world_state.js` in this folder every 2 game-seconds; the viewer polls it and rebuilds the scene.

## Run

1. Start the bot (from `D:\Projects\Minecraft_Ai`):

```powershell
powershell -File D:\Projects\Minecraft_Ai\run.ps1
```

2. The bot prints the URL it detected:

```text
viewer on http://192.168.1.100:6767 (LAN)
```

Open that address — from this machine, or from a phone on the same network. One listener serves
the page, its scripts and the API, so the job buttons are same-origin and need no CORS.

`viewer\index.html` still opens directly (`file://`) for looking at `world_state.js` offline; in
that mode the job panel talks to `127.0.0.1:8788` and only works on this machine.

### Network settings

| Variable | Default | Meaning |
|---|---|---|
| `MC_LAN` | on | `off` / `0` / `no` / `false` disables the LAN listener; any other value is the bind address |
| `MC_VIEWER` | `viewer` | static root served on the LAN listener |
| `MC_LAN_TOKEN` | unset | shared secret; first request uses `?token=…`, which sets a week-long `mc` cookie |

With `MC_LAN_TOKEN` set, a missing or wrong token answers `401` with a hint. The page, every
script and every API call then need the cookie, so a neighbour cannot drive the bot.

Three.js and the Minecraft assets are bundled locally, so the viewer works offline.

## Textures and models

The rendering approach follows [PrismarineJS/prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer): a pre-generated texture atlas plus block-state/model data, with instanced textured cubes.

- `assets\textures.png` — 1024×512 block texture atlas, loaded with `flipY = false` so UV offsets in the model data address it directly. At startup the viewer copies each 16×16 tile into a padded canvas with a 4px edge-clamped gutter, and remaps every UV rect into that cell. The gutter keeps mipmaps from blending a transparent neighbour into a tile's edge, which would otherwise show as fringes and pinholes at distance. Opened as `file://` the canvas would be tainted, so it falls back to the raw atlas without mipmaps.
- `assets\blockStates.js` — per-block models/UVs wrapped as `window.BLOCK_STATES`.
- Grass, leaves, water and redstone use the same tint approach prismarine uses: grayscale atlas textures colored at render time.
- `assets\steve.png` and `assets\hud\` — the player skin and the health/food icons drawn on the nameplate above the bot.

Blocks without a model in `blockStates.js` fall back to a flat color.

## Faces

Only faces with air, or a non-full block, on the other side are built. A block
that fills its cell hides the matching face of its neighbour, five faces of a
slab hide the sixth, and a block fully enclosed by solid blocks emits no
geometry at all — it is dropped before an instance matrix is written. Water,
glass and ice only cull against themselves, so a wall of glass stays one pane
and the block behind it still shows through. Leaves count as see-through too:
they hide other leaf faces but not the log or ground behind them.

A block with no geometry at all — `light`, `barrier`, `structure_void` — never
culls a neighbour. Treating it as a full cube would erase the faces around it
while drawing nothing itself, which showed up as rectangular holes in floors.
The face test asks `geometryFor` before trusting a block, so an invisible block
leaves the surface behind it intact.

Each chunk is first rasterised into a dense palette-index grid so a face can
ask what sits on the other side of it. Blocks outside the grid (unloaded
chunks, the cutaway plane) read as air and keep their faces.

## Entities

Every entity within 64 blocks of the bot is exported with its kind, position
and, for players, the tab-list name. Other players render as a Steve rig with a
name tag; mobs render as a box sized to the mob and coloured per kind; dropped
items and experience orbs render small and gold.

## Jobs

The **Jobs** button opens the farm builder. It lists the jobs saved in `config\jobs.json` on the bot machine and can start or stop one.

- **+ Job** creates a woodcutter job. Each `Set` button arms the world for clicking: click a block in the 3D view to fill that field.
- Colours in the world match the panel: green box = sapling area, yellow = a sapling spot (a dirt block), cyan = the necessities chest, red = the dropoff chest.
- Spots stay armed after a click so several dirt blocks can be added in a row. Esc or **Stop picking** ends it.
- **Save** validates and writes the job through the bot's control API (`POST /config`, same origin). The API rejects a job whose spots fall outside its area, so the error appears in the panel before anything is farmed.
- A job runs with **Start** (or `!job <id>` in chat) and stops with **Stop** (or `!job stop`).

Picking needs the bot process running, because the page reads the job list and writes the job file through the API. Served from the LAN origin everything is relative; opened as `file://` the panel targets `127.0.0.1:8788`. Viewing `world_state.js` alone needs no bot.

## Inspect

The bottom-centre **⌖ Inspect** button (or the `1` key) arms a picker. Click anything in
the world — the bot, another player, a mob, a dropped item, or a block — and a small card
shows its kind, position, distance and, for living things, health. The card follows a
moving entity and a cyan box marks the selection. Blocks get a **Copy coords** button.

Selecting the bot adds an **Inventory** button that opens the bot's 36 player slots from
`GET /state` (27 storage, then the 9 hotbar slots, with the selected one outlined), plus a
refresh button. Slot numbers are the raw menu indices the click protocol uses: storage is
`9..35`, the hotbar `36..44`, armour `5..8` and offhand `45` (the last five are exported but
not drawn). Nothing polls while the inventory is closed.

Inspect mode and the job builder both own the click: arming a job **Set** button turns inspect
off, and while inspect is on a click inspects instead of filling a field. **Esc** backs out of
dig picking, then inspect mode, then closes the card. The markup and CSS live in `index.html`;
`viewer.js` only reads `inspect`, `insp-*`, `btn-inspect` and `t-*` ids, so it can be restyled.

## Controls

- **Left-drag** — look around
- **WASD / arrows** — fly horizontally
- **Space / E** — fly up, **Shift / Q** — fly down
- **Scroll** — adjust fly speed
- **1** — toggle the inspect picker (click things for an info card)
- **Esc** — cancel picking, leave inspect mode, or close the card
- **Focus bot** — third-person camera near the bot
- **Top view** — overhead view of the bot area
- **Cutaway: on/off** — hide blocks above the bot so it stays visible underground
- **Textures: on/off** — switch between textured and flat-color blocks
- **First person / Third person** — ride the bot using its exported yaw/pitch, or return to free-fly

The top-left readout shows frame rate, frame time, and how many blocks the face
culler dropped from the last snapshot.

The panel top-right is the telemetry HUD: connection state, health, food, gamemode, position,
sense rate, used inventory slots, and the current task's stage (hover for the detail). It polls
`/state` once a second and pauses while the tab is hidden. The markup and CSS are a template —
restyle or delete it freely; `viewer.js` only reads the `t-*` ids.

The Steve figure with the nametag, hearts and hunger bar is the bot; wire boxes are loaded chunk bounds.

## Data flow

`src/telemetry/world_viewer.rs` is a bevy plugin added in `src/main.rs`. On azalea's `GameTick` schedule it:

- reads the local player's `Position`, `LookDirection` and `WorldName`
- collects every other entity within 64 blocks (kind, position, name, health, yaw)
- takes a 5×5 chunk area around the bot and a vertical slice from `bot.y - 8` to `bot.y + 24`
- encodes each block as a two-character palette index per layer
- atomically rewrites `viewer/world_state.js` as `window.WORLD_STATE = {...};`

The viewer reads that file for the world. The job panel is the one exception to the read-only flow: it calls the bot's control API on the same origin (or `127.0.0.1:8788` when opened from `file://`) to list, start, stop and save jobs. The telemetry HUD reads `/state` directly, so it stays live at 1 Hz even when the world snapshot is two seconds old.

## Limits

- Renders a 5×5 chunk window around the bot, not the entire loaded world.
- Uses 1.21.4 models/textures; blocks added in later versions render as flat colors.
- Snapshot cadence is 2 seconds; camera movement is independent of the bot.
- The LAN listener is unauthenticated unless `MC_LAN_TOKEN` is set; treat it as a trusted-LAN feature.
- No biome-based per-region tinting, block rotations, or animated textures yet.
