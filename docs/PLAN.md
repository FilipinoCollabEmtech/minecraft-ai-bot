# Minecraft AI Bot — Build Agenda

Living plan. Tick phases as they land; append to the progress log at the bottom.
Last updated: Phase 3a (hands: mine + place, aim verified), server keeper.

---

## 1. Objective

A Rust/azalea bot that survives on `stem.acore.qzz.io:25565` (Paper 26.3, offline mode) and
**runs a tree farm unattended**, configured from the 3D World Viewer.

The viewer is the configuration surface: pick zones in 3D, save a job, the bot works it.
The bot is the executor: scan → classify → harvest → replant → deposit.

Long-term (not the current target):

- Movement skills: MLG water landing, wind-charge boost.
- GOAP task planner with a recipe database.
- Survival state machine: eat, fight-or-flee, deposit when full.

## 2. Decisions locked

| Topic | Decision |
|---|---|
| Renderer | Ported fixed renderer from the Google build (`viewer/viewer.js`), `flipY = false` atlas, no HUD overlay panels. |
| Pathfinding | **Hybrid**: our move primitives + our costs + our 32-block bubble, executed by azalea's A\* and path executor. No hand-written A\*. |
| Perception | One bus at **10 Hz** (every 2 game ticks). Block data is *not* sampled by the bus. |
| Control surface | Chat commands first for dev; the viewer job builder as the product surface. |
| Farm tree | **Oak saplings only.** Classifier still handles 2×2 trunks so big oaks get cleared. |
| Growth | Natural growth only. No bone meal. |
| Planting | Explicit sapling spots and dirt blocks, chosen in the viewer per job. |
| Chests | Two roles: `necessities` (food, axes, saplings) and `dropoff` (output). |
| Skills | Deferred. `skills/` exists as the umbrella; woodcutter is its first inhabitant. |

## 3. Environment

```powershell
$env:RUSTUP_HOME = 'D:\Rust\rustup'
$env:CARGO_HOME  = 'D:\Rust\cargo'
$env:PATH        = 'D:\Rust\cargo\bin;D:\mingw\mingw64\bin;' + $env:PATH
cd D:\Projects\Minecraft_Ai
cargo build --release
```

- Nightly toolchain pinned in `rust-toolchain.toml`.
- azalea pinned to the workspace rev so `cargo update` cannot move the API:
  `d3f0ed613c07c9dcf6046271a6b721553ac39034` (`0.16.0+mc26.3`, branch `main`).
- Everything on `D:`; scratch in `D:\Temp`.
- The server hibernates with nobody online. **Two binaries:**

```powershell
.\target\release\server_joiner.exe   # JaxKeeper — keeps the host awake, ~31 MB
.\target\release\minecraft_ai_bot.exe # JaxBot — the bot under test
```

  The keeper boots the host on demand, so it is also the way to wake the server: start it and
  wait for `keeper: online`. Never run two copies of the same username; `duplicate_login` makes
  them trade the session forever.

## 4. Verified azalea API inventory

Checked against `D:\Rust\cargo\git\checkouts\azalea-55f499961895c5bc\d3f0ed6`. Do not guess
these at implementation time; re-verify if the pin changes.

**Senses**

- `Client::entity()` → `EntityRef` for `position()`, `physics()`, `health()`, `kind()`,
  `distance_to_client()`. There is no `Client::position()` in this rev.
- `Client::look_at(Vec3)` queues a rotation event; `Client::direction() -> LookDirection`
- `Client::component::<Health>()` (`azalea_entity::metadata::Health(pub f32)`)
- `Client::hunger() -> Hunger { food: u32, saturation: f32, needs_food() }`
  (`azalea_client::local_player`); the component only exists while in game, so systems
  query `Option<&Hunger>`.
- `Physics { velocity: Vec3, old_position: Vec3, bounding_box: Aabb, fall_distance: f64,
  on_ground() }` (`azalea_entity::Physics`)
