# Control Deck UI — Glass Edition

Static dashboard shell for the Minecraft bot, supplied from the operator's Downloads folder. All panels are templates: no bot logic, HTTP calls, or WebSocket connections are wired yet. Action controls show a "not wired yet" toast.

## Open it

Double-click `index.html`, or run:

```powershell
Start-Process 'D:\Projects\Minecraft_Ai\ui\index.html'
```

For local serving later:

```powershell
python -m http.server 8080 --directory D:\Projects\Minecraft_Ai\ui
```

Google Fonts (Outfit / JetBrains Mono) load from the web when online; the UI falls back to system fonts offline.

## What works as UI-only behavior

- Sidebar navigation with a mobile toggle and scrim.
- Collapsible panels with animation.
- Theme modes: dark / light / system, plus accent swatches. Preferences persist in `localStorage` under `mcdeck-theme` and `mcdeck-accent`.
- Density switch (comfortable / compact), ripple effects, staggered panel reveals.
- Switch toggles, filter chips, tabs, search filtering for chat and players.
- Hovering an inventory slot fills the Item detail panel.
- Meters animate on view entry; clock runs continuously.

## Sections

Overview, Chat & Commands, Players, Inventory, Movement & Navigation, Automation, Combat & Survival, Events & Logs, Swarm / Multi-bot, Settings, Developer, Help & About.

## Previous shell

The earlier UI files are backed up in `D:\Temp\ui-old`.
