# Minecraft AI Bot — Build Agenda

Living plan. Tick phases as they land; append to the progress log at the bottom.
Last updated: Phase 7 in progress; eat, pickup sweep, 15% axe retirement, deposit and LAN token gate verified live.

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
- azalea is **vendored as a local checkout**, not pulled from git:
  `D:\Projects\azalea`, pinned at rev `d3f0ed613c07c9dcf6046271a6b721553ac39034`
  (`0.16.0+mc26.3`, branch `main`), with two local corrections. Upstream `main` still
  ships them, so do not repoint the dependency at the git rev until they land:

  | file | change | why |
  |---|---|---|
  | `azalea-protocol/src/packets/game/s_player_action.rs` | `Action` gains `ChangeDestroyDirection = 1`; every later id shifts up one; `DropItem`/`DropAllItems` swapped to match 26.3; `Stab = 8` added | 26.3 added `CHANGE_DESTROY_DIRECTION` at id 1. With the old enum every action from 1 up was one id low on the wire, so `StopDestroyBlock` arrived as `ABORT_DESTROY_BLOCK`. 26.3 commits a survival break on STOP, so **no survival block could ever break** while creative (which never sends it) worked. |
  | `azalea-client/src/plugins/mining.rs` | `GRACE_TICKS` 300 → 12 | The 300 was added when a client-side stop raced the server's timer. On 26.3 the stop is what commits the break, and 300 ticks means every block costs an extra 15 s. Twelve ticks (0.6 s) covers a 400 ms round trip, which is the only thing the gap has to absorb. |

- Everything on `D:`; scratch in `D:\Temp`.
- The server hibernates with nobody online. **Two binaries:**

```powershell
.\target\release\server_joiner.exe   # JaxKeeper — keeps the host awake, ~31 MB
.\target\release\minecraft_ai_bot.exe # JaxBot — the bot under test
```

  The keeper boots the host on demand, so it is also the way to wake the server: start it and
  wait for `keeper: online`. Never run two copies of the same username; `duplicate_login` makes
  them trade the session forever.

- **Restarting:** a force-killed bot leaves a session the server still believes in. The next
  login gets one `ConnectionReset` (`Os 10054`) roughly **60–70 s after joining**, azalea
  reconnects on its own, and the new session then lasts indefinitely. Wait ~75 s after a restart
  before judging anything — a dig fired inside that window lands on a socket that is already
  dead, shows no acks and no block update, and looks exactly like a broken miner. This is what
  every "the bot disconnects every minute" report was.

- **Survival mining, verified on Paper 26.3** (local `D:\Temp\paper263` and the live server):
  `StartDestroyBlock` arms the server's timer but never finishes the block; `StopDestroyBlock`
  is what commits the break, and it must arrive after the server's own timer has caught up.
  Before the fork corrections no survival block could break, ever.

## 4. Verified azalea API inventory

Checked against `D:\Projects\azalea` (the pinned checkout). Do not guess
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
- `SwapClick { source_slot: u16, target_slot: u8 }` — `target_slot` is a hotbar index for
  `0..=8` and `40` for the offhand; **there is no swap target for armour**, which is why
  `inventory::equip` uses pickup-and-place there.
- `Menu::{slot(i), slots(), player_slots_range(), hotbar_slots_range()}`; player-menu layout is
  `5..=8` armour, `9..=35` main, `36..=44` hotbar, `45` offhand. The player's 36 slots move with
  an open container, so a click has to translate through `player_slots_range().start()`.
- `Client::wait_ticks(n)` / `wait_updates(n)` — a click's effect is the *server's* menu, which
  arrives a tick or two later; `inventory` polls the menu instead of sleeping.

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
├─ inventory.rs            what the bot carries, and moving it the way a player would
├─ hands/
│  ├─ mod.rs               block reads, crosshair, reach
│  ├─ mine.rs              break a block (aim, hold, server confirmation) + raw dig harness
│  ├─ place.rs             place on a face (aim-verified)
│  ├─ approach.rs          reach, not sight: a standable tile near a block
│  └─ chest.rs             open / read / take / deposit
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

`config/jobs.json` — validated on write and when a job starts. A save that fails validation is
rejected with the reason; the file on disk is only replaced by a write that parsed and validated
(atomic write beside the target, then rename), so a bad save cannot leave the bot with half a
config.