- `Inventory` component: `inventory_menu: Box<Menu>`, `selected_hotbar_slot`;
  `Menu::{slots(), player_slots_range(), hotbar_slots_range()}`
- `ItemStack::{kind(), count(), is_empty()}`; `ItemStackData { kind, count, .. }`;
  `ItemKind`, `BlockKind`, `EntityKind` in `azalea_registry::builtin`; `to_str()` gives the
  namespaced id
- `EntityKindComponent(pub EntityKind)`, `LocalEntity`, `Dead` in `azalea::entity`
- Durability: `components::MaxDamage` and `components::Damage` via `get_component`

**Movement**

- `azalea::pathfinder` is added by `DefaultBotPlugins` (no feature flag)
- `PathfinderClientExt`: `goto(goal)`, `goto_with_opts(goal, opts)`, `start_goto`,
  `stop_pathfinding`, `force_stop_pathfinding`
- `PathfinderOpts::new().successors_fn(fn(&mut MovesCtx, RelBlockPos)).allow_mining(bool)`
  plus `min_timeout` / `max_timeout`; the timeout type is
  `azalea::pathfinder::astar::PathfinderTimeout`.
- `MovesCtx { edges: &mut Vec<Edge>, world: &CachedWorld, mining_cache, custom_state }`;
  `Edge { movement: {target, data}, cost }`. The edge vector is fresh per node, so a
  repricing pass sees only that node's edges.
- `MoveData { execute: fn(ExecuteCtx), is_reached: fn(IsReachedCtx) -> bool }` — **no
  discriminant**, so reprice edges by geometry + block state, never by inspecting the fn
- Reusable generators: `moves::basic::basic_move`, `moves::parkour::parkour_move`,
  `moves::uncommon::uncommon_move` (the last is descend-forward only)
- **No place-block move exists** in the generator set; `PlaceBlock` needs a custom edge
- azalea caps generated falls at 3 blocks; `FALL_N_BLOCKS_COST` only has entries up to 4
- Costs module: `pathfinder::costs` (walk 4.633, sprint 3.564, jump penalty 2.0, fall-N table,
  break penalty 2.0, heuristic 3.563/block). Our floors are applied as
  `max(azalea_cost, floor)` so scale and admissibility survive.
- `Client::{walk, sprint, set_jumping, jump, set_direction, look_at, set_crouching}`

**Hands**

- `Client::start_mining(BlockPos)` — `force: true`, bypasses reach/LOS: aim and verify first
- `Client::is_mining()`, `Client::left_click_mine(bool)`, `Client::mine(pos).await`
  (waits until mining finishes; does not aim), `Client::mine_with_auto_tool(pos).await`
- `Client::block_interact(BlockPos)` (right click block), `Client::start_use_item()`
- `Client::hit_result() -> HitResult` for aim verification
- `Client::open_container_at(pos).await -> Option<ContainerHandle>`
- `ContainerHandle::{contents(), slots(), title(), left_click, right_click, shift_click,
  click(ClickOperation), close()}`; `Drop` closes
- `ClickOperation::{Pickup, QuickMove, Swap(SwapClick), Throw, ...}`
- `Client::{set_selected_hotbar_slot, selected_hotbar_slot, get_inventory}`

**World**

- `world.read().get_block_state(pos)` → `Option<BlockState>`; `.to_trait().id()`
- `BlockStates::from(BlockKind::OakLog)` for state sets
- `world.read().find_blocks(nearest_to, &BlockStates)` — walks loaded chunks, skips irrelevant
  sections by palette
- `Client::nearest_entities*` takes the ECS lock, so it must never be called from inside a
  system; query components directly there instead
- `EntityRef::{kind(), position(), health(), distance_to_client(), attack()}`

**Scheduling**

- `GameTick` schedule + a counter resource is the existing pattern (`world_viewer.rs`);
  the sense bus and woodcutter scan both use it.
