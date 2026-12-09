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

- **Header / sidebar** — online, busy or disconnected, and the bot core line.
- **Overview** — uptime since this page connected, chat sent from this page,
  sense rate, the connection banner, task stage, job, health/hunger/saturation,
  position/yaw/on-ground, dimension, and a recent-event list.
- **Chat & Commands** — `POST /chat` for plain text and `!commands`; the console
  keeps what this page sent. Received chat is not exported by the API yet.
- **Players** — every player, then the nearest 12 other entities, from the
  viewer's `world_state.js`; **Inspect** fills the detail panel, **Go to** posts
  `/goto`.
- **Inventory** — the real 41-slot snapshot from `/state`: 27 storage slots, the
  9 hotbar slots (selected one outlined), armour and offhand, item detail on
  hover, and **Refresh**.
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