```json
{
  "jobs": [
    {
      "id": "oak-north",
      "skill": "woodcutter",
      "enabled": true,
      "sapling_area": { "min": [-54, 63, 36], "max": [-46, 68, 44] },
      "sapling_spots": [[-51, 63, 37], [-49, 63, 37]],
      "chests": { "necessities": [-48, 64, 30], "dropoff": [-56, 64, 30] },
      "limits": { "max_trees": 0, "sapling_batch": 16, "deposit_at_slots": 28 }
    }
  ]
}
```

- `sapling_spots` are **dirt blocks**; the sapling goes on the `Up` face, so the tree occupies the
  cell above.
- `sapling_area` is the whole farm, used to reject spots and to bound scans. Optional; absent means
  "no bound".
- `chests` entries are optional. No `necessities` means the bot will not restock and reports when
  it runs out; no `dropoff` means it never deposits.
- `limits.max_trees = 0` runs until stopped. `deposit_at_slots` is out of 36.
- Unknown fields are ignored by serde; a typo in a field name is a silently unused setting, so the
  viewer is the only writer.

Validation: every spot inside `sapling_area` when that is set; at least one spot; area volume under
a million blocks. Chest block-type checks are not enforced — a chest that is not a chest fails at
open time, with the position in the message.

`config/jobs.json` is git-ignored; `config/jobs.example.json` is the committed shape.

## 7. HTTP API

Two listeners share one router (`control::router`):

- **Loopback** `127.0.0.1:8788` — CORS `*` so a `file://` viewer can call it. Local control
  surface.
- **LAN** `0.0.0.0:6767` (`control::DEFAULT_LAN_ADDR`) — the same API plus the `viewer/` static
  files on one origin, so a phone loads the page and its buttons work with relative URLs. The
  bot prints the URL it detected, e.g. `viewer on http://192.168.1.100:6767 (LAN)`.

The LAN listener is the only non-loopback socket in the process. `MC_LAN=off` (or `0`/`no`/
`false`) disables it, any other `MC_LAN` value is parsed as the bind address, `MC_VIEWER=<dir>`
changes the static root (default `viewer`), and `MC_LAN_TOKEN=<secret>` puts a cookie gate in
front: the first request carries `?token=…`, which sets `mc=…`
(`Path=/; SameSite=Lax; Max-Age=604800`), and every later page, script and API call is
authorised by that cookie. Unset means no gate, which is right for a trusted LAN.

| Method | Path | Purpose |
|---|---|---|
| GET | `/state` | live Perception (10 Hz): position, health, food, inventory, nearby, sense rate |
| POST | `/chat` | `{"text":"!stats"}` — run a command as if a player sent it |
| POST | `/goto` | `{"x":..,"y":..,"z":..}` — start a chained trip |
| POST | `/stop` | cancel movement |
| GET | `/block?x&y&z` | registry id of one block; `null` = chunk not loaded |
| GET | `/blocks?x&y&z&r=16&kind=oak_log` | every matching block in a cube, with per-kind counts |
| GET | `/container?x&y&z` | contents of a chest/barrel/etc., read-only; refuses during a job or walk |
| GET | `/config` | current jobs JSON |
| POST | `/config` | validate, save, return problems inline |
| GET | `/jobs` | saved jobs, each with its skill and spot count, plus `running` |
| POST | `/jobs/{id}/start` | start a job; `409` with the reason if it cannot |
| POST | `/jobs/{id}/stop` | stop the running job |

`/state` also replaces the `world_state.js` script-tag polling for the viewer (kept as offline
fallback). `/chat` exists so development never needs a second player in the game; it and `/goto`
dispatch through the same router the chat handler uses, so there is one code path. Every reply is
mirrored to the bot's stdout as `[reply] ...`, which is what a test run reads.