- The sense system reads `&Physics`, which `send_position`, `handle_attack_queued` and
  `update_bounding_box` mutate; without explicit `.after()` ordering Bevy warns about
  indeterminate execution order at startup. `sense/mod.rs` orders all three.

## 5. Target architecture

```
src/
├─ main.rs                 bootstrap only: config → ClientBuilder → plugins → handler
├─ config.rs               LaunchConfig { address, username } from argv/env
├─ bot/
│  ├─ mod.rs               re-exports; `handle` lives in chat.rs
│  ├─ state.rs             State component (job handle, cancel token, flags)
│  └─ chat.rs              chat command routing
├─ sense/
│  ├─ mod.rs               PerceptionPlugin at 10 Hz (GameTick + counter)
│  ├─ snapshot.rs          Perception { stats, physics, inventory, nearby, time }
│  └─ cadence.rs           per-sensor divisors
├─ legs/
│  ├─ mod.rs               walk_to / goto_chained / stop
│  ├─ bubble.rs            BUBBLE = 32, in_bubble, waypoints
│  ├─ moves.rs             primitive costs + MLG/boost gating
│  └─ unstick.rs           5 s no-progress watchdog
├─ hands/
│  ├─ blocks.rs            break_block (aim-verified), place_block
│  ├─ hotbar.rs            ensure_in_hotbar
│  ├─ chest.rs             open / read / take / deposit
│  └─ crafting.rs          (later)
├─ skills/
│  ├─ mod.rs               Skill trait + registry (stub until Phase 6)
│  ├─ woodcutter/          mod, scan, classify, harvest, replant
│  └─ movement/            (later) mlg.rs, boost.rs
├─ net/
│  ├─ mod.rs               axum server on 127.0.0.1:8788
│  └─ routes.rs            /state, /config, /jobs/{id}/start|stop
└─ telemetry/
   ├─ mod.rs
   └─ world_viewer.rs      chunk exporter (existing)
```

Root files: `config/jobs.json` (bot-owned, viewer-written via API), `viewer/`, `ui/`.

## 6. Config contract

`config/jobs.json` — validated on write and on hot reload. The bot keeps running its current
job until a new config validates, so a bad save cannot strand it mid-tree.

```json
{
  "bots": {
    "JaxBot": {
      "jobs": [{
        "id": "woodcutter-1",
        "type": "woodcutter",
        "enabled": true,
        "zones": {
          "area":    { "min": [10, 63, 10], "max": [30, 70, 30] },
          "spots":   [[12, 64, 12], [14, 64, 12]],
          "dirt":    [[12, 63, 12], [14, 63, 12]],
          "necessities": [8, 64, 8],
          "dropoff":     [8, 64, 20]
        },
        "settings": { "sapling": "oak_sapling", "deposit_at": 28, "food_below": 15 }
      }]
    }
  }
}
```

Validation rules:

