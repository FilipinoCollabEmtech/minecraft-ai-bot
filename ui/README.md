# Control Deck

Live dashboard for the Minecraft bot. The panels are still hand-editable
templates; `live.js` fills the ones marked **LIVE** from the bot's control API
and leaves the rest showing the old "not wired yet" notice.

## Open it

The bot's LAN port serves the 3D viewer only, so this page is opened directly or
from a static server — it finds the API itself:

```powershell
Start-Process 'D:\Projects\Minecraft_Ai\ui\index.html'
# or, to open it from a phone as well:
python -m http.server 8080 --directory D:\Projects\Minecraft_Ai\ui
```

- From this machine, `file://` or `http://127.0.0.1:8080` works as long as the
  bot is running: the page probes `http://127.0.0.1:6767` and remembers it.
- From a phone, open `http://192.168.1.100:8080/` and let the same probe find
  `192.168.1.100:6767`. If the network is unusual, pin the endpoints:
  `index.html?api=http://192.168.1.100:8788&viewer=http://192.168.1.100:6767`.
  (`:6767` serves both, which is why it is the default probe.)
- `?view=inventory` (or `players`, `automation`, …) opens straight to a section.

The address is cached in `localStorage` under `mcdeck-api` / `mcdeck-viewer`.
Clear those keys (or pass `?api=`) after moving the bot to another host or port.

There is no token on the LAN by preference. The control API answers `*` CORS, so
anything that can reach `:6767` or `:8788` can drive the bot. Keep it on a
network you trust.

## What is live

- **Shell** — icon sidebar grouped by Workspace / Behavior / System, an
  accent colour per page, a command palette on **Ctrl K**, and a viewer card
  that follows the host the dashboard was opened from.
- **Header / sidebar** — online, busy or disconnected, and the bot core line.
- **Overview** — the hero band (name, portrait initials, health/hunger/sense
  rings, position, quick actions, sense sparkline) plus uptime since this page
  connected, chat sent, sense rate, the connection banner, task stage, job,
  health/hunger/saturation, position/yaw/on-ground, dimension, and a
  recent-event list.
- **Chat & Commands** — `POST /chat` for plain text and `!commands`; the console
  keeps what this page sent. Received chat is not exported by the API yet.
- **Players** — every player, then the nearest 12 other entities, from the
  viewer's `world_state.js`; dropped items show their real item id; **Inspect**
  fills the detail panel, **Go to** posts `/goto`.
- **Inventory** — the real 41-slot snapshot from `/state`: 27 storage slots, the
  9 hotbar slots (selected one outlined), armour and offhand, item detail on
  hover, and **Refresh**. Item cells use the viewer's baked `items.png` atlas
  when it is reachable, falling back to the item name for blocks that have no
  item sprite.
- **Movement & Navigation** — teleport to X/Y/Z, path goal `x,y,z`, copy current
  coordinates, stop; the last goal is shown back.
- **Automation** — saved woodcutter jobs from `GET /jobs`, with Start/Stop and
  Refresh.
- **Combat & Survival** — the same health/hunger/saturation meters as Overview.
- **Events & Logs** — events raised by this page (connect/disconnect, task stage,
  health drops, chat, job and goto actions), an error console, clear and export.
- **Settings** — the discovered API base and bot username, read-only.
- **Developer** — the real endpoint list this page uses.

## What is still a template

Connection connect/disconnect/reconnect, the behaviour toggles, schedules,
triggers, the rule editor, containers and crafting, combat log and effects,
death tracking, swarm management, scripts, plugins, webhooks, the mini-map and
the settings that change how the bot launches. Those buttons still show
"… is a template — logic isn't wired yet."

## Shell and layout

The v0.3 shell is opinionated: a fixed 64 px top bar, a grouped icon sidebar,
one accent hue per view, and a bento overview with a live hero band. All of it
lives in `styles.css`; the markup stays hand-editable.

- **Ctrl K** opens the command palette (`app.js`). It lists every panel plus a
  few wired actions; arrows move, Enter opens, Esc closes.
- **Hero band** (`live.js`) mirrors `/state`: portrait initials, online state,
  health/hunger/sense rings, coordinates, uptime and a 96-sample sense
  sparkline drawn on `<canvas id="sense-spark">`.
- **Item cells** (`live.js`) inject the viewer's `assets/items.js` when a
  viewer base is known, then use `assets/items.png` as a CSS background. The
  script tag needs no CORS; the PNG is only painted, never read into a canvas.
- The viewer card in the sidebar links to `:6767` on whatever host the page was
  opened from.

## How it is wired

`index.html` loads `app.js` (navigation, theme, template toasts, placeholder
slots) and then `live.js`, which:

1. probes `?api` → the page origin → `http://<host>:6767` → `:8788` for
   `GET /state`, and keeps the first that answers;
2. polls `/state` every second, `/jobs` every seven, and injects the viewer's
   `world_state.js` (bot name, world, chunk count, named entities) every five;
3. routes clicks on the wired `data-action`s to `POST /chat`, `/goto`, `/stop`,
   `/jobs/:id/start|stop`, intercepting them before the template toast;
4. writes results into elements marked `data-live`, `data-live-log`,
   `data-live-input` or `data-meter`.

Slot indices are the raw menu indices the click protocol uses. Player inventory
is `9..35` (storage) and `36..44` (hotbar); armour is `5..8` and offhand `45`.
The old viewer inventory drew `0..40` and lost the last four hotbar slots;
`viewer.js` now draws `9..44`.

`data.js`, `ui.js` and `ui2.js` are the earlier icon/data experiments and are
not loaded.
