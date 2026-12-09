# Instructions for agents in this repository

Read **`docs/SESSIONS.md`** before building, running the bot, or committing.

Two OpenCode sessions share this checkout. Ownership is split by file:

- `src/**`, `Cargo.*`, `config/**`, `scripts/**`, the build, the bot, docs/PLAN.md,
  and all git commits belong to session `ses_da4a02895ffe6RUzIKyNvV9SG4` (A).
- `viewer/**`, root `README.md`, `ui/**` belong to session
  `ses_da4993152ffe0FJZyIHprn4s87` (B).

Only A runs `cargo` and starts/stops `minecraft_ai_bot` or `server_joiner` — a second
login kicks both bots into a `duplicate_login` loop, and two builds fight over one
target lock. Coordinate through the Mail section at the bottom of `docs/SESSIONS.md`
instead of editing files you do not own.