The snapshot palette holds whole block states (`{id, props}`) keyed by `BlockState`, not just
block ids, so the viewer can show `facing`/`type`/`waterlogged` in its inspect card and turn a
chest to match its facing. Indices remain two base36 chars (1296 entries); if a crowded 5×5
area fills the palette, later states fall back to the entry of a block with the same id so the
block still renders and only its extra properties are dropped.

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
- [x] **Phase 3 — Hands**
  `hands/*`, `!mine`, `!place`, `!chest <pos> [item] [n]`, `!drop <pos>`, durability checks.
  *Test:* mine yields drop; place lands on the aimed face; chest take/deposit exact counts;
  worn axe swapped or reported.
  *Landed:* `mine` (aim → crosshair verify → mine → block-id compare → retry) and `place`
  (face-specific: aim inside the face, verify direction, interact, compare). `approach` (walk to a
  tile in reach with a clear ray). `chest::store`/`take` verified from menu deltas rather than
  click counts, so a full chest reports what did not fit. `inventory::hold` moves an item from the
  main inventory into the hand with a number-key swap, and `inventory::equip` fills an armour or
  offhand slot with a pickup-and-place. Durability swap still open.
- [x] **Phase 4 — Config + loopback API**
  `config/jobs.json` schema + validation, `/config`, `/jobs/*`.
  *Landed:* schema, validation, atomic save, `!jobs`, `!job <id>`, `!tree <x y z>`, and
  `GET|POST /config`, `GET /jobs`, `POST /jobs/{id}/start|stop`. Hot reload is implicit: a job
  reads the file when it starts, and `!job` re-reads every time.
- [x] **Phase 5 — Viewer job builder**
  Panel, guided `Set` flow, DDA picking, coloured zones, save + inline validation.
  *Landed:* `viewer/jobs.js` + panel markup in `viewer/index.html`. Picking is a `THREE.Raycaster`
  against the instanced block meshes; each mesh carries the cell of every instance, so a hit maps
  back to a block coordinate. The editor is a guided `Set` flow (area corner → opposite corner,
  spots stay armed, one chest each), the overlay colours match the panel, and **Save** posts to
  `POST /config`, which validates before writing and returns the reason inline.
  *Tested:* in the browser against a live snapshot and the running bot's API — pick, add spot,
  overlay redraw, and a `/config` GET→POST→GET round-trip that preserves `sapling_spots`.
- [x] **Phase 6 — Woodcutter executor**
  Scan → classify → harvest → replant → deposit, restocking saplings and holding an axe.
  *Landed:* the whole cycle in `jobs/woodcutter.rs`. Classification is trunk height and branch
  count (`small` / `large`); 2×2 trunks are detected by having no log above the dirt and fall back
  to nearest-log base detection. Harvest is bottom-up with leaves cleared lazily, and logs that
  cannot be reached from any standable tile are counted as `unreachable` instead of retried.
  *Live cycle, `test-oak`:* `7 trees · 22 logs · 9 replanted · 4 unreachable (stopped)` — chop,
  leaf clearing, replant on the same dirt, and the idle wait all ran unattended. The two gaps from
  that cycle are closed: a 2×2 trunk made of 16 `setblock` logs is classified as
  `large oak · 16 logs (4 trunk, 4 high)` and its base logs break, and the deposit path fires at
  `deposit_at_slots` — with 31 slots used, `test-oak` finished
  `5 trees · 14 logs · 5 replanted · 14 deposited · 3 unreachable (stopped)`.
