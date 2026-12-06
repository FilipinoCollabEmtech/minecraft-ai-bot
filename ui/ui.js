/* ============================================================
   Minecraft AI · Control Deck — ui.js
   Shared UI helpers + view builders (part 1):
   overview, chat, players, inventory, crafting, furnace,
   enchanting. Part 2 lives in ui2.js.
   ============================================================ */
(() => {
  "use strict";
  const MC = (window.MC = window.MC || {});
  MC.el = {};

  /* ---------------- tiny DOM helpers ---------------- */
  const el = (MC.el0 = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  });

  MC.UI = {
    el,

    grid(parent, cls) {
      const g = el("div", "grid " + (cls || "grid-2"));
      parent.append(g);
      return g;
    },

    stack(parent) {
      const s = el("div", "stack");
      parent.append(s);
      return s;
    },

    panel(root, title, sub, opt = {}) {
      const p = el("div", "panel" + (opt.cls ? " " + opt.cls : ""));
      p.dataset.panel = "";
      const head = el("div", "panel-head");
      const h = el("div");
      h.append(el("h3", "", title));
      if (sub) h.append(el("p", "", sub));
      head.append(h);
      const acts = el("div", "panel-actions");
      (opt.actions || []).forEach(a => {
        const b = el("button", "btn small" + (a.cls ? " " + a.cls : ""), a.label);
        if (a.act) b.dataset.act = a.act;
        if (a.id) b.id = a.id;
        acts.append(b);
      });
      const col = el("button", "icon-btn", "–");
      col.dataset.action = "collapse";
      col.title = "Collapse panel";
      col.setAttribute("aria-label", "Collapse " + title);
      acts.append(col);
      head.append(acts);
      const body = el("div", "panel-body" + (opt.bodyCls ? " " + opt.bodyCls : ""));
      p.append(head, body);
      root.append(p);
      return body;
    },

    stat(root, label, id, subText, subId) {
      const c = el("div", "stat-card");
      c.append(el("span", "stat-label", label));
      const s = el("strong", "", "—");
      if (id) s.id = id;
      c.append(s);
      if (subText != null || subId) {
        const sm = el("small");
        if (subId) sm.id = subId;
        if (subText != null) sm.textContent = subText;
        c.append(sm);
      }
      root.append(c);
      return s;
    },

    kv(parent, label, id, mono = true) {
      const d = el("div", "kv");
      d.append(el("span", "", label));
      const v = el("span", mono ? "mono" : "", "—");
      if (id) v.id = id;
      d.append(v);
      parent.append(d);
      return v;
    },

    meter(parent, label, fillCls, id) {
      const m = el("div", "meter");
      const l = el("label");
      l.append(el("span", "", label));
      m.append(l);
      const b = el("div", "bar");
      const f = el("div", "fill " + (fillCls || ""));
      if (id) f.id = id;
      b.append(f);
      m.append(b);
      parent.append(m);
      return f;
    },

    tag(text, cls) {
      const t = el("span", "tag" + (cls ? " " + cls : ""), text);
      return t;
    },

    slot(area, idx, cls, label) {
      const s = el("div", "slot" + (cls ? " " + cls : ""));
      s.dataset.area = area;
      s.dataset.idx = String(idx);
      if (label) s.title = label;
      return s;
    },

    iconRow(parent, id, labelText) {
      const r = el("div", "icon-row");
      if (id) r.id = id;
      if (labelText) r.append(el("span", "ico-extra", labelText));
      parent.append(r);
      return r;
    },

    switchRow(parent, label, on, id) {
      const r = el("div", "switch-row");
      r.append(el("span", "", label));
      const b = el("button", "switch" + (on ? " on" : ""));
      b.dataset.action = "toggle";
      b.id = id || "";
      b.setAttribute("aria-label", "Toggle " + label);
      r.append(b);
      parent.append(r);
      return b;
    },

    face(key, cls) {
      const c = MC.iconEl(key);
      const w = el("div", (cls || "avatar") + " facebox");
      w.append(c);
      return w;
    },

    logRow(parent, time, lvl, msg) {
      const d = el("div", "log-row");
      d.append(el("time", "", time));
      d.append(el("span", "log-level " + (lvl || "info"), lvl ? lvl.toUpperCase() : "INFO"));
      const s = el("span", "", msg);
      d.append(s);
      parent.append(d);
      return d;
    },

    select(parent, opts, id, label) {
      const f = el("div", "field");
      if (label) f.append(el("span", "", label));
      const s = el("select");
      if (id) s.id = id;
      opts.forEach(([v, t]) => {
        const o = el("option", "", t);
        o.value = v;
        s.append(o);
      });
      f.append(s);
      parent.append(f);
      return s;
    },
  };
  const { panel, grid, stat, kv, meter, slot, switchRow } = MC.UI;
  const tag = (t, c) => MC.UI.tag(t, c);

  /* ==========================================================
     OVERVIEW
     ========================================================== */
  MC.BUILD = {};
  MC.BUILD.overview = root => {
    const g1 = grid(root, "grid-4");
    stat(g1, "Health", "ov-hp", null, "ov-hp-sub");
    stat(g1, "Hunger", "ov-food", null, "ov-food-sub");
    stat(g1, "XP Level", "ov-level", null, "ov-level-sub");
    stat(g1, "Ping", "ov-ping", "simulated link", "ov-ping-sub");

    const g2 = grid(root, "grid-2");
    // player status
    const pb = panel(g2, "Player Status", "Survival vitals — vanilla rules apply");
    const head = el("div", "row gap");
    const av = MC.UI.face("face_bot_blue");
    head.append(av);
    const nm = el("div");
    nm.append(el("strong", "", "Aether-01 (bot_alpha)"));
    const gmTag = tag("Survival", "ok");
    gmTag.id = "ov-gamemode";
    nm.append(gmTag);
    head.append(nm);
    pb.append(head);
    MC.UI.iconRow(pb, "ov-hearts");
    MC.UI.iconRow(pb, "ov-foodrow");
    MC.UI.iconRow(pb, "ov-armorrow");
    MC.UI.iconRow(pb, "ov-airrow");
    const xl = el("div", "xp-line");
    const lvl = el("div", "xp-level", "0");
    lvl.id = "ov-xplvl";
    const bar = el("div", "bar");
    const fill = el("div", "fill xp");
    fill.id = "ov-xpfill";
    fill.style.width = "0%";
    bar.append(fill);
    xl.append(lvl, bar);
    pb.append(xl);

    // world
    const wb = panel(g2, "World", "Overworld · simulated day/night cycle");
    kv(wb, "Time", "ov-time");
    kv(wb, "Day", "ov-day");
    kv(wb, "Weather", "ov-weather", false);
    kv(wb, "Biome", "ov-biome", false);
    kv(wb, "Position", "ov-pos");
    kv(wb, "Light level", "ov-light");
    kv(wb, "Dimension", "ov-dim", false);
    const sleepRow = el("div", "row gap");
    const sb = el("button", "btn small", "Sleep until dawn");
    sb.dataset.act = "sleep";
    sb.id = "ov-sleep";
    sleepRow.append(sb);
    wb.append(sleepRow);

    const g3 = grid(root, "grid-2");
    // quick actions
    const qa = panel(g3, "Quick Actions", "One-click survival moves");
    const ag = el("div", "action-grid");
    [
      ["☾", "Sleep", "quick-sleep"],
      ["🍖", "Eat best food", "quick-eat"],
      ["♥", "Heal (deck cmd)", "quick-heal"],
      ["⇄", "Toggle gamemode", "quick-gamemode"],
      ["⌂", "Go to spawn", "quick-spawn"],
      ["⚔", "Clear nearby mobs", "quick-clearmobs"],
    ].forEach(([glyph, label, act]) => {
      const a = el("button", "action");
      a.dataset.act = act;
      const g = el("span", "", glyph);
      const t = el("b", "", label);
      a.append(g, t);
      ag.append(a);
    });
    qa.append(ag);

    // advancements
    const adv = panel(g3, "Advancements", "Vanilla progression — unlocked live", {
      actions: [{ label: "Open list", act: "goto-world" }],
    });
    const cnt = el("div", "chip-row");
    const ctag = tag("0 / 12 complete", "");
    ctag.id = "ov-advcount";
    cnt.append(ctag);
    adv.append(cnt);
    const list = el("div", "stack");
    list.id = "ov-adv";
    list.style.gap = "6px";
    adv.append(list);

    // activity
    const feed = panel(root, "Live Activity", "Most recent world & bot events");
    const ll = el("div", "log-list tall");
    ll.id = "ov-feed";
    feed.append(ll);
  };

  /* ==========================================================
     CHAT & COMMANDS
     ========================================================== */
  MC.BUILD.chat = root => {
    const g = grid(root, "grid-chat");
    const cp = panel(g, "Server Chat", "What the bot sees and says");
    const log = el("div", "chat-log");
    log.id = "chat-log";
    cp.append(log);
    const comp = el("div", "composer");
    comp.append(el("span", "prompt", ">"));
    const wrap = el("div", "cmd-wrap");
    const inp = el("input");
    inp.type = "text";
    inp.id = "chat-input";
    inp.placeholder = "Say something as You…";
    inp.setAttribute("aria-label", "Chat message");
    wrap.append(inp);
    const menu = el("div", "cmd-menu");
    menu.id = "cmd-menu";
    menu.style.display = "none";
    wrap.append(menu);
    comp.append(wrap);
    const send = el("button", "btn primary", "Send");
    send.dataset.act = "chat-send";
    comp.append(send);
    cp.append(comp);

    const right = MC.UI.stack(g);
    const con = panel(right, "Command Console", "Vanilla-style commands, executed against the sim");
    const out = el("div", "console");
    out.id = "cmd-out";
    out.textContent = "[deck] sim console ready — type /help\n";
    con.append(out);
    const comp2 = el("div", "composer");
    comp2.append(el("span", "prompt", "/"));
    const wrap2 = el("div", "cmd-wrap");
    const inp2 = el("input");
    inp2.type = "text";
    inp2.id = "cmd-input";
    inp2.placeholder = "help";
    inp2.setAttribute("aria-label", "Command");
    wrap2.append(inp2);
    const menu2 = el("div", "cmd-menu");
    menu2.id = "cmd-menu-dev";
    menu2.style.display = "none";
    wrap2.append(menu2);
    comp2.append(wrap2);
    const run = el("button", "btn primary", "Run");
    run.dataset.act = "cmd-run";
    comp2.append(run);
    con.append(comp2);

    const quick = panel(right, "Quick Commands", "One click to fill the console");
    const chips = el("div", "chip-row");
    ["/time set day", "/time set night", "/weather clear", "/weather rain", "/gamemode creative", "/gamemode survival", "/give diamond 64", "/kill @e"].forEach(c => {
      const ch = el("button", "chip mono", c);
      ch.dataset.act = "cmd-fill";
      ch.dataset.cmd = c;
      chips.append(ch);
    });
    quick.append(chips);

    const rules = panel(root, "Chat Rules", "Bot relay behaviour");
    switchRow(rules, "Show join / leave messages", true, "rule-joinleave");
    switchRow(rules, "Chat swear filter", false, "rule-swear");
    switchRow(rules, "Reply to greetings", true, "rule-reply");
    switchRow(rules, "Log chat to file", false, "rule-logfile");
  };

  /* ==========================================================
     PLAYERS
     ========================================================== */
  MC.BUILD.players = root => {
    const g = grid(root, "grid-2");
    const pl = panel(g, "Online Players", "Everyone currently connected to this server");
    const search = el("div", "search");
    const si = el("input");
    si.type = "text";
    si.placeholder = "Search players…";
    si.setAttribute("aria-label", "Search players");
    search.append(si);
    pl.append(search);
    const tw = el("div", "table-wrap");
    const table = el("table");
    const thead = el("thead");
    const hr = el("tr");
    ["Player", "Gamemode", "Ping", "Health", "Dimension", "Position", "Trust"].forEach(h => hr.append(el("th", "", h)));
    thead.append(hr);
    const tbody = el("tbody");
    tbody.id = "players-tbody";
    table.append(thead, tbody);
    tw.append(table);
    pl.append(tw);

    const perm = panel(g, "Trust & Permissions", "Who the bot should listen to");
    switchRow(perm, "Auto-follow trusted players", false, "perm-follow");
    switchRow(perm, "Protect trusted players in combat", true, "perm-protect");
    switchRow(perm, "Share waypoint list with squad", true, "perm-waypoints");
    switchRow(perm, "Accept TP requests from trusted", true, "perm-tp");
  };

  /* ==========================================================
     INVENTORY
     ========================================================== */
  MC.BUILD.inventory = root => {
    const wrap = el("div", "inv-layout");
    root.append(wrap);
    const left = MC.UI.stack(wrap);
    left.style.display = "grid";
    left.style.gap = "var(--gap)";

    // main inventory
    const inv = panel(left, "Inventory", "Click: pick up / place · Right-click: split · Hover: inspect");
    const strip = el("div", "equip-strip");
    const acol = el("div", "armor-col");
    [["armor", 0, "Helmet"], ["armor", 1, "Chestplate"], ["armor", 2, "Leggings"], ["armor", 3, "Boots"]].forEach(([area, i, label]) => {
      acol.append(slot(area, i, "", label));
    });
    strip.append(acol);
    const mid = el("div");
    mid.style.flex = "1";
    mid.style.minWidth = "0";
    const mainG = el("div", "slot-grid");
    mainG.id = "inv-main";
    for (let i = 9; i < 36; i++) mainG.append(slot("inv", i, "", "Slot " + i));
    mid.append(mainG);
    const hot = el("div", "slot-grid hotbar");
    hot.id = "inv-hotbar";
    for (let i = 0; i < 9; i++) hot.append(slot("inv", i, "", "Hotbar " + (i + 1)));
    mid.append(hot);
    strip.append(mid);
    const off = el("div", "offhand-wrap");
    off.append(slot("offhand", 0, "", "Offhand"));
    off.append(el("small", "", "Offhand"));
    strip.append(off);
    inv.append(strip);

    // 2x2 crafting
    const c2 = panel(left, "2×2 Inventory Crafting", "Small grid: planks, sticks, torches & crafting table");
    const c2g = el("div", "inv-craft2");
    const c2m = el("div", "craft-matrix");
    for (let i = 0; i < 4; i++) c2m.append(slot("craft2", i, "lg", "Crafting " + (i + 1)));
    c2g.append(c2m);
    c2g.append(el("div", "slot-arrow", "→"));
    c2g.append(slot("craft2out", 0, "lg result-slot", "Result"));
    c2.append(c2g);
    const call = el("div", "callout");
    call.textContent = "The 2×2 grid only fits small recipes. Bigger things — pickaxes, furnaces, beds — need the Crafting Table view (3×3).";
    c2.append(call);

    // creative catalog
    const cat = panel(left, "Creative Catalog", "Browse & grab items — creative mode only", {
      actions: [{ label: "Creative ON", act: "quick-gamemode" }],
    });
    cat.id = "catalog-panel";
    const cs = el("input");
    cs.type = "text";
    cs.id = "catalog-search";
    cs.placeholder = "Search items…";
    cs.setAttribute("aria-label", "Search catalog");
    cat.append(cs);
    const cg = el("div", "catalog-grid");
    cg.id = "catalog-grid";
    cat.append(cg);

    // right column
    const right = MC.UI.stack(wrap);
    right.style.display = "grid";
    right.style.gap = "var(--gap)";
    const det = panel(right, "Item Detail", "Click any slot to inspect");
    det.id = "inv-detail";
    det.append(el("div", "empty", "Nothing selected. Click an item slot to see its stats, durability and enchantments."));

    const st = panel(right, "Storage Stats", "Live inventory numbers");
    kv(st, "Stacked items", "inv-total");
    kv(st, "Used slots", "inv-used");
    kv(st, "Free slots", "inv-free");
    kv(st, "Armor points", "inv-armorpts");
    const tip = el("div", "callout");
    tip.id = "inv-tip";
    tip.textContent = "Tools take 1 durability per hit; armor takes damage every time you're hit. Repair two of the same item on an anvil — coming soon.";
    st.append(tip);
  };

  /* ==========================================================
     CRAFTING TABLE
     ========================================================== */
  MC.BUILD.crafting = root => {
    const g = grid(root, "grid-2");
    const bench = panel(g, "Crafting Table", "The 3×3 grid — place ingredients, take the result");
    const bg = el("div", "craft-bench");
    const bm = el("div", "craft-matrix three");
    for (let i = 0; i < 9; i++) bm.append(slot("craft3", i, "lg", "Crafting " + (i + 1)));
    bg.append(bm);
    bg.append(el("div", "slot-arrow", "→"));
    bg.append(slot("craft3out", 0, "lg result-slot", "Result"));
    bench.append(bg);
    const row = el("div", "row gap");
    const clr = el("button", "btn small ghost", "Clear grid");
    clr.dataset.act = "craft-clear";
    row.append(clr);
    bench.append(row);
    const call = el("div", "callout");
    call.textContent = "Recipes match exactly like vanilla — pattern shape matters, mirrored placements work, and shapeless recipes (planks, books) accept any arrangement.";
    bench.append(call);

    const book = panel(g, "Recipe Book", "Click a recipe to auto-fill the grid from your inventory");
    const fs = el("div", "filters");
    fs.id = "recipe-filters";
    ["All", "Materials", "Blocks", "Tools", "Weapons", "Food", "Storage"].forEach((f, i) => {
      const c = el("button", "chip" + (i === 0 ? " active" : ""), f);
      c.dataset.act = "recipe-filter";
      c.dataset.filter = f;
      fs.append(c);
    });
    book.append(fs);
    const si = el("input");
    si.type = "text";
    si.id = "recipe-search";
    si.placeholder = "Search recipes…";
    si.setAttribute("aria-label", "Search recipes");
    si.style.marginTop = "10px";
    book.append(si);
    const list = el("div", "stack");
    list.id = "recipe-list";
    list.style.maxHeight = "420px";
    list.style.overflowY = "auto";
    list.style.gap = "8px";
    list.style.marginTop = "10px";
    book.append(list);
  };

  /* ==========================================================
     FURNACE
     ========================================================== */
  MC.BUILD.furnace = root => {
    const g = grid(root, "grid-2");
    const f = panel(g, "Furnace", "Smelt ores and cook food — feed it fuel");
    const rig = el("div", "furnace-rig");
    const colL = el("div", "furnace-col");
    colL.append(slot("f_in", 0, "lg", "Smeltable input"));
    const fire = el("div", "fire-ind");
    fire.id = "f-fire";
    fire.append(MC.iconEl("fire"));
    colL.append(fire);
    colL.append(slot("f_fuel", 0, "lg", "Fuel"));
    rig.append(colL);
    const colM = el("div", "furnace-col");
    const arrow = el("div", "cook-arrow");
    const fill = el("i");
    fill.id = "f-cookfill";
    arrow.append(fill);
    colM.append(arrow);
    colM.append(el("small", "fuel-note", "coal = 8 items · lava = 100"));
    rig.append(colM);
    const colR = el("div", "furnace-col");
    colR.append(slot("f_out", 0, "lg result-slot", "Output — click to collect"));
    rig.append(colR);
    f.append(rig);
    MC.UI.meter(f, "Fuel burn remaining", "hunger", "f-burnfill");
    kv(f, "Currently smelting", "f-cookitem");
    kv(f, "Items smelted", "f-smelted");

    const sm = panel(g, "Smelting Recipes", "What goes in → what comes out");
    const list = el("div", "stack");
    list.style.gap = "7px";
    list.id = "smelt-list";
    sm.append(list);

    const fuel = panel(root, "Fuel Values", "Burn time per item — 1 smelt = 200 ticks");
    const tw = el("div", "table-wrap");
    const t = el("table");
    const th = el("thead");
    const hr = el("tr");
    ["Fuel", "Smelts", "Notes"].forEach(h => hr.append(el("th", "", h)));
    th.append(hr);
    const tb = el("tbody");
    [
      ["Lava Bucket", "100", "Also leaves you an empty bucket"],
      ["Coal / Charcoal", "8", "The default choice"],
      ["Blaze Rod", "12", "From the Nether"],
      ["Oak Log / Planks", "1.5", "Use planks first, then logs"],
      ["Stick", "0.5", "Efficient, tiny"],
    ].forEach(([a, b, c]) => {
      const tr = el("tr");
      tr.append(el("td", "", a), el("td", "mono", b), el("td", "muted", c));
      tb.append(tr);
    });
    t.append(th, tb);
    tw.append(t);
    fuel.append(tw);
  };

  /* ==========================================================
     ENCHANTING
     ========================================================== */
  MC.BUILD.enchanting = root => {
    const g = grid(root, "grid-2");
    const tbl = panel(g, "Enchanting Table", "Lapis + levels = magic. Slot items from your inventory.");
    const rig = el("div", "enchant-rig");
    const sc = el("div", "furnace-col");
    sc.append(slot("e_item", 0, "lg", "Item to enchant"));
    sc.append(el("small", "fuel-note", "Item"));
    const bk = el("div", "enchant-book");
    bk.append(MC.iconEl("enchanted_book"));
    rig.append(sc, bk);
    const lc = el("div", "furnace-col");
    lc.append(slot("e_lapis", 0, "lg", "Lapis Lazuli"));
    lc.append(el("small", "fuel-note", "Lapis"));
    rig.append(lc);
    tbl.append(rig);
    kv(tbl, "Your XP level", "ench-lvl");
    kv(tbl, "Lapis in slot", "ench-lapis");

    const opts = panel(g, "Available Enchantments", "Costs scale with the enchantment level");
    const o = el("div", "enchant-opts");
    o.id = "ench-opts";
    o.append(el("div", "empty", "Place an enchantable item — sword, axe, pickaxe, shovel, bow or armor."));
    opts.append(o);

    const cur = panel(root, "Applied Enchantments", "Everything currently on the slotted item");
    const cl = el("div", "ench-list");
    cl.id = "ench-current";
    cur.append(cl);
    const hint = el("div", "callout");
    hint.textContent = "Tip: Unbreaking + Mending keep gear alive forever. Fortune III on a pickaxe multiplies diamond drops; Silk Touch mines the ore block itself.";
    cur.append(hint);
  };
})();
