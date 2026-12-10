# Minecraft AI bot

Azalea-based Minecraft 26.3 bot that joins `stem.acore.qzz.io:25565` with an offline account, stays alive, and echoes chat.

## Behavior

- Joins with an offline account, respawns after death, reconnects after kicks.
- On spawn: sends `online. try !help`.
- `!ping` → `pong`
- `!echo <text>` → repeats `<text>`
- `!help` → lists commands
- Any other chat from other players is echoed back. The bot ignores its own messages.
- While connected, exports loaded chunks to `viewer\world_state.js` for the 3D World Viewer.

## World Viewer

The bot prints a LAN URL on startup (`viewer on http://192.168.1.100:6767 (LAN)`); open it from this machine or a phone on the same network. `viewer\index.html` still opens directly for offline viewing. It renders a 5×5 chunk area around the bot with block models and textures baked from the server's own 26.3 client jar (the renderer follows prismarine-viewer's atlas approach), plus a cyan bot model with a facing arrow and chunk boundary boxes. Drag to look, WASD to fly, Space/Shift for vertical movement, scroll for speed; cutaway, texture, and first-person toggles are in the toolbar. Press `1` (or the bottom-centre Inspect button) to click bots, players, mobs, items or blocks and see their details; dropped items show their real texture as a billboard (or as a mini block when the item is a block), and the bot's card also opens its inventory. See `viewer\README.md` for details.

## Control Deck

`ui\index.html` is the operator dashboard: header status, vitals, position, inventory, nearby players and mobs, woodcutter jobs with Start/Stop, chat/command console, teleport, and an event log. Open it directly or serve the folder (`python -m http.server 8080 --directory ui`); the page probes the control API on `:6767`/`:8788` and remembers it. It is not served on the viewer port. Panels that still say `TEMPLATE` are not backed by an API yet. See `ui\README.md`.

## Project layout

```
src/
├─ main.rs              bootstrap: config → ClientBuilder → plugins → handler
├─ config.rs            address/username from argv or environment
├─ bot/                 State component + chat command router
└─ telemetry/           chunk exporter for the World Viewer
config/                 jobs.json written by the viewer job builder (Phase 4)
docs/PLAN.md            the build agenda: phases, API notes, config contract
ui/                     live Control Deck dashboard (templates + live.js)
viewer/                 standalone 3D world viewer
```

## Roadmap

The bot is being built into a self-configuring tree farm. Phases, acceptance tests, the job
config contract and the verified azalea API inventory live in [`docs/PLAN.md`](docs/PLAN.md).

## Requirements

Everything is installed on the D: drive:

- Rustup home: `D:\Rust\rustup`
- Cargo home: `D:\Rust\cargo`
- Cargo bin: `D:\Rust\cargo\bin`
- Portable MinGW-w64 (linker/gcc): `D:\mingw\mingw64\bin`
- Toolchain: current nightly (pinned in `rust-toolchain.toml`; azalea main uses nightly-only `core::gca` and `simdnbt` features)
- Azalea from GitHub `azalea-rs/azalea` `main` — required because the crates.io release targets MC 26.1 and your server is 26.3. `packet-event` is disabled since the bot doesn't consume raw packets (it would otherwise queue thousands of unused events).

## Run

```powershell
$env:RUSTUP_HOME = 'D:\Rust\rustup'
$env:CARGO_HOME = 'D:\Rust\cargo'
$env:PATH = 'D:\Rust\cargo\bin;D:\mingw\mingw64\bin;' + $env:PATH

cargo run --release
```

Override the target or bot name:

```powershell
cargo run --release -- <server-address:port> [username]
```

Or use `MC_ADDRESS` / `MC_USERNAME`. Defaults: `stem.acore.qzz.io:25565`, username `JaxBot` (1–16 characters). The built executable is `target\release\minecraft_ai_bot.exe`.

## Notes

- The account is `Account::offline(...)`, so the server must have `online-mode=false`. For a premium/Microsoft account, replace that call in `src/main.rs` with `Account::microsoft("email").await?`.
- Azalea supports one Minecraft version at a time. `main` targets 26.3; switching servers on another version requires a matching azalea source.
- Build artifacts stay under `target\` on D:; nothing is written to C: except one-time installer downloads in `D:\Temp`.
- If the bot logs `Your Acore Hosting Server is starting` or `Server offline. Start or renew it in the panel`, the host has hibernated the server. Wake/renew it in the Acore Hosting panel, then rerun the bot; auto-reconnect will handle brief restarts.