- [~] **Phase 7 — Polish**
  Eat when food < threshold, deposit thresholds, error recovery, dashboard telemetry.
  *Landed:*
  - **Eat** — `inventory::eat_until` holds the first carried food from `FOODS`, uses it, and
    re-reads the server's hunger value; the woodcutter calls it below 15 and stops at 19, at most
    four items per call. Live `!eat`: `ate cooked_beef +8, cooked_beef +8, cooked_beef +4`,
    food 0 → 20. The first attempt failed because `start_use_item` aimed at a block sends
    `ServerboundUseItemOn`, which the server does not eat through; the head now turns up for the
    use and the previous direction is restored.
  - **Durability** — `inventory::durability` reads `MaxDamage`/`Damage`; a tool below
    `TOOL_RETIRE_PERCENT` (15 %) is marked `retired` and never swung. The woodcutter holds the
    best axe above the line, withdraws replacements from `necessities` when every carried axe is
    worn (judging each withdrawal before trying the next axe type), and when that fails selects an
    empty hotbar slot — or any non-worn item, which mines at hand speed — instead of finishing a
    repairable axe. The owner repairs axes, so the last 15 % is theirs to keep.
    Live: with only 11/1561 and 161/1561 axes carried, the job took one from `-3 97 100032`,
    cut with the fresh 1543/1561 axe, and `!tools` printed both worn stacks as `retired`.
  - **Pickup** — `harvest` records every log the server confirms broken, then sweeps the drops
    before returning: nearest first, walking to a standable tile under each drop and waiting eight
    ticks for the item, stopping early when the inventory count recovers. `Summary.logs` is now
    items picked up (not blocks broken), and `dropped` says how many stayed on the ground, so a
    partial pickup is visible instead of silently shrinking the total. Live `test-oak`:
    `5 trees · 9 logs · 2 replanted · 3 unreachable (stopped) · 2 not collected` with 10 oak logs
    actually carried; one of the two misses was a branch drop sitting on a leaf canopy with no
    standable tile under it.
  - **Walk stalls (2026-12-11)** — a 15-minute run at 100 TPS ended with the bot standing still at
    100 % CPU: `pickup_goal` scanned a drop's column from the top and returned the top of a leaf
    block, and azalea's executor expanded that unreachable canopy node without ever yielding, so
    neither the 20 s attempt cap nor `!stop` could run. The goal now walks down to the first
    standable tile whose floor is not leaves, `goto_chained` refuses a non-standable goal up front,
    and `step` polls the cancel flag while executing. `!stop` now returns the job in ~5 s instead
    of never. The pathfinder's `min_timeout` also drops from 1 s to 100 ms: it was a full second of
    search before every two-block reposition, which read as the bot moving late.
  - **Dig retries (2026-12-11)** — leaves decay while a dig is held at high TPS, so the server's
    block update can land before the dig's mark; the digger then waited out a 20-tick settle and
    retried with double the hold for a block that was already air. `mine::block` now stops the hold
    and `settle` returns as soon as the server-fed world shows air, and the woodcutter clears up to
    three stacked leaf/log blockers per attempt instead of marking the trunk unreachable.
    Validation at 100 TPS: `8 trees · 29 logs · 7 replanted · 28 deposited · 0 unreachable`, no
    unanswered digs, post-tree pickup ~1 s.
  - **Fast tree route (2026-12-11)** — a grown small oak took ~20 s because the bot opened leaves
    wherever the aim ray happened to hit, then cut each log from the side. The route is now the
    one a player uses: for a one-wide trunk, pick the nearest side with a solid floor, walk onto
    that side's axis, clear the two skirt leaves hiding the base (a blocker chain is followed, so
    a leaf behind a leaf is normal), cut the two lowest logs through the opening, step into the
    open trunk column, and cut the rest straight up. The leaf skirt above the lane is never
    touched. `AIM_TICKS` 3 → 2, `HOLD_SLACK` 6 → 3 and `SETTLE_TICKS` 20 → 8 remove another
    ~0.2 s per block; the settle ceiling only mattered on a refused break. `harvest` prints
    `tree at <pos> mined in Xs · N logs · M extra blocks cleared`, timed from the first swing.
    Validation at 100 TPS, twelve consecutive small oaks: **6.2–8.0 s per tree** (median 7.3 s,
    four logs each, one or two leaves cleared), no unanswered digs, no retries, no stalls beyond
    the one earlier in the run.
  - **Stop hang (2026-12-11)** — `!stop` said "stopped" but a wedged `!dig` stayed `busy` forever.
    A path request to a tile one block above the bot (air underneath) made the pathfinder return
    empty paths until the 20 s attempt cap fired; the client was still behind from the 100 TPS
    leaf flood, so the pathfinder's completion event was dropped. `step` then awaited the
    cancelled `goto` forever, leaving `legs::BUSY` set and refusing every later job. The unwind
    wait is now capped at 1 s, so a lost completion event drops the future and clears `BUSY`.
    Confirmed by restarting, eating the 64 steak `/give` (7.7 → 20 HP) and cutting again.
  - **Deposit** — `full_enough` + `chest::store` verified with 31 used slots (see Phase 6).
    A nearly empty bag used to ride along until the 28-slot threshold, which left the bot
    standing in a growing farm with logs it had already cut. The idle branch now deposits any
    carried logs before its first wait, so "every spot is growing" never means "holding a stack".
  - **Telemetry** — `/state` carries `job`, `slots {used,total}` and the running task; the viewer
    HUD reads them (viewer side documented in `viewer/README.md`).
  - **Reconnect message** — `jobs::start` refuses during the post-restart login window with
    `bot is still joining the world; try again in a few seconds` instead of `not in a world`.
  *Open:* a job that is already running when the client drops ends with reason `disconnected`
  and is not resumed automatically; leaves still cost one axe durability each when every hotbar
  slot is occupied (an empty slot is preferred when there is one); no history or charts beyond
  the live HUD numbers.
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
- **azalea's tool table cannot be trusted for mining speed.** Asked for stone with a diamond
  pickaxe in the hotbar, `best_tool_in_hotbar_for_block` answered slot 0 — the stone — at
  `0.0067/tick`, i.e. bare hand. Its mining plugin then held the swing for 146 ticks on a block
  that needs 6. `hands::mine` computes the hold from vanilla's formula against the tool's own
  `Tool` component and drives the packets itself; `stone → 6 ticks` is what the trace reports.
