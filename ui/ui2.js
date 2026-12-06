/* ============================================================
   Minecraft AI · Control Deck — ui2.js
   View builders (part 2): automation, combat, navigation,
   trading, world, events, swarm, settings, developer, help.
   ============================================================ */
(() => {
  "use strict";
  const MC = (window.MC = window.MC || {});
  const { el, panel, grid, stat, kv, meter, slot, switchRow } = MC.UI;
  const tag = (t, c) => MC.UI.tag(t, c);
  const B = MC.BUILD;

  /* ==========================================================
     AUTOMATION JOBS
     ========================================================== */
  B.automation = root => {
    const g = grid(root, "grid-2");
    const rules = panel(g, "Behavior Switches", "Safety rails the bot obeys while jobs run");
    switchRow(rules, "Auto-eat when hunger is low", true, "sw-autoeat");
    switchRow(rules, "Auto-torch while mining (light < 1)", true, "sw-autotorch");
    switchRow(rules, "Auto-respawn after death", true, "sw-respawn");
    switchRow(rules, "Flee from creepers before blast", true, "sw-flee");

    const jobs = panel(root, "Jobs", "Start a job — the bot works autonomously and banks loot into your inventory");
    const list = el("div", "stack");
    list.id = "job-list";
    list.style.gap = "12px";
    jobs.append(list);

    const g2 = grid(root, "grid-2");
    const sched = panel(g2, "Scheduler", "Trigger rules that flip jobs on their own");
    switchRow(sched, "Nightfall → sleep automatically", false, "sched-night");
    switchRow(sched, "Dawn → start crop farm", false, "sched-dawn");
    switchRow(sched, "Low health (≤ 5 ♥) → retreat", true, "sched-retreat");
    switchRow(sched, "Inventory full → return to base", true, "sched-full");

    const log = panel(g2, "Job Log", "Everything the workers did");
    const ll = el("div", "log-list tall");
    ll.id = "job-log";
    log.append(ll);
  };

  /* ==========================================================
     COMBAT
     ========================================================== */
  B.combat = root => {
    const g = grid(root, "grid-2");
    const mobs = panel(g, "Nearby Mobs", "Live threat board — attack, or keep your distance");
    const ml = el("div", "stack");
    ml.id = "mob-list";
    ml.style.gap = "9px";
    mobs.append(ml);

    const right = MC.UI.stack(g);
    const eng = panel(right, "Engagement Rules", "How the bot fights on its own");
    switchRow(eng, "Auto-defend when attacked", true, "sw-defend");
    switchRow(eng, "Attack creepers (risky)", false, "sw-creeper");
    switchRow(eng, "Retreat when health low", true, "sw-retreat");
    MC.UI.select(eng, [["5", "5 hearts"], ["8", "8 hearts"], ["10", "10 hearts"]], "sw-retreat-threshold", "Retreat below");
    MC.UI.select(eng, [["best", "Best weapon available"], ["sword", "Sword always"], ["axe", "Axe (more damage, slower)"], ["bow", "Bow (kite)"]], "sw-weapon", "Preferred weapon");

    const st = panel(right, "Combat Stats", "Track record of the current session");
    kv(st, "Mobs killed", "c-kills");
    kv(st, "Damage taken", "c-dmg");
    kv(st, "Deaths", "c-deaths");
    kv(st, "Weapon equipped", "c-weapon", false);
    kv(st, "Armor points", "c-armor");
    kv(st, "Armor durability", "c-armor-dur");

    const tip = panel(root, "Vanilla Mechanics In Play", "Why combat feels like the real thing");
    const tw = el("div", "stack");
    [
      "Attack cooldown: swords swing every 0.6 s — spam-clicking does less damage, just like 1.9+.",
      "Armor reduces incoming damage by 4 % per point; Protection adds more on top.",
      "Creepers fuse for 1.5 s within 3 blocks, then explode — unless you back off or kill them.",
      "Endermen only fight back if you look at them or hit them — and they teleport when hurt.",
      "Zombies and skeletons catch fire at sunrise; the rest stay. Sleep resets the phantom timer.",
    ].forEach(t => {
      const d = el("div", "callout");
      d.textContent = t;
      tw.append(d);
    });
    tip.append(tw);
  };

  /* ==========================================================
     NAVIGATION
     ========================================================== */
  B.navigation = root => {
    const g = grid(root, "grid-2");
    const pos = panel(g, "Position & Movement", "Drive the bot block by block");
    const cg = el("div", "coord-grid");
    ["nav-x", "nav-y", "nav-z"].forEach(id => {
      const d = el("div");
      d.append(el("span", "", id.slice(4).toUpperCase()));
      const s = el("strong", "mono", "0");
      s.id = id;
      d.append(s);
      cg.append(d);
    });
    pos.append(cg);
    const meta = el("div", "row gap wrap");
    const tags = [["nav-facing", "Facing: —"], ["nav-biome", "Biome: —"], ["nav-dimtag", "Dimension: Overworld"]];
    tags.forEach(([id, text]) => {
      const t = tag(text, "");
      t.id = id;
      meta.append(t);
    });
    pos.append(meta);
    const dp = el("div", "dpad");
    const r1 = el("div");
    const up = el("button", "", "↑");
    up.dataset.act = "move:f";
    up.title = "Step forward";
    r1.append(up);
    const r2 = el("div");
    const left = el("button", "", "←");
    left.dataset.act = "move:l";
    left.title = "Turn left";
    const down = el("button", "", "↓");
    down.dataset.act = "move:b";
    down.title = "Step back";
    const right = el("button", "", "→");
    right.dataset.act = "move:r";
    right.title = "Turn right";
    r2.append(left, down, right);
    const r3 = el("div");
    const jump = el("button", "", "⤒");
    jump.dataset.act = "move:up";
    jump.title = "Jump up one block";
    const dive = el("button", "", "⤓");
    dive.dataset.act = "move:down";
    dive.title = "Descend one block";
    r3.append(jump, dive);
    dp.append(r1, r2, r3);
    pos.append(dp);

    const comp = panel(g, "Compass & Local Map", "Needle points north · pins are waypoints (±64 blocks)");
    const cw = el("div", "compass-wrap");
    const dial = el("div", "compass-dial");
    ["n", "s", "e", "w"].forEach(c => dial.append(el("span", "cardinal " + c, c.toUpperCase())));
    const needle = el("div", "compass-needle");
    needle.id = "nav-needle";
    dial.append(needle);
    cw.append(dial);
    comp.append(cw);
    const map = el("div", "map-canvas");
    map.id = "nav-map";
    map.append(el("div", "map-you"));
    comp.append(map);

    const g2 = grid(root, "grid-2");
    const wp = panel(g2, "Waypoints", "Saved destinations");
    const wl = el("div", "stack");
    wl.id = "wp-list";
    wl.style.gap = "8px";
    wp.append(wl);
    const addRow = el("div", "row gap");
    const inp = el("input");
    inp.type = "text";
    inp.id = "wp-name";
    inp.placeholder = "New waypoint name";
    addRow.append(inp);
    const add = el("button", "btn small primary", "Save here");
    add.dataset.act = "wp-add";
    addRow.append(add);
    wp.append(addRow);

    const path = panel(g2, "Pathfinding", "mineflayer-pathfinder · A* with block costs");
    kv(path, "Target", "path-target", false);
    kv(path, "Distance", "path-dist");
    const pf = MC.UI.meter(path, "Path progress", "path", "path-fill");
    pf.style.width = "0%";
    const row = el("div", "row gap");
    [["goto-spawn", "Path to spawn"], ["goto-home", "Path to home"], ["path-cancel", "Cancel"]].forEach(([act, label]) => {
      const b = el("button", "btn small" + (act === "path-cancel" ? " ghost" : ""), label);
      b.dataset.act = act;
      row.append(b);
    });
    path.append(row);

    const dim = panel(root, "Dimensions", "Portal travel — the Nether is 1:8 scale");
    const chips = el("div", "chip-row");
    chips.id = "dim-chips";
    [["overworld", "Overworld"], ["nether", "Nether"], ["end", "The End"]].forEach(([v, label]) => {
      const c = el("button", "chip", label);
      c.dataset.act = "dim-go";
      c.dataset.dim = v;
      chips.append(c);
    });
    dim.append(chips);
    const note = el("div", "callout");
    note.id = "dim-note";
    note.textContent = "Overworld travel is safe-ish. In the Nether: lava oceans, blazes and zombie piglins. The End hosts… you know.";
    dim.append(note);
  };

  /* ==========================================================
     TRADING
     ========================================================== */
  B.trading = root => {
    const list = panel(root, "Discovered Villagers", "Trade farm goods & materials for emeralds, then gear");
    const vl = el("div", "stack");
    vl.id = "villager-list";
    vl.style.gap = "14px";
    list.append(vl);
    const note = el("div", "callout");
    note.textContent = "Emeralds are the villager currency. Run the Crop Farm or AFK Fishing job to stock up on sellables. New villagers are found by the Explorer job.";
    list.append(note);
  };

  /* ==========================================================
     WORLD & TIME
     ========================================================== */
  B.world = root => {
    const g = grid(root, "grid-2");
    const sky = panel(g, "Daylight Cycle", "The sun and moon travel 24 000 ticks per day");
    const arc = el("div", "sun-arc");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 200 120");
    svg.innerHTML =
      '<path d="M10 110 A 90 90 0 0 1 190 110" fill="none" stroke="rgba(124,156,255,.25)" stroke-width="2" stroke-dasharray="4 5"/>' +
      '<line x1="0" y1="110" x2="200" y2="110" stroke="rgba(124,156,255,.3)" stroke-width="2"/>' +
      '<circle id="w-sun" r="9" fill="#ffd23e" cx="10" cy="110" style="filter:drop-shadow(0 0 6px rgba(255,210,62,.8))"/>' +
      '<circle id="w-moon" r="7" fill="#c9d4f2" cx="10" cy="110"/>';
    arc.append(svg);
    arc.append(el("span", "sky-label"));
    const sl = arc.querySelector(".sky-label");
    sl.id = "w-skylabel";
    sky.append(arc);
    const clockRow = el("div", "row gap wrap");
    const big = el("strong", "", "06:00");
    big.id = "w-clock";
    big.style.fontSize = "26px";
    const dayT = tag("Day 1", "ok");
    dayT.id = "w-day";
    clockRow.append(big, dayT);
    const tick = tag("tick 0", "");
    tick.id = "w-ticks";
    clockRow.append(tick);
    sky.append(clockRow);

    const tc = panel(g, "Time & Weather Controls", "Everything /time and /weather do, as buttons");
    const r1 = el("div", "row gap wrap");
    [["time-6", "Sunrise · 06:00"], ["time-6000", "Noon"], ["time-12000", "Sunset · 18:00"], ["time-13000", "Night"], ["time-18000", "Midnight"]].forEach(([act, label]) => {
      const b = el("button", "btn small", label);
      b.dataset.act = "world-" + act;
      r1.append(b);
    });
    tc.append(r1);
    const r2 = el("div", "row gap wrap");
    const sb = el("button", "btn small primary", "Sleep until dawn");
    sb.dataset.act = "sleep";
    r2.append(sb);
    tc.append(r2);
    const wr = el("div", "chip-row");
    wr.id = "weather-chips";
    [["clear", "☀ Clear"], ["rain", "🌧 Rain"], ["thunder", "⛈ Thunder"]].forEach(([v, label]) => {
      const c = el("button", "chip", label);
      c.dataset.act = "weather-set";
      c.dataset.weather = v;
      wr.append(c);
    });
    tc.append(wr);

    const g2 = grid(root, "grid-2");
    const gr = panel(g2, "Game Rules", "Toggle vanilla gamerules live");
    const gl = el("div", "stack");
    gl.id = "gamerule-list";
    gr.append(gl);
    const dm = panel(g2, "Difficulty & Game Mode", "World-wide difficulty, your personal mode");
    MC.UI.select(dm, [["peaceful", "Peaceful — no hostile mobs"], ["easy", "Easy"], ["normal", "Normal (default)"], ["hard", "Hard — mobs hit harder, starvation kills"]], "w-difficulty", "Difficulty");
    MC.UI.select(dm, [["survival", "Survival"], ["creative", "Creative"], ["adventure", "Adventure"], ["spectator", "Spectator"]], "w-gamemode", "Game mode");

    const stats = panel(root, "Statistics", "Your session scoreboard — vanilla statistics screen vibes");
    const sl2 = el("div", "stack");
    sl2.id = "stats-list";
    sl2.style.gap = "0";
    stats.append(sl2);
  };

  /* ==========================================================
     EVENTS & LOGS
     ========================================================== */
  B.events = root => {
    const g = grid(root, "grid-2");
    const feed = panel(g, "Live Event Feed", "Every sim event, newest first", {
      actions: [
        { label: "Copy", act: "events-copy" },
        { label: "Clear", act: "events-clear", cls: "ghost" },
      ],
    });
    const fs = el("div", "filters");
    fs.id = "event-filters";
    [["all", "All"], ["world", "World"], ["combat", "Combat"], ["items", "Items"], ["jobs", "Jobs"]].forEach(([v, label], i) => {
      const c = el("button", "chip" + (i === 0 ? " active" : ""), label);
      c.dataset.act = "event-filter";
      c.dataset.filter = v;
      fs.append(c);
    });
    feed.append(fs);
    const ll = el("div", "log-list tall");
    ll.id = "event-list";
    ll.style.marginTop = "10px";
    feed.append(ll);

    const perf = panel(g, "Performance", "Server health of the simulated backend");
    MC.UI.meter(perf, "TPS (target 20.0)", "path", "ev-tps-bar");
    const sp = el("div", "metric");
    sp.append(el("span", "", "TPS history"));
    const spark = el("div", "spark");
    spark.id = "ev-spark";
    sp.append(spark);
    const sv = el("strong", "mono", "20.0");
    sv.id = "ev-tps";
    sp.append(sv);
    perf.append(sp);
    kv(perf, "MSPT", "ev-mspt");
    kv(perf, "Entities", "ev-entities");
    kv(perf, "Loaded chunks", "ev-chunks");
    kv(perf, "Uptime", "ev-uptime");
  };

  /* ==========================================================
     SWARM
     ========================================================== */
  B.swarm = root => {
    const fleet = panel(root, "Fleet", "Secondary bots — assign roles and orders");
    const fl = el("div", "stack");
    fl.id = "bot-list";
    fl.style.gap = "10px";
    fleet.append(fl);

    const g = grid(root, "grid-2");
    const form = panel(g, "Formation", "Move the whole squad at once");
    const row = el("div", "row gap wrap");
    [["form-circle", "Circle me"], ["form-line", "Line abreast"], ["form-scatter", "Scatter"], ["form-recall", "Recall to spawn"]].forEach(([act, label]) => {
      const b = el("button", "btn small", label);
      b.dataset.act = act;
      row.append(b);
    });
    form.append(row);
    const note = el("div", "callout");
    note.textContent = "Guards attack mobs near you automatically. Miners bank into their own inventories — 'share loot' ships it home.";
    form.append(note);

    const log = panel(g, "Fleet Log", "Radio chatter from the squad");
    const ll = el("div", "log-list tall");
    ll.id = "bot-log";
    log.append(ll);
  };

  /* ==========================================================
     SETTINGS
     ========================================================== */
  B.settings = root => {
    const g = grid(root, "grid-2");
    const ap = panel(g, "Appearance", "Same glass deck, your flavor");
    MC.UI.select(ap, [["Dark", "Dark"], ["Light", "Light"], ["System", "System"]], "set-theme", "Theme");
    const sw = el("div", "field");
    sw.append(el("span", "", "Accent color"));
    const swl = el("div", "swatches");
    ["#7c9cff", "#8a6cff", "#57dd8a", "#ffb86c", "#ff6b81", "#38b6ff"].forEach(c => {
      const b = el("button");
      b.style.setProperty("--sw", c);
      b.dataset.action = "swatch";
      b.title = c;
      swl.append(b);
    });
    sw.append(swl);
    ap.append(sw);
    MC.UI.select(ap, [["Cozy", "Cozy"], ["Compact", "Compact"]], "set-density", "Density");

    const sim = panel(g, "Simulation", "Clock speed of the vanilla tick engine");
    MC.UI.select(sim, [["1", "1× — vanilla speed (20 min days)"], ["5", "5×"], ["10", "10× — 2 min days (default)"], ["50", "50× — speedrun nights"]], "set-speed", "Tick speed");
    switchRow(sim, "Pause simulation", false, "set-pause");
    const rs = el("button", "btn small danger", "Reset world & inventory");
    rs.dataset.act = "sim-reset";
    sim.append(rs);

    const bh = panel(g, "Bot Behavior", "Defaults for every session");
    switchRow(bh, "Auto-eat when hunger ≤ 14", true, "set-autoeat");
    switchRow(bh, "Auto-torch while mining", true, "set-autotorch");
    switchRow(bh, "Auto-respawn after death", true, "set-respawn");
    switchRow(bh, "Whisper instead of public chat", false, "set-whisper");

    const snd = panel(g, "Sound", "Mixer levels (cosmetic — the deck is mute)");
    ["Master", "Music", "Ambient", "Blocks"].forEach((name, i) => {
      const f = el("div", "field");
      f.append(el("span", "", name));
      const r = el("input");
      r.type = "range";
      r.min = "0";
      r.max = "100";
      r.value = [80, 60, 70, 90][i];
      r.setAttribute("aria-label", name + " volume");
      f.append(r);
      snd.append(f);
    });

    const vid = panel(g, "Video", "Client-style sliders");
    MC.UI.range = MC.UI.range || (() => {});
    const f1 = el("div", "field");
    f1.append(el("span", "", "Render distance"));
    const rd = el("input");
    rd.type = "range";
    rd.min = "4";
    rd.max = "32";
    rd.value = "12";
    rd.id = "set-render";
    f1.append(rd);
    vid.append(f1);
    const f2 = el("div", "field");
    f2.append(el("span", "", "FOV"));
    const fov = el("input");
    fov.type = "range";
    fov.min = "30";
    fov.max = "110";
    fov.value = "70";
    f2.append(fov);
    vid.append(f2);
    MC.UI.select(vid, [["Fast", "Fast graphics"], ["Fancy", "Fancy graphics"], ["Fabulous!", "Fabulous! graphics"]], "set-graphics", "Graphics");
  };

  /* ==========================================================
     DEVELOPER
     ========================================================== */
  B.developer = root => {
    const g = grid(root, "grid-2");
    const conn = panel(g, "Bot Connection", "Where the real mineflayer core would attach");
    MC.UI.select(conn, [["1.21.4", "1.21.4"], ["1.20.4", "1.20.4"], ["1.19.2", "1.19.2"], ["1.18.2", "1.18.2"]], "dev-version", "Minecraft version");
    const fr = el("div", "row gap");
    const host = el("input");
    host.type = "text";
    host.value = "localhost";
    host.id = "dev-host";
    host.setAttribute("aria-label", "Host");
    const port = el("input");
    port.type = "text";
    port.value = "25565";
    port.id = "dev-port";
    port.setAttribute("aria-label", "Port");
    fr.append(host, port);
    conn.append(fr);
    const cr = el("div", "row gap");
    const cb = el("button", "btn small primary", "Connect");
    cb.id = "dev-connect-btn";
    cb.dataset.act = "dev-connect";
    cr.append(cb);
    const off = el("button", "btn small ghost", "Disconnect");
    off.dataset.act = "dev-disconnect";
    cr.append(off);
    conn.append(cr);
    const banner = el("div", "state-banner");
    banner.id = "dev-banner";
    banner.innerHTML = "";
    banner.append(el("i", "dot on"));
    const bd = el("div");
    bd.append(el("strong", "", "Simulated session"));
    bd.append(el("span", "", "No real server — commands run against the local sim engine."));
    banner.append(bd);
    conn.append(banner);

    const st = panel(g, "Live State Inspector", "The full simulation state as JSON");
    const out = el("div", "console");
    out.id = "state-json";
    out.style.maxHeight = "240px";
    st.append(out);
    const row = el("div", "row gap");
    const rf = el("button", "btn small", "Refresh");
    rf.dataset.act = "state-refresh";
    const cp = el("button", "btn small ghost", "Copy");
    cp.dataset.act = "state-copy";
    row.append(rf, cp);
    st.append(row);

    const cmd = panel(root, "Raw Command Console", "Same parser as Chat, developer flavored");
    const cout = el("div", "console");
    cout.id = "dev-cmd-out";
    cout.textContent = "[dev] ready\n";
    cmd.append(cout);
    const comp = el("div", "composer");
    comp.append(el("span", "prompt", ">"));
    const wrap = el("div", "cmd-wrap");
    const inp = el("input");
    inp.type = "text";
    inp.id = "dev-input";
    inp.placeholder = "type a command and press Enter";
    wrap.append(inp);
    comp.append(wrap);
    const run = el("button", "btn primary", "Run");
    run.dataset.act = "dev-run";
    comp.append(run);
    cmd.append(comp);

    const pl = panel(root, "mineflayer Plugins", "The real ecosystem this deck would drive");
    const pll = el("div", "stack");
    pll.id = "plugin-list";
    pl.append(pll);
  };

  /* ==========================================================
     HELP
     ========================================================== */
  B.help = root => {
    const g = grid(root, "grid-2");
    const how = panel(g, "How This Deck Works", "Sixty seconds to fluent");
    const steps = el("ol", "steps");
    [
      "Everything runs against a live vanilla simulation: day/night ticks, hunger, armor math, mob AI.",
      "Items live in your Inventory (36 slots + armor + offhand). Click to pick up, right-click to split stacks.",
      "Craft in 2×2 from the Inventory; open the Crafting Table view for 3×3 recipes and the recipe book.",
      "Furnace smelts ores and cooks food — it even consumes fuel like the real one (coal = 8 smelts).",
      "Chat understands vanilla commands: /give, /time set night, /gamemode creative, /tp and more.",
      "Automation Jobs make the bot work for you: mining, farming, fishing, building — loot lands in your inventory.",
    ].forEach(t => steps.append(el("li", "", t)));
    how.append(steps);

    const cmd = panel(g, "Command Reference", "Vanilla syntax, simulated results");
    const tw = el("div", "table-wrap");
    const t = el("table");
    const th = el("thead");
    const hr = el("tr");
    ["Command", "Effect"].forEach(h => hr.append(el("th", "", h)));
    th.append(hr);
    const tb = el("tbody");
    tb.id = "help-cmds";
    t.append(th, tb);
    tw.append(t);
    cmd.append(tw);

    const tips = panel(root, "Survival Tips", "The wiki knowledge, pre-digested");
    const tl = el("div", "stack");
    (MC.DATA.CHEAP_TIPS || []).forEach(tp => {
      const d = el("div", "callout");
      d.textContent = tp;
      tl.append(d);
    });
    tips.append(tl);

    const kb = panel(root, "Keyboard & About", "Power-user layer");
    const k1 = el("div", "row gap wrap");
    [["T", "focus chat"], ["/", "focus command"], ["E", "open inventory"], ["Ctrl + D", "toggle theme"], ["Ctrl + ,", "settings"]].forEach(([k, d]) => {
      const s = el("span", "", "");
      s.append(el("span", "kbd", k), el("span", "", " " + d));
      k1.append(s);
    });
    kb.append(k1);
    const about = el("div", "callout");
    about.textContent =
      "Minecraft AI Control Deck v2.0 — a fully client-side, vanilla-accurate simulation of the systems a mineflayer bot would drive. Swap the sim engine for a real bot connection in the Developer view and the same UI controls real gameplay.";
    kb.append(about);
  };
})();