- every `spots[i]` sits directly above `dirt[i]`;
- every spot is inside `area`;
- both chests are known to be chest blocks in the world when the job starts (warn, don't fail);
- `deposit_at` ≤ 33, `food_below` ≤ 20.

## 7. HTTP API

Loopback only, `127.0.0.1:8788`, CORS `*` so a `file://` viewer can call it. Local control
surface; no remote exposure.

| Method | Path | Purpose |
|---|---|---|
| GET | `/state` | live Perception (10 Hz): position, health, food, inventory, nearby, sense rate |
| POST | `/chat` | `{"text":"!stats"}` — run a command as if a player sent it |
| POST | `/goto` | `{"x":..,"y":..,"z":..}` — start a chained trip |
| POST | `/stop` | cancel movement |
| GET | `/block?x&y&z` | registry id of one block; `null` = chunk not loaded |
| GET | `/blocks?x&y&z&r=16&kind=oak_log` | every matching block in a cube, with per-kind counts |
| GET | `/config` | current jobs JSON *(Phase 4)* |
| POST | `/config` | save + validate + hot reload *(Phase 4)* |
| POST | `/jobs/{id}/start` | start a job *(Phase 4)* |
| POST | `/jobs/{id}/stop` | stop a job *(Phase 4)* |

`/state` also replaces the `world_state.js` script-tag polling for the viewer (kept as offline
fallback). `/chat` exists so development never needs a second player in the game; it and `/goto`
dispatch through the same router the chat handler uses, so there is one code path. Every reply is
mirrored to the bot's stdout as `[reply] ...`, which is what a test run reads.

Block queries live in the bot (`sense/blocks.rs`), not in the shell: `/blocks` answers with
registry ids, so nothing downstream parses the viewer's 2-char palette encoding, and the answer is
live rather than a two-second-old snapshot. `scripts/blocks.ps1` is a thin wrapper over it:

```powershell
. D:\Projects\Minecraft_Ai\scripts\blocks.ps1
Wait-BotOnline                 # blocks until the bot is in a world
Get-Block -X -51 -Y 63 -Z 37   # minecraft:oak_log
Get-Blocks -Kind oak_log -Radius 32
```

## 8. Viewer job builder

Flow, in the order the operator uses it:

1. Bot list panel from `/state`; `+` beside a bot.
2. `+ Job` → type picker (Woodcutter first).
3. Guided fields, each with a `Set` button: Sapling Area → Plant Spots → Dirt Blocks →
   Necessities Chest → Dropoff Chest. Pressing `Set` arms that field; the next 3D selection
   fills it; the field locks with a tick.
4. 3D picking: voxel DDA ray through the `WORLD_STATE` snapshot (exact block, no GPU picking),
   click to pick, click-drag for a box, Esc cancels, 64-block range.
5. Live coloured overlays in a dedicated `zonesGroup` (survives snapshot refreshes):
   area `#3ddc84` translucent box, spots `#ffd54a`, dirt `#b0713f`, necessities `#63e6ff`,
   dropoff `#ff7b7b`. Legend with per-zone counts and undo.
6. Save → `POST /config` → validation errors shown inline per field.

## 9. Phases

Status: `[ ]` todo, `[~]` in progress, `[x]` done.

- [x] **Phase 0 — Restructure, no behaviour change**
  Modules per §5, pin azalea rev, `cargo build --release` green, bot logs in, viewer renders,
  `!ping` works.
- [x] **Phase 1 — Senses (10 Hz bus)**
  `sense/*`, `!stats`, `!inv`, `!look`, `!walk`. `!debug sense` prints update rate.
  *Test:* `!stats` → `HP 20.0 · food 18/20 · x y z`; `!walk 5` drifts < 1 block.
  *Landed:* measured 10.04 Hz live, sequence advancing, hunger real.
- [x] **Phase 2 — Legs**
  `legs/*`, `!goto x y z` (bubble + waypoints), `!stop`, unstick.
  *Test:* 20-block goto within 1 block; 200-block target chains bubbles; pit triggers unstick
  once; 5-block drop refused without a bucket.
  *Landed:* code complete and green; live proof pending the server being awake.
- [~] **Phase 3 — Hands**
  `hands/*`, `!mine`, `!place`, `!chest <pos> [item] [n]`, `!drop <pos>`, durability checks.
  *Test:* mine yields drop; place lands on the aimed face; chest take/deposit exact counts;
  worn axe swapped or reported.
  *Landed:* `mine` (aim → crosshair verify → mine → block-id compare → retry) and `place`
  (face-specific: aim inside the face, verify direction, interact, compare). Chests pending.
- [~] **Phase 4 — Config + loopback API**
  `config/jobs.json` schema + validation, `net/*` (`/state`, `/config`, job start/stop),
  hot reload. Drive it with a hand-written `jobs.json`.
  *Landed early:* axum server, `/state`, `/chat`, `/goto`, `/stop`, CORS for `file://`.
  Remaining: `jobs.json` schema, validation, `/config`, `/jobs/*`.
- [ ] **Phase 5 — Viewer job builder**
  Panel, guided `Set` flow, DDA picking, coloured zones, save + inline validation.
- [ ] **Phase 6 — Woodcutter executor**
  Scan (`find_blocks` in `area`), classify (`Small` / `Large` / `Big2x2`), harvest bottom-up
  with aim verification, replant on `spots` over `dirt`, deposit at `deposit_at`, restock
  saplings/food/axe from necessities, report failures in chat.
  *Test:* chop+replant same spot; `/setblock` 2×2 → `Big2x2`; junk-filled inventory deposits at
  28; missing axe pauses with a message.
- [ ] **Phase 7 — Polish**
  Eat when food < threshold, deposit thresholds, error recovery, dashboard telemetry.
- [ ] **Later — Movement skills**
  `skills/movement/mlg.rs` (fall_distance > 3 + water bucket → place, reclaim, refund cost 4),
  `skills/movement/boost.rs` (wind charge, `ItemKind::WindCharge`, cost 6 edge).
- [ ] **Later — GOAP brain**
  `brain/{recipes,tasks,resolve}.rs`, recipe JSON embedded with `include_str!`, `VecDeque`
  task queue, supervisor at 10 Hz.
- [ ] **Later — Survival**
  Priority gate: eat (hp < 10 or food < 15) → threats within 16 blocks → deposit when 90 % full
  → resume task queue.

## 10. Hard-won constraints

- **Do not sample blocks on the 10 Hz bus.** A 32³ region is 32,768 reads; at 10 Hz that is
  327k reads/s. Blocks are queried lazily per path calc (azalea's `CachedWorld` caches them).
- **A 32×32×32 bubble cannot reach a chest 200 blocks away.** Long goals chain waypoints of
  24 blocks so consecutive A\* runs overlap.
- **Reprice path edges by geometry + block state**, not by introspecting `MoveData` (it has no
  discriminant).
- **`start_mining` uses `force: true`** and will mine through walls. Always aim, check
  `hit_result()`, then mine.
- **Container clicks need `wait_updates` between them.** A 3×3 fill in one tick desyncs Paper.
- **`file://` script onload can beat the script body.** The viewer polled with a retry before;
  the `/state` fetch path removes the problem entirely.
- **`start_mining` and `block_interact` are forced calls.** They send the packet regardless of
  the crosshair; the server still validates reach. Verify `hit_result()` first and the block id
  afterwards, or failures are silent.
- **Concurrent `cargo build` and a running bot deadlock the linker** (`Access is denied` on the
  exe). Kill `minecraft_ai_bot` before building, in its own command — killing it inside a build
  command tears down the shell before cargo starts.
- **Never run two bot processes.** The server kicks the older connection with
  `multiplayer.disconnect.duplicate_login` and the two trade the session forever. Verify with
  `@(Get-Process minecraft_ai_bot).Count` before starting another.
- **The chunk exporter must not run inside `GameTick`.** Scanning 5×5 chunks × 33 layers × 256
  blocks took long enough to put the client more than ten ticks behind every two seconds, which
  surfaced as `channel lagged` warnings and dropped connections. It now snapshots the components
  in the system and does the scan on its own thread, one export at a time, with a drop guard on
  the busy flag.
- **Block scans are bounded.** `sense::around` caps the radius at 32 (65³ ≈ 275k reads) and results
  at 4096. The woodcutter gets its own wider scan; nothing polls blocks at 10 Hz.
- **Bots and blocks both sit on `x.5`.** A ray aimed at a block centre from a bot sharing that
  axis keeps one coordinate constant and runs along the boundary plane between two columns; the
  pick raycast cannot decide which column it is in and reports nothing. Never aim at a centre.
- **`is_mining()` is not a start signal.** The `Mining` component is inserted by an event, so it
  can still read `false` on the tick right after `start_mining`. Waiting on it skipped the wait
  entirely, ran a second aim while the break was in flight, and reported `mine failed` over a
  block that broke a second later. Poll the block id — the world is the only thing that says
  the break happened — and treat "mining was seen running, then stopped, block unchanged" as the
  server refusing it.
- **Aim points must be strictly inside the block.** A point on the face plane is ambiguous, and
  a deep inset slides the entry point into the neighbouring column when the ray is shallow.
  0.02 in from the face, with both perpendicular axes offset up to 0.25, keeps the entry point
  at least 0.2 from every edge.
- **Trees wrap their own trunk.** Leaves hang down to the trunk's base on every side, and the
  bottom log sits at ground level surrounded by terrain, so no log is reachable until the leaf
  skirt is broken. The woodcutter's harvest order is: leaves around the trunk, then logs
  top-down (each one exposes the top face of the one below).
- **The keeper is what keeps the server up.** Building requires killing the bot, which used to
  let the server hibernate mid-build. `server_joiner` rejoins and the host boots on demand, so
  the build gap costs nothing. Kill it only when its own exe is being replaced.

## 11. Progress log

- **Phase 0** — restructure done: `main.rs` bootstrap only; `config.rs`, `bot/`, `sense/`,
  `legs/`, `telemetry/`; azalea pinned by rev; `.after()` ordering silences the Bevy
  `Physics` schedule warning.
- **Phase 1** — 10 Hz bus live: 10.04 Hz measured, `seq` advancing, real hunger, `!stats`,
  `!inv`, `!near`, `!debug sense`.
- **Phase 2** — hybrid legs: successors wrapper (32-block bubble, 24-block waypoint chaining,
  water-bucket gate on 3+ drops, cost floors over azalea's tick costs), stall watchdog with
  retreat, `!goto` / `!stop`.
- **Phase 4 (pulled forward)** — axum control API on `127.0.0.1:8788`: `/state`, `/chat`,
  `/goto`, `/stop`, `/block`, `/blocks`, wildcard CORS for `file://`, replies mirrored to
  stdout. Added so phases can be tested without a second player.
- **Block polling** — `sense/blocks.rs` (`id_at`, `around`, `around_bot`) behind `/block`,
  `/blocks`, `!block`, `!blocks`, plus `scripts/blocks.ps1` (`Get-Block`, `Get-Blocks`,
  `Wait-BotOnline`). Replaces decoding `world_state.js` by hand.
- **Telemetry stall fixed** — the chunk exporter moved off the `GameTick` thread and stopped
  allocating a `String` per block (`to_trait().id()` is `&'static str`).
- **Legs proven live** — 20-block trip: `arrived -51 64 44 from -36 64 61 · 1 waypoint · 7.9 s ·
  0 stalls`, pathfinder 938 ms, position within 0.6 blocks of the goal.
- **Block reads proven live** — `Get-Block -X -51 -Y 63 -Z 37` → `minecraft:oak_log`;
  `Get-Blocks -Kind oak_log -Radius 16` → the four logs of a 1×1 trunk at `-51 63..66 37`.
- **Server keeper** — `src/bin/server_joiner.rs`, `JaxKeeper`, view distance 2, pathfinder
  plugin disabled, ~31 MB RSS. Keeps the host from hibernating while the main bot is stopped
  for a build. Toggles crouch and jitters yaw once a minute so an AFK timer cannot kick it.
  Uses a different username from the main bot; same name trades the session forever.
- **Aim fix (mine)** — the bot stands on `x.5` and so does the block it mines, so a
  centre-aimed ray keeps one axis constant and runs along the boundary plane between two
  columns. The raycast cannot resolve that, so every log reported `crosshair will not settle`.
  `mine::aim_point` now nudges both axes perpendicular to the face toward the eye and never
  leaves an offset at zero, and walks the six faces nearest-first instead of aiming at the
  centre only. A trunk's lower log is also occluded from above by the log stacked on it, which
  the face walk handles. Failures now name the occluding block.