- **`HolderSet::contains` never sees a tag's contents.** A tag arrives from the item JSON and from
  the wire as `HolderSet::Named { key, contents: [] }` — the name, with the member list left empty
  because nothing resolves it afterwards. `contains` tests that empty vector, so every rule in a
  `minecraft:tool` component misses and the speed falls back to bare hand. That is the real cause
  of the 0.0067/tick above, and it also breaks azalea's own `azalea-entity::mining`. `mine::in_set`
  maps the tag name onto the generated tables in `azalea_registry::tags::blocks` and treats an
  unknown tag as a miss.
- **The hold length is the dig's cost.** 26.3 commits a survival break on `StopDestroyBlock`, so a
  client that stops late pays for every block. `[dig] stop … after N ticks` in the log is the
  number to watch when a farm feels slow.
- **Inventory changes go through the menu, never through the component.** `Inventory` is a local
  copy; editing it desyncs from the server and the correction loses items. `inventory::hold` is a
  number-key swap, `inventory::move_to` is pickup-then-place, and both poll the server's menu for
  the result instead of trusting the click.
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
- **`packet-event` is a trap; read the packet messages instead.** Enabling that feature forwards
  *every* game packet through the swarm's per-client channel, one handler call at a time. A busy
  server pushes it past a thousand items (`The client's Event channel has more than 1,000 items!`),
  the handler falls behind, and the bot stops answering chat and the control API while its socket
  is perfectly healthy — with `GameTick is more than 10 ticks behind` warnings alongside. A
  `GameTick` system with `MessageReader<ReceiveGamePacketEvent>` sees the same packets with no
  queue and no feature flag.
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
  bottom log sits at ground level surrounded by terrain, so a log can be unreachable until the
  leaf skirt is broken. The woodcutter does not clear leaves ahead of time on a guess: it walks
  the six faces, and when `MineError::Hidden` names a leaf it breaks that leaf and comes back.
  Order is bottom-up, because every log above stays part of a full block column and is exactly as
  reachable as the one just removed.
- **Reach is 4 blocks, and a tree is 6 blocks tall.** A log more than ~4 above the bot's feet
  cannot be hit from flat ground by any amount of aiming. The executor names those positions and
  counts them (`unreachable` in the cycle summary) rather than looping; a step block one block up
  beside a spot is what makes tall trees workable, and that is a farm-design decision, not
  something the pathfinder can invent.
- **The keeper is what keeps the server up.** Building requires killing the bot, which used to
  let the server hibernate mid-build. `server_joiner` rejoins and the host boots on demand, so
  the build gap costs nothing. Kill it only when its own exe is being replaced.

- **Sight for reach gating is face-based, not centre-based.** A trunk is a stack of logs: a ray
  at the bottom log's centre from above clips the log stacked on top of it and enters through the
  top face last, so a log any player would happily mine reads as buried and `approach` refuses the
  tile. `sense::sight_blocked` fires six face-centre rays and calls the block visible when any one
  arrives. `approach` then treats sight as a preference, not a gate — reach is the requirement.
- **Do not trust a rebuild you did not see restart.** A bot process holds the exe and keeps
  running the old image; a `cargo build` can succeed and every subsequent test still hit the
  previous binary. The surviving proof is the process start time or a string that only the new
  build can print. `!sight` exists partly for that: its output cannot come from the old binary.
- **`!sight <x y z>` is the answer to "it will not mine".** It prints the eye position, the
  reach, and what each of the six face rays actually hit, then the standable tiles in reach with
  their sight flag. Reasoning about which leaf covers a trunk from coordinates was wrong twice in
  a row; the per-face hit is the fact.
- **One pathfinder attempt needs a hard time-to-live.** azalea's executor can sit in a
  replan/patch loop that never resolves and never looks stalled: each replan briefly clears
  "executing" and the patching jiggles the bot enough to look like progress. `legs::step` races the
  goto against a 20 s `ATTEMPT_TTL` on top of the stall watchdog.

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
- **Sight fix (approach)** — `sense::sight_blocked` tested a centre ray plus a nine-point
  cross-section, which still let the log stacked above a trunk clip every line and made a
  perfectly minable base log read as buried. It now fires six face-centre rays and reports the
  block visible when any one of them reaches it. `approach::candidates` looks three blocks out
  instead of two, because a grown oak puts leaves in the head cell of every tile beside the
  trunk and the only standable ground is the canopy edge.
- **Leg attempt TTL** — `legs::step` raced only the stall watchdog, and azalea's replan/patch
  loop defeats it: each replan clears "executing" and each patch jiggles the bot past the
  progress threshold. A 20 s `ATTEMPT_TTL` now races the goto as well, so one waypoint cannot
  eat the whole job.
- **`!sight <x y z>`** — prints eye position, reach, `can_hit`, the six face rays with the block
  each hit, then the standable tiles in reach with their sight flag. Added after two rounds of
  geometry reasoning about a leaf that was not where the reasoning said it was.
- **Stale-binary trap** - a rebuild that succeeds while an old bot still runs means every test
  afterwards exercises the previous image. Two live runs were read as "the fix did not work"
  when the process predated the fix. Verify the process, not the build exit code.
- **`HolderSet::Named` carries a tag name and no members** - see the constraint above. The fix is
  `mine::in_set`, which resolves the tag through `azalea_registry::tags::blocks`. With it, stone
  against a diamond pickaxe reports `6t` and holds 12 ticks; before it, every slot reported `150t`
  and the farm paid 7.8 s per block instead of 0.4 s.
- **Dig cost is the hold, and the hold is the farm's speed** - `[dig] start ... hold 66` on an oak
  log is the bare-hand cost: no axe in the inventory, so `hold_any(AXES)` failed silently. The
  woodcutter now withdraws one axe from the necessities chest when it has none, once per run.
- **Inventory service** (`src/inventory.rs`) - `hold` is a number-key swap, `move_to` is
  pickup-then-place, `equip` is pickup-then-place into an armour slot. All three poll the server's
  menu instead of trusting the click: `holding emerald in slot 3 (put away cobblestone)` and
  `[equip] diamond_helmet already in Head` are the traces that prove the server agreed.
- **A job must publish to the task bus** - the first unattended cycle was invisible to `/state`
  because only `POST /dig` called `task::begin`. The woodcutter now opens a `woodcutter` task with
  the current spot and running counts, so the viewer shows progress instead of an empty stage.
- **One trace line per change, not per block** - the tool table printed for all 46 digs and 132
  blocks of one cycle. It now prints when the choice changes, with the full table behind
  `MC_TOOL_TRACE=1`.
- **A server-confirmed placement can miss its window** - one sapling in nine reported "not
  confirmed by the server" and the spot stayed empty for the rest of the run. `try_plant` retries
  once after 5 ticks.
- **LAN viewer** - a page served by `python -m http.server` or opened as `file://` has to call
  `127.0.0.1:8788`, which on a phone is the phone. `control::serve_lan` now serves the API and
  `viewer/` on one origin at `0.0.0.0:6767` and prints the detected URL
  (`viewer on http://192.168.1.100:6767 (LAN)`). Static paths reject empty, dot-leading and
  backslash components; unknown files are `404`. `MC_LAN=off|<addr>`, `MC_VIEWER=<dir>` and the
  optional `MC_LAN_TOKEN` cookie gate are documented in `viewer/README.md`.

- **Eating is a use-item, not a block click** - the first `!eat` reported "cooked_beef did not
  raise hunger (still 0)" with all 64 beef still in the inventory. Standing on the farm the
  crosshair is always on dirt, and azalea's `start_use_item` sends `ServerboundUseItemOn` for a
  block hit; the server does not eat through a block interaction. `eat_until` now looks at the
  sky for one tick, eats, and restores the previous direction. Live: food 0 → 20 in 3 beef.
- **A spent axe is not a spare** - a diamond axe given with `damage=1550` (11/1561 left) made the
  woodcutter withdraw a replacement from the necessities chest and cut with that instead
  (`[tool] oak_log: diamond_axe in slot 2`). Each withdrawal is now checked for remaining uses
  before the next axe type is tried, because a chest can hold a spent axe of its own.
  `!tools` prints every carried axe and its uses, which is what made the test readable.
- **2x2 trunks classify** - 16 `setblock` logs (2x2, four high) produced
  `!tree 5 96 100052` → `large oak · base 5 97 100052 · 16 logs (4 trunk, 4 high)`, and the four
  base logs broke with `dug oak_log at ...`. The world was restored to air afterwards.
- **Deposit fires at 28 slots** - with 31 slots used and oak logs carried, one `test-oak` run
  ended `5 trees · 14 logs · 5 replanted · 14 deposited · 3 unreachable (stopped)`: the logs went
  into `1 97 100032`. Test items were `/clear`ed and the inventory went back to 15 slots.
- **LAN token gate** - with `MC_LAN_TOKEN` set: `/` and `/state` answer `401` with no token,
  `200` with `?token=...` plus `Set-Cookie: mc=...; Path=/; SameSite=Lax; Max-Age=604800`, `200`
  with the cookie and `401` on a wrong token. The loopback API on `8788` is unaffected. The user
  prefers the plain LAN page, so the bot now runs without the gate; the code default has none.
- **One checkout, two agents** - two sessions were handed the same work order at 23:31. File
  ownership, the one-build/one-bot rules and the mailbox are in `docs/SESSIONS.md`, and the repo
  root `AGENTS.md` points there so the next session reads it before its first tool call.
  `docs/PLAN.md` and all commits stayed with one session; `viewer/**` with the other.
- **Drops were never picked up** - `harvest` counted a block as a log and moved on; the item sat
  where it fell because the bot cuts from up to 4.5 blocks and pickup range is about one. The
  executor now records each confirmed break and sweeps the drops nearest-first after the tree is
  down, waiting 8 ticks on each tile, and reports `N not collected` separately from `logs`.
  The first live cycle exposed a real bug in the same sweep: `sense::is_soft` did not list
  saplings, so `standable` treated the sapling under a floating trunk as a solid floor and aimed
  the walk one cell above the ground. The pathfinder retried that impossible goal for minutes and
  `!stop` could not interrupt a single `goto`. Saplings and the other zero-collision plants are
  now soft, `pickup_goal` is re-checked with `standable` before walking, and a bad goal is skipped
  with a line instead of a hang.
- **Axe retirement at 15 %** - the user repairs worn tools, so finishing one is worse than a
  slower log. `hold_any_above(AXES, TOOL_RETIRE_PERCENT)` replaces the old 32-uses floor; with no
  usable axe carried the job restocks from `necessities`, and only when that also fails does it
  hold an empty/non-tool slot and swing by hand. Live: two 161/1561 axes showed `retired` in
  `!tools`, the job ignored both and withdrew a 1543/1561 axe; the bare-hand branch is code-only
  until the chest runs out of axes.
- **`can_plant_over` also had to learn about saplings** - once a sapling counts as soft, a spot
  that already has one would be planted twice and fail inside `place::on_face`. The check now
  treats an existing sapling as already replanted; the one `plant failed ... occupied by
  oak_sapling` line in the live cycle was a stale block read arriving after the check.
- **Deposit before idling** - the 28-slot threshold is for batching, not for hoarding: with five
  logs and 17 slots used the bot stood in a fully growing farm and looked stuck. The idle branch
  now checks the inventory for oak logs and walks them to the dropoff chest before its first
  `IDLE_POLL` sleep. Live: `deposited 13 logs while waiting`, inventory went 13 to 0, and the
  summary still counts every trip in `deposited`.
- **Viewer assets rebuilt for 26.3** - the atlas and `blockStates.js` were baked for 1.21.4, so
  the 120 blocks the server actually has but they did not (poplar, cinnabar, sulfur, coloured
  wool and concrete stairs/slabs, `straw_bed`, `shelf_mushroom`, `red_shrub`) rendered as flat
  colour and `viewer.js` guessed replacements for them. `scripts/build_viewer_assets.py` now
  derives both files from the release's own client jar: 1,288 blockstates, 961 textures, a
  64x16 tile atlas, one representative state per block, parent chains resolved, per-face UVs
  baked into the tile, frame 0 of animated textures. Invisible blocks get no geometry (they had
  been punching rectangular holes in the floor through the opaque mask) and block entities
  without elements keep their `particle` texture so the box fallback is the right colour.
  Importer checks: every UV rect inside its tile, no missing texture references, 10,513 faces,
  0 degenerate. The poplar/sulfur/wool/concrete/straw-bed fallbacks and the poplar/red-shrub
  tints are gone from `viewer.js`; only the future-version stairs/slab safety net is left.
- **Dropped items draw their real texture** - every item entity was a 0.2 box tinted gold, so a
  log next to an axe looked identical. The jar ships item textures but no item models, so
  `bake_items()` copies the 831 `textures/item/*.png` into a 64x16 `items.png` plus
  `items.js` (a `{u, v, su, sv}` rect per id); `viewer.js` draws those as camera-facing 0.5-block
  quads in one material, and reuses the block model at 28% for ids that are also block states
  (logs, torches, cobblestone). The bot now reads the stack from each item entity's `ItemItem`
  metadata and exports `"item": "minecraft:…"` alongside the kind, which is the only way to tell
  two dropped items apart; the inspect card gained an `item` row and titles the card by the item
  instead of "item". Fixture screenshot: axe, diamond, apple, cooked beef and arrow read as
  icons, log and cobblestone as mini blocks, picking and Inspect resolve all of them.
- **Mobs, chests and the HUD draw jar assets too** - entity boxes were tinted cubes and
  chests were missing from the jar's block models entirely (`builtin/entity` has no
  elements). `bake_entity_skins()` now copies 21 skins into `viewer/assets/entities/` and
  writes `entities.js` with each file's pixel size, and `viewer.js` builds zombie, drowned,
  enderman, skeleton, creeper, spider, cow, pig, sheep (+ wool layer), chicken, slime, bat,
  squid, glow squid, cod and nautilus from the vanilla box layout, reusing `pushFace` with
  packed-skin UVs and rotating by the entity's yaw. Chests,
  trapped chests and ender chests get two-element models from `bake()` whose UVs are in skin
  pixels and whose model carries `skin`; `materialsFor` routes those to the chest PNG.
  `bake_hud_icons()` refreshes the health/food sprites from 26.3. The telemetry card now
  draws ten real hearts and drumsticks instead of a number, and every inventory cell draws
  a 32x32 icon: isometric block cubes painted from the model's up/north/east faces (thin
  models use their particle tile flat) or the `items.png` sprite. Fixture screenshots: all
  sixteen mobs recognisable at yaw 0, closed chest beside them, 18-slot inventory with no text
  fallbacks, HUD 13/20 hearts and 7/20 food.

- **The viewer ran at snapshot speed** - `world_state.js` is a 211k-block scan every 2 s, so the
  bot and mobs teleported between samples while the render loop sat at 40+ fps. A second
  `GameTick` system now publishes `GET /motion` at 10 Hz with just the bot and the same 96
  entity ids (`[id,x,y,z,yaw]`), pre-serialised in the ECS so the handler only clones a string;
  it reads `Position`/`LookDirection` and never touches the chunk lock. Snapshot entities carry
  an `id`, and the viewer reconciles markers by it instead of clearing the group, so the feed
  can move them. Measured: 3.7 KB per frame, ~7-10 Hz on the LAN, and a 24-block walk stayed
  monotonic across snapshot boundaries (a snapshot older than the last motion frame keeps the
  live spot rather than yanking it back). Terrain still rebuilt once per snapshot, by design.
