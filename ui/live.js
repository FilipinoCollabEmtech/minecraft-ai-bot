/* ============================================================
   live.js - the wiring between the Control Deck template and the
   bot's control API.

   Three sources, all read-only except the actions the buttons post:

   - GET /state, every second: vitals, position, inventory, task.
   - GET /jobs, every few seconds: saved woodcutter jobs.
   - /world_state.js from the viewer port, every five seconds: bot
     name, world, chunk count and the entity list with names.

   The page can be opened from file://, from the bot's LAN viewer,
   or from a static server (`python -m http.server`). With no hint
   the candidates are probed once and the winner is remembered in
   localStorage. Pin them for a phone on a static server with
   `?api=http://192.168.1.100:8788&viewer=http://192.168.1.100:6767`.

   Every element this file touches is marked in index.html with
   data-live, data-live-log, data-live-input, data-live-log or
   data-meter, so the rest of the markup stays a hand-editable
   template.
   ============================================================ */
(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const params = new URLSearchParams(location.search);
  const TICK_MS = 1000;
  const WORLD_MS = 5000;
  const JOBS_MS = 7000;

  /* ---------------------------------------------------------- api ---- */

  let apiBase = (params.get("api") || localStorage.getItem("mcdeck-api") || "").replace(/\/$/, "") || null;
  let viewerBase = (params.get("viewer") || localStorage.getItem("mcdeck-viewer") || "").replace(/\/$/, "") || (apiBase ? deriveViewer(apiBase) : null);
  let discovering = false;

  function deriveViewer(base) {
    return base.replace(/:8788\b/, ":6767");
  }

  function candidates() {
    const list = [];
    if (apiBase) list.push(apiBase);
    if (location.protocol === "http:" || location.protocol === "https:") list.push(location.origin);
    const host = location.hostname || "127.0.0.1";
    // 6767 serves both the viewer file and the API, so it is the one that
    // also works for a phone that loaded this page from another port.
    list.push(`http://${host}:6767`);
    list.push("http://127.0.0.1:8788");
    return [...new Set(list.map(base => base.replace(/\/$/, "")))];
  }

  async function probe(base) {
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), 1200);
    try {
      const response = await fetch(`${base}/state`, { cache: "no-store", signal: control.signal });
      if (!response.ok) return false;
      const data = await response.json();
      return !!data && typeof data === "object" && "online" in data;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async function discover() {
    if (discovering) return false;
    discovering = true;
    try {
      for (const base of candidates()) {
        if (await probe(base)) {
          apiBase = base;
          viewerBase = deriveViewer(base);
          localStorage.setItem("mcdeck-api", base);
          localStorage.setItem("mcdeck-viewer", viewerBase);
          loadItemAtlas();
          const field = $('[data-live="api-base"]');
          if (field) field.value = base;
          log("info", `control API at ${base}`);
          addConsole(`> api ${base}`);
          return true;
        }
      }
      return false;
    } finally {
      discovering = false;
    }
  }

  async function api(path, options = {}) {
    if (!apiBase && !(await discover())) throw new Error("control API unreachable");
    let response;
    try {
      response = await fetch(apiBase + path, { cache: "no-store", ...options });
    } catch {
      apiBase = null;
      throw new Error("control API unreachable");
    }
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!response.ok) throw new Error((data && data.error) || `${response.status} ${response.statusText}`);
    return data;
  }

  const post = (path, body) => api(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? "" : JSON.stringify(body),
  });

  /* -------------------------------------------------------- events ---- */

  const events = [];

  function log(level, text) {
    events.unshift({ at: Date.now(), level, text });
    if (events.length > 120) events.pop();
    renderEvents();
  }

  function renderEvents() {
    fillLog($('[data-live-log="recent"]'), events.slice(0, 6));
    fillLog($('[data-live-log="events"]'), events.slice(0, 40));
    const errors = events.filter(entry => entry.level === "error").slice(0, 12);
    const box = $('[data-live-log="errors"]');
    if (box) {
      box.replaceChildren();
      if (!errors.length) {
        const line = document.createElement("div");
        line.className = "console-out muted";
        line.textContent = "> no errors";
        box.append(line);
      } else {
        for (const entry of errors) {
          const line = document.createElement("div");
          line.className = "console-out";
          line.textContent = `> ${hhmmss(entry.at)} ${entry.text}`;
          box.append(line);
        }
      }
    }
  }

  function fillLog(box, list) {
    if (!box) return;
    box.replaceChildren();
    if (!list.length) {
      const row = document.createElement("div");
      row.className = "log-row muted";
      const time = document.createElement("time");
      time.textContent = "--:--:--";
      const level = document.createElement("span");
      level.className = "log-level muted";
      level.textContent = "—";
      const text = document.createElement("span");
      text.textContent = "waiting for events";
      row.append(time, level, text);
      box.append(row);
      return;
    }
    for (const entry of list) {
      const row = document.createElement("div");
      row.className = "log-row";
      const time = document.createElement("time");
      time.textContent = hhmmss(entry.at);
      const level = document.createElement("span");
      const css = entry.level === "chat" ? "info" : entry.level;
      level.className = `log-level ${["info", "warn", "error", "muted"].includes(css) ? css : "info"}`;
      level.textContent = entry.level.toUpperCase();
      const text = document.createElement("span");
      text.textContent = entry.text;
      row.append(time, level, text);
      box.append(row);
    }
  }

  /* --------------------------------------------------------- state ---- */

  let state = null;
  let world = null;
  let jobs = null;
  let onlineSince = 0;
  let wasOnline = false;
  let sent = 0;
  let lastHealth = null;
  let lastTask = "";
  let errorLogged = false;

  function setText(selector, text) {
    const el = $(selector);
    if (el) el.textContent = text;
  }

  function setPill(mode) {
    const pill = $("#global-status");
    if (pill) {
      const dot = $("i", pill);
      const label = $("span", pill);
      if (dot) dot.className = `dot ${mode === "online" ? "ok" : mode === "busy" ? "warn" : "off"}`;
      if (label) label.textContent = mode === "searching" ? "Searching…" : mode === "online" ? "Online" : mode === "busy" ? "Busy" : "Disconnected";
    }
    const foot = $(".sidebar-foot .foot-line");
    if (foot) {
      const dot = $("i", foot);
      const label = $("span", foot);
      if (dot) dot.className = `dot ${mode === "online" ? "ok" : mode === "busy" ? "warn" : "off"}`;
      if (label) label.textContent = `Bot core: ${mode === "searching" ? "searching" : mode === "online" ? "online" : mode === "busy" ? "busy" : "offline"}`;
    }
  }

  /* ----------------------------------------------------------- hero ---- */

  let heroOnline = false;
  let heroBusy = false;
  const senseSamples = [];

  function initials(name) {
    const words = String(name || "AI")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .split(/[^a-z0-9]+/i)
      .filter(Boolean);
    const letters = words.length > 1 ? `${words[0][0]}${words[1][0]}` : (words[0] || "AI").slice(0, 2);
    return letters.toUpperCase() || "AI";
  }

  function setRing(selector, value, max) {
    const el = $(selector);
    if (!el) return;
    const pct = Number.isFinite(value) ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
    el.style.setProperty("--v", pct.toFixed(2));
  }

  function renderHero() {
    const s = state;
    const b = s?.bot;
    const name = world?.bot?.name || "JaxBot";
    setText("#hero-name", name);
    setText("#hero-initials", initials(name));
    setText("#hero-state", heroOnline ? (heroBusy ? "Busy" : "Online") : (apiBase ? "Offline" : "Searching"));
    const dimension = shortKind(world?.world || "");
    setText("#hero-world", dimension || "overworld");
    setText("#hero-dim", dimension || "overworld");
    setText("#hero-task", heroOnline
      ? (s?.job ? `Running job · ${s.job}` : runningTask() || "Idle · no task running")
      : (apiBase ? "Control API unreachable — retrying" : "Looking for the control API…"));
    const dot = $("#hero-dot");
    if (dot) dot.className = `dot ${heroOnline ? (heroBusy ? "warn" : "ok") : "off"}`;
    setText("#hero-hp", Number.isFinite(b?.health) ? Math.round(b.health) : "—");
    setText("#hero-food", Number.isFinite(b?.food) ? Math.round(b.food) : "—");
    setText("#hero-sense", Number.isFinite(s?.sense?.hz) ? s.sense.hz.toFixed(1) : "—");
    setText("#hero-sense-label", Number.isFinite(s?.sense?.hz) ? `${s.sense.hz.toFixed(1)} snapshots / s` : "waiting for telemetry");
    setText("#hero-uptime", heroOnline && onlineSince ? duration(Date.now() - onlineSince) : "—");
    setText("#hero-x", fmtNumber(b?.x, 1));
    setText("#hero-y", fmtNumber(b?.y, 1));
    setText("#hero-z", fmtNumber(b?.z, 1));
    setRing("#hero-hp-ring", b?.health, 20);
    setRing("#hero-food-ring", b?.food, 20);
    setRing("#hero-sense-ring", s?.sense?.hz, 20);
  }

  function pushSense(hz) {
    if (!Number.isFinite(hz)) return;
    senseSamples.push(hz);
    if (senseSamples.length > 96) senseSamples.shift();
    drawSpark();
  }

  function drawSpark() {
    const canvas = document.getElementById("sense-spark");
    if (!canvas || !canvas.getContext) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(255,255,255,.06)";
    ctx.lineWidth = 1;
    for (let row = 1; row < 4; row++) {
      const y = (h / 4) * row;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    if (senseSamples.length < 2) return;
    const max = Math.max(1, ...senseSamples) * 1.15;
    const pts = senseSamples.map((value, index) => [
      (index / (senseSamples.length - 1)) * w,
      h - Math.max(2, (value / max) * (h - 6)),
    ]);
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.lineTo(w, h);
    ctx.closePath();
    const area = ctx.createLinearGradient(0, 0, 0, h);
    area.addColorStop(0, "rgba(94,234,212,.28)");
    area.addColorStop(1, "rgba(94,234,212,0)");
    ctx.fillStyle = area;
    ctx.fill();
    ctx.beginPath();
    pts.forEach(([x, y], index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.strokeStyle = "#5eead4";
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.stroke();
    const [lx, ly] = pts[pts.length - 1];
    ctx.beginPath();
    ctx.arc(lx - 1, ly, 3, 0, Math.PI * 2);
    ctx.fillStyle = "#b9f227";
    ctx.fill();
  }

  function renderState() {
    const s = state;
    const online = !!s?.online;
    heroOnline = online;
    heroBusy = !!s?.busy;
    if (online && !wasOnline) {
      onlineSince = Date.now();
      log("info", "bot online");
    }
    if (!online && wasOnline) {
      onlineSince = 0;
      log("warn", "bot offline");
    }
    wasOnline = online;
    setPill(online ? (s.busy ? "busy" : "online") : "offline");

    const banner = $('[data-live="banner"]');
    if (banner) {
      const dot = $("i", banner);
      const title = $("strong", banner);
      const detail = $("div span", banner);
      if (dot) dot.className = `dot ${online ? (s.busy ? "warn" : "ok") : "off"}`;
      if (title) title.textContent = online ? (s.busy ? "Busy" : "Connected") : "Disconnected";
      if (detail) {
        detail.textContent = online
          ? (s.job ? `job ${s.job}` : runningTask() || "idle")
          : (apiBase ? "control API up, bot is not in a world" : "control API unreachable");
      }
    }

    const name = world?.bot?.name;
    setText('[data-live="account"]', name ? `${name} · ${online ? "online" : "offline"}` : "—");
    setText('[data-live="latency"]', "— ms");
    setText('[data-live="uptime"]', onlineSince ? duration(Date.now() - onlineSince) : "—");
    setText('[data-live="messages"]', String(sent));
    setText('[data-live="sense"]', Number.isFinite(s?.sense?.hz) ? `${s.sense.hz.toFixed(1)} /s` : "—");
    setText('[data-live="memory"]', "—");
    setText('[data-live="task"]', runningTask() || "idle");
    setText('[data-live="job"]', s?.job || jobs?.running || "none");

    const b = s?.bot;
    setText('[data-live="pos-x"]', fmtNumber(b?.x, 1));
    setText('[data-live="pos-y"]', fmtNumber(b?.y, 1));
    setText('[data-live="pos-z"]', fmtNumber(b?.z, 1));
    setText('[data-live="yawpitch"]', b ? `${wrapDegrees(b.yaw).toFixed(0)}° / ${Number(b.pitch).toFixed(0)}°` : "—");
    setText('[data-live="onground"]', b ? (b.on_ground ? "true" : "false") : "—");

    renderVitals();
    renderHero();
    pushSense(s?.sense?.hz);

    if (Number.isFinite(b?.health)) {
      if (lastHealth !== null && b.health < lastHealth - 0.5) log("warn", `health ${b.health.toFixed(0)} (was ${lastHealth.toFixed(0)})`);
      lastHealth = b.health;
    }

    const task = s?.task;
    if (task && !task.finished) {
      const key = `${task.kind}:${task.stage}`;
      if (key !== lastTask) {
        lastTask = key;
        log("info", `${task.kind}: ${task.stage}${task.detail ? ` - ${task.detail}` : ""}`);
      }
    } else if (lastTask) {
      lastTask = "";
    }

    // The entity list arrives from a different source and can land before the
    // first /state, in which case the bot row was missing. One cheap re-render
    // per poll keeps it in step with health and position.
    renderPlayers();
  }

  function runningTask() {
    const task = state?.task;
    if (!task || task.finished) return "";
    return `${task.kind}: ${task.stage}${task.detail ? ` - ${task.detail}` : ""}`;
  }

  function renderDisconnected() {
    setPill(apiBase ? "offline" : "searching");
    setText("#quick-api", apiBase ? "unreachable" : "discovering…");
    heroOnline = false;
    renderHero();
    const banner = $('[data-live="banner"]');
    if (banner) {
      const dot = $("i", banner);
      const title = $("strong", banner);
      const detail = $("div span", banner);
      if (dot) dot.className = "dot off";
      if (title) title.textContent = "Disconnected";
      if (detail) detail.textContent = "control API unreachable - retrying";
    }
  }

  function renderVitals() {
    const s = state;
    meter("health", s?.bot?.health, 20);
    meter("food", s?.bot?.food, 20);
    meter("saturation", s?.bot?.saturation, 20);
    meter("armor", null, 20);
    meter("sense", s?.sense?.hz, 20, value => `${value.toFixed(1)} Hz`, "Hz");
  }

  function meter(name, value, max, format, unit) {
    const known = typeof value === "number" && Number.isFinite(value);
    for (const el of $$(`[data-meter="${name}"]`)) {
      const out = $("label span", el);
      const fill = $(".bar i", el);
      if (out) out.textContent = known ? (format ? format(value) : `${Math.round(value)} / ${max}${unit ? ` ${unit}` : ""}`) : "—";
      if (fill) fill.style.width = known ? `${Math.max(0, Math.min(100, (value / max) * 100))}%` : "0%";
    }
  }

  /* ------------------------------------------------------ inventory ---- */

  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);

  let itemTextures = null;
  let itemAtlasUrl = "";
  let itemAtlasRequested = false;

  // The viewer bakes every item sprite from the client jar. The dashboard can
  // reuse that atlas for free: a script tag is not subject to CORS, and the
  // PNG is only used as a CSS background, so no canvas tainting either.
  function loadItemAtlas() {
    if (!viewerBase || itemTextures || itemAtlasRequested) return;
    itemAtlasRequested = true;
    const script = document.createElement("script");
    script.async = true;
    script.src = `${viewerBase}/assets/items.js?t=${Date.now()}`;
    script.onload = () => {
      itemTextures = window.ITEM_TEXTURES || null;
      itemAtlasUrl = `${viewerBase}/assets/items.png`;
      renderInventory();
    };
    script.onerror = () => {
      itemAtlasRequested = false;
    };
    document.head.append(script);
  }

  function itemSprite(id) {
    if (!itemTextures || !id) return null;
    const key = String(id).startsWith("minecraft:") ? id : `minecraft:${id}`;
    const rect = itemTextures[key];
    if (!rect || !rect.su || !rect.sv) return null;
    return {
      image: `url("${itemAtlasUrl}")`,
      size: `${(100 / rect.su).toFixed(4)}% ${(100 / rect.sv).toFixed(4)}%`,
      position: `${((rect.u / (1 - rect.su)) * 100).toFixed(4)}% ${((rect.v / (1 - rect.sv)) * 100).toFixed(4)}%`,
    };
  }

  function slotCell(slot, extra) {
    const cell = document.createElement("div");
    cell.className = "slot" + (extra ? ` ${extra}` : "");
    fillSlot(cell, slot);
    return cell;
  }

  function fillSlot(cell, slot) {
    cell.replaceChildren();
    cell.classList.toggle("empty", !slot);
    cell.classList.toggle("filled", !!slot);
    cell.classList.remove("has-sprite");
    if (slot) {
      const sprite = itemSprite(slot.item);
      if (sprite) {
        const art = document.createElement("i");
        art.className = "sprite";
        art.style.backgroundImage = sprite.image;
        art.style.backgroundSize = sprite.size;
        art.style.backgroundPosition = sprite.position;
        cell.classList.add("has-sprite");
        cell.append(art);
      }
    }
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = slot ? shortKind(slot.item) : "";
    cell.append(name);
    if (slot && slot.count > 1) {
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = slot.count;
      cell.append(count);
    }
    cell.title = slot ? `${shortKind(slot.item)} x${slot.count} · menu slot ${slot.slot}` : "empty";
    if (slot) {
      cell.addEventListener("mouseenter", () => showItem(slot));
      cell.addEventListener("click", () => showItem(slot));
    }
  }

  function renderInventory() {
    const inventory = Array.isArray(state?.inventory) ? state.inventory : [];
    const bySlot = new Map(inventory.map(slot => [slot.slot, slot]));
    const grid = document.getElementById("inventory-grid");
    if (grid) grid.replaceChildren(...range(9, 35).map(index => slotCell(bySlot.get(index))));
    const hotbar = document.getElementById("hotbar-grid");
    if (hotbar) {
      const selected = state?.bot?.selected_hotbar;
      hotbar.replaceChildren(...range(36, 44).map(index => {
        const slot = bySlot.get(index);
        return slotCell(slot, slot && slot.hotbar === selected ? "selected" : "");
      }));
    }
    for (const cell of $$("#view-inventory [data-equip]")) {
      fillSlot(cell, bySlot.get(Number(cell.dataset.equip)));
    }
    setText('[data-live="inv-summary"]', state?.slots ? `${state.slots.used} / ${state.slots.total} slots used · live snapshot` : "—");
  }

  function showItem(slot) {
    setText('[data-live="item-name"]', shortKind(slot.item));
    setText('[data-live="item-count"]', String(slot.count));
    setText('[data-live="item-durability"]', "—");
    setText('[data-live="item-nbt"]', "—");
    const note = $('#view-inventory [data-live="item-note"]');
    if (note) note.textContent = `menu slot ${slot.slot}${slot.hotbar !== null && slot.hotbar !== undefined ? ` · hotbar ${slot.hotbar}` : ""}`;
  }

  /* --------------------------------------------------------- world ---- */

  function loadWorld() {
    if (!viewerBase) return Promise.resolve(false);
    return new Promise(resolve => {
      const script = document.createElement("script");
      script.async = true;
      script.src = `${viewerBase}/world_state.js?t=${Date.now()}`;
      let done = false;
      const finish = ok => {
        if (done) return;
        done = true;
        script.remove();
        resolve(ok);
      };
      script.onload = () => {
        const data = window.WORLD_STATE;
        if (data && typeof data === "object" && data.bot) {
          world = data;
          renderWorld();
          renderPlayers();
          renderState();
          finish(true);
        } else {
          finish(false);
        }
      };
      script.onerror = () => finish(false);
      document.head.append(script);
      setTimeout(() => finish(false), 4000);
    });
  }

  function renderWorld() {
    if (!world) return;
    const dimension = shortKind(world.world || "");
    setText('[data-live="world"]', dimension || "—");
    setText('[data-live="dimension"]', dimension || "—");
    setText('[data-live="dimension2"]', dimension || "—");
    setText('[data-live="chunks"]', String(world.chunk_count ?? "—"));
    const username = $('[data-live="bot-name"]');
    if (username && world.bot?.name) username.value = world.bot.name;
    if (world.bot?.name) setText('[data-live="account"]', `${world.bot.name} · ${state?.online ? "online" : "offline"}`);
  }

  /* ------------------------------------------------------- players ---- */

  let renderedEntities = [];
  let selectedKey = null;

  function renderPlayers() {
    const body = $('[data-live="players"]');
    if (!body) return;
    const query = ($("#view-players .search input")?.value || "").trim().toLowerCase();
    const list = [];
    const bot = state?.bot;
    if (bot) {
      list.push({
        kind: "minecraft:player",
        name: world?.bot?.name || "bot",
        x: bot.x, y: bot.y, z: bot.z,
        health: bot.health,
        distance: 0,
        self: true,
      });
    }
    const entities = Array.isArray(world?.entities) ? world.entities : [];
    for (const entity of entities) {
      if (entity.kind === "minecraft:player") list.push(entity);
    }
    const others = entities
      .filter(entity => entity.kind !== "minecraft:player")
      .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0))
      .slice(0, 12);
    list.push(...others);

    renderedEntities = list.filter(entity => {
      if (!query) return true;
      const name = entityLabel(entity).toLowerCase();
      return name.includes(query) || shortKind(entity.kind).includes(query);
    });

    body.replaceChildren();
    if (!renderedEntities.length) {
      const row = document.createElement("tr");
      row.className = "muted";
      const cell = document.createElement("td");
      cell.colSpan = 5;
      cell.textContent = world ? "No entities within range." : "Waiting for the viewer export…";
      row.append(cell);
      body.append(row);
      return;
    }

    for (const entity of renderedEntities) {
      const row = document.createElement("tr");
      const nameCell = document.createElement("td");
      const chip = document.createElement("span");
      chip.className = "entity-name";
      const avatar = document.createElement("span");
      avatar.className = "mini-avatar" + (entity.self ? " self" : entity.kind === "minecraft:player" ? " player" : entity.kind === "minecraft:item" ? " item" : "");
      const label = entityLabel(entity);
      avatar.textContent = entity.kind === "minecraft:item" ? "◈" : initials(label);
      const text = document.createElement("span");
      text.textContent = label;
      chip.append(avatar, text);
      nameCell.append(chip);
      row.append(
        nameCell,
        cellText(Number.isFinite(entity.health) ? String(Math.round(entity.health)) : "—"),
        cellText(Number.isFinite(entity.distance) ? `${entity.distance.toFixed(1)} m` : "—"),
        cellTag(entity.self ? "Bot" : entity.kind === "minecraft:player" ? "Player" : entity.kind === "minecraft:item" ? "Item" : "Mob"),
      );
      const action = document.createElement("td");
      action.className = "right";
      const button = document.createElement("button");
      button.className = "link";
      button.dataset.action = "inspect-entity";
      button.dataset.key = entityKey(entity);
      button.textContent = "Inspect";
      action.append(button);
      row.append(action);
      body.append(row);
    }

    if (selectedKey) {
      const again = list.find(entity => entityKey(entity) === selectedKey);
      if (again) renderEntityDetail(again);
    }
  }

  function entityLabel(entity) {
    if (!entity) return "—";
    if (entity.self) return world?.bot?.name || entity.name || "bot";
    if (entity.kind === "minecraft:item" && entity.item) return shortKind(entity.item);
    return entity.name || shortKind(entity.kind);
  }

  function cellText(text, className) {
    const cell = document.createElement("td");
    if (className) cell.className = className;
    cell.textContent = text;
    return cell;
  }

  function cellTag(text) {
    const cell = document.createElement("td");
    const tag = document.createElement("span");
    tag.className = text === "Bot" || text === "Player" ? "tag ok" : "tag";
    tag.textContent = text;
    cell.append(tag);
    return cell;
  }

  function renderEntityDetail(entity) {
    setText('[data-live="player-name"]', entityLabel(entity));
    setText('[data-live="player-sub"]', entity.self ? "this bot" : shortKind(entity.kind));
    setText('[data-live="entity-kind"]', entity.self ? "bot" : shortKind(entity.kind));
    setText('[data-live="entity-pos"]', Number.isFinite(entity.x) ? `${entity.x.toFixed(1)} ${entity.y.toFixed(1)} ${entity.z.toFixed(1)}` : "—");
    setText('[data-live="entity-health"]', Number.isFinite(entity.health) ? `${Math.round(entity.health)} / 20` : "—");
    setText('[data-live="entity-distance"]', entity.self ? "0.0 m" : Number.isFinite(entity.distance) ? `${entity.distance.toFixed(1)} m` : "—");
  }

  function entityKey(entity) {
    if (entity.self) return "self";
    return `${entity.kind}|${entity.name || ""}|${Math.round(entity.x || 0)}|${Math.round(entity.z || 0)}`;
  }

  /* ---------------------------------------------------------- jobs ---- */

  async function loadJobs() {
    try {
      jobs = await api("/jobs");
      renderJobs();
      setText('[data-live="job"]', state?.job || jobs.running || "none");
    } catch (error) {
      jobs = null;
      const box = $('[data-live="jobs"]');
      if (box) {
        box.replaceChildren();
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = error.message;
        box.append(empty);
      }
    }
  }

  function renderJobs() {
    const box = $('[data-live="jobs"]');
    if (!box) return;
    box.replaceChildren();
    if (!jobs) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "Loading jobs…";
      box.append(empty);
      return;
    }
    if (jobs.error) {
      const note = document.createElement("div");
      note.className = "empty";
      note.textContent = jobs.error;
      box.append(note);
    }
    if (!Array.isArray(jobs.jobs) || !jobs.jobs.length) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = `No jobs in ${jobs.path || "config/jobs.json"}. Draw one in the viewer's Jobs panel.`;
      box.append(empty);
      return;
    }
    const path = document.createElement("div");
    path.className = "muted";
    path.style.fontSize = "11px";
    path.style.marginBottom = "4px";
    path.textContent = jobs.path || "";
    box.append(path);
    for (const job of jobs.jobs) {
      const row = document.createElement("div");
      row.className = "switch-row";
      const left = document.createElement("span");
      const name = document.createElement("b");
      name.textContent = job.id;
      const meta = document.createElement("span");
      meta.className = "muted";
      meta.textContent = ` · ${job.skill} · ${Array.isArray(job.sapling_spots) ? job.sapling_spots.length : 0} spots`;
      left.append(name, meta);
      const right = document.createElement("span");
      right.className = "row gap";
      if (jobs.running === job.id) {
        right.append(tag("running", "tag ok"), button("Stop", "job-stop", job.id, "btn small ghost"));
      } else {
        right.append(button("Start", "job-start", job.id, "btn small"));
      }
      if (job.enabled === false) right.prepend(tag("disabled", "tag"));
      row.append(left, right);
      box.append(row);
    }
  }

  function tag(text, className) {
    const el = document.createElement("span");
    el.className = className;
    el.textContent = text;
    return el;
  }

  function button(label, action, jobId, className) {
    const el = document.createElement("button");
    el.className = className;
    el.dataset.action = action;
    el.dataset.job = jobId;
    el.textContent = label;
    return el;
  }

  /* --------------------------------------------------------- chat ---- */

  function addChat(kind, text) {
    const box = $('[data-live-log="chat"]');
    if (!box) return;
    const line = document.createElement("div");
    line.className = "chat-line" + (kind === "note" ? " muted" : "");
    const time = document.createElement("span");
    time.className = "mono";
    time.textContent = `[${hhmm(Date.now())}]`;
    const who = document.createElement("b");
    who.textContent = kind === "out" ? "you" : "note";
    line.append(time, document.createTextNode(" "), who, document.createTextNode(` ${text}`));
    box.append(line);
    box.scrollTop = box.scrollHeight;
    while (box.children.length > 120) box.firstElementChild.remove();
  }

  function addConsole(text, className) {
    const box = $('[data-live-log="console"]');
    if (!box) return;
    const line = document.createElement("div");
    line.className = "console-out" + (className ? ` ${className}` : "");
    line.textContent = text;
    box.append(line);
    box.scrollTop = box.scrollHeight;
    while (box.children.length > 80) box.firstElementChild.remove();
  }

  async function sendChat(text) {
    const message = String(text || "").trim();
    if (!message) return;
    try {
      await post("/chat", { text: message });
      sent += 1;
      setText('[data-live="messages"]', String(sent));
      addChat("out", message);
      addConsole(`> ${message}`);
      log("chat", `sent ${message}`);
    } catch (error) {
      addChat("note", `send failed: ${error.message}`);
      addConsole(`> send failed: ${error.message}`, "error");
      log("error", `chat failed: ${error.message}`);
    }
  }

  /* ------------------------------------------------------- actions ---- */

  const WIRED = new Set([
    "send-chat", "run-command",
    "cmd-ping", "cmd-help", "cmd-echo", "cmd-stats", "cmd-goto", "cmd-near", "cmd-inv", "cmd-stop",
    "chat-test", "stop-path", "panic",
    "teleport", "copy-coords", "start-path",
    "refresh-inv", "refresh-jobs", "job-start", "job-stop",
    "inspect-entity", "goto-player",
    "history", "clear-log", "export",
  ]);

  document.addEventListener("click", event => {
    const el = event.target.closest("[data-action]");
    if (!el) return;
    const action = el.dataset.action;
    if (!WIRED.has(action)) return;
    event.preventDefault();
    event.stopPropagation();
    runAction(action, el);
  }, true);

  document.addEventListener("input", event => {
    if (event.target.matches('#view-players .search input')) renderPlayers();
  });

  document.addEventListener("keydown", event => {
    if (event.key !== "Enter") return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input.dataset.liveInput === "chat") {
      event.preventDefault();
      sendChat(input.value);
      input.value = "";
    } else if (input.dataset.liveInput === "command") {
      event.preventDefault();
      sendChat(input.value);
      input.value = "";
    } else if (input.closest(".coord-inputs")) {
      event.preventDefault();
      teleport();
    }
  });

  async function runAction(action, el) {
    switch (action) {
      case "send-chat": {
        const input = $('[data-live-input="chat"]');
        if (input) {
          await sendChat(input.value);
          input.value = "";
        }
        break;
      }
      case "run-command": {
        const input = $('[data-live-input="command"]');
        if (input) {
          await sendChat(input.value);
          input.value = "";
        }
        break;
      }
      case "cmd-ping": await sendChat("!ping"); break;
      case "cmd-help": await sendChat("!help"); break;
      case "cmd-stats": await sendChat("!stats"); break;
      case "cmd-inv": await sendChat("!inv"); break;
      case "cmd-near": await sendChat("!near"); break;
      case "cmd-stop": await sendChat("!stop"); break;
      case "cmd-echo": prefill("command", "!echo "); break;
      case "cmd-goto": prefill("command", "!goto "); break;
      case "chat-test": await sendChat("!ping"); break;
      case "stop-path":
      case "panic":
        await stopBot(action === "panic" ? "panic stop" : "stop");
        break;
      case "teleport":
        await teleport();
        break;
      case "start-path":
        await gotoInput($('[data-live-input="path-goal"]'));
        break;
      case "copy-coords":
        await copyCoords();
        break;
      case "refresh-inv":
        renderInventory();
        notifyLive("Inventory refreshed from /state");
        break;
      case "refresh-jobs":
        await loadJobs();
        notifyLive("Jobs refreshed from /jobs");
        break;
      case "job-start":
        await jobAction("start", el.dataset.job);
        break;
      case "job-stop":
        await jobAction("stop", el.dataset.job);
        break;
      case "inspect-entity": {
        const entity = renderedEntities.find(item => entityKey(item) === el.dataset.key);
        if (entity) {
          selectedKey = el.dataset.key;
          renderEntityDetail(entity);
        }
        break;
      }
      case "goto-player": {
        const entity = renderedEntities.find(item => entityKey(item) === selectedKey);
        if (entity && Number.isFinite(entity.x)) await goto(entity.x, entity.y, entity.z);
        else log("warn", "select a player in the list first");
        break;
      }
      case "history": {
        const input = $('[data-live-input="command"]');
        if (input) {
          input.value = el.textContent.trim();
          input.focus();
        }
        break;
      }
      case "clear-log":
        events.length = 0;
        renderEvents();
        break;
      case "export":
        downloadEvents();
        break;
      default:
        break;
    }
  }

  function prefill(which, text) {
    const input = $(`[data-live-input="${which}"]`);
    if (!input) return;
    input.value = text;
    input.focus();
    input.setSelectionRange(text.length, text.length);
  }

  async function teleport() {
    const read = name => Number($(`[data-live-input="${name}"]`)?.value);
    const x = read("goto-x");
    const y = read("goto-y");
    const z = read("goto-z");
    if (![x, y, z].every(Number.isFinite)) {
      notifyLive("Enter numbers for X, Y and Z");
      return;
    }
    await goto(x, y, z);
  }

  async function gotoInput(input) {
    if (!input) return;
    const parts = input.value.trim().split(/[\s,]+/).map(Number);
    if (parts.length !== 3 || !parts.every(Number.isFinite)) {
      notifyLive("Type x,y,z — for example 120,64,-40");
      return;
    }
    await goto(parts[0], parts[1], parts[2]);
  }

  async function goto(x, y, z) {
    try {
      await post("/goto", { x, y, z });
      addConsole(`> goto ${x.toFixed(1)} ${y.toFixed(1)} ${z.toFixed(1)}`);
      log("info", `goto ${Math.floor(x)} ${Math.floor(y)} ${Math.floor(z)}`);
      setText('[data-live="last-goal"]', `${Math.floor(x)} ${Math.floor(y)} ${Math.floor(z)}`);
    } catch (error) {
      addConsole(`> goto failed: ${error.message}`, "error");
      log("error", `goto failed: ${error.message}`);
    }
  }

  async function stopBot(reason) {
    try {
      await post("/stop");
      addConsole(`> stop (${reason})`);
      log("warn", `stop: ${reason}`);
    } catch (error) {
      log("error", `stop failed: ${error.message}`);
    }
  }

  async function jobAction(kind, id) {
    if (!id) return;
    try {
      await post(`/jobs/${encodeURIComponent(id)}/${kind}`);
      addConsole(`> job ${id} ${kind}`);
      log(kind === "start" ? "info" : "warn", `job ${id} ${kind === "start" ? "started" : "stopping"}`);
      await loadJobs();
    } catch (error) {
      log("error", `${kind} ${id}: ${error.message}`);
      notifyLive(error.message);
    }
  }

  async function copyCoords() {
    const bot = state?.bot;
    if (!bot) return;
    const text = `${bot.x.toFixed(1)} ${bot.y.toFixed(1)} ${bot.z.toFixed(1)}`;
    try {
      await navigator.clipboard.writeText(text);
      notifyLive(`Copied ${text}`);
    } catch {
      notifyLive(text);
    }
  }

  function downloadEvents() {
    const blob = new Blob([JSON.stringify(events, null, 2)], { type: "application/json" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "control-deck-events.json";
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function notifyLive(message) {
    if (typeof window.notify === "function") window.notify(message);
    else log("info", message);
  }

  /* --------------------------------------------------------- loops ---- */

  async function stateLoop() {
    try {
      if (!apiBase && !(await discover())) throw new Error("control API unreachable");
      state = await api("/state");
      setText("#quick-api", apiBase ? apiBase.replace(/^https?:\/\//, "") : "—");
      const apiField = $('[data-live="api-base"]');
      if (apiField && apiBase) apiField.value = apiBase;
      errorLogged = false;
      renderState();
      renderInventory();
    } catch (error) {
      apiBase = null;
      if (!errorLogged) {
        errorLogged = true;
        log("error", error.message);
        addConsole(`> ${error.message}`, "error");
      }
      renderDisconnected();
    } finally {
      setTimeout(stateLoop, document.hidden ? 3000 : TICK_MS);
    }
  }

  async function worldLoop() {
    if (!viewerBase && apiBase) viewerBase = deriveViewer(apiBase);
    if (viewerBase) {
      const ok = await loadWorld();
      if (!ok) viewerBase = null;
      else loadItemAtlas();
    }
    setTimeout(worldLoop, document.hidden ? WORLD_MS * 2 : WORLD_MS);
  }

  async function jobsLoop() {
    if (apiBase) await loadJobs();
    setTimeout(jobsLoop, document.hidden ? JOBS_MS * 2 : JOBS_MS);
  }

  /* ---------------------------------------------------------- init ---- */

  injectStyles();
  markLivePanels();
  $('[data-live-log="chat"]')?.replaceChildren();
  $('[data-live-log="console"]')?.replaceChildren();
  addChat("note", "outgoing messages from this dashboard appear here; received chat is not exported by the API yet.");
  addConsole("> ready - looking for the control API");

  const initialView = params.get("view");
  if (initialView) {
    const item = $(`.nav-item[data-view="${initialView}"]`);
    if (item) item.click();
  }

  (async () => {
    if (!apiBase && !(await discover())) {
      setPill("searching");
      addConsole("> no API yet - retrying");
    }
    loadItemAtlas();
    stateLoop();
    worldLoop();
    jobsLoop();
  })();

  /* -------------------------------------------------------- helpers ---- */

  function markLivePanels() {
    const panels = new Set($$("[data-live],[data-live-log],[data-meter]").map(el => el.closest(".panel")).filter(Boolean));
    for (const panel of panels) {
      const tag = panel.querySelector(".panel-head .tag-template");
      if (tag) {
        tag.className = "tag ok";
        tag.textContent = "LIVE";
      }
    }
  }

  function injectStyles() {
    const style = document.createElement("style");
    style.textContent = `
      /* live.js - only the bits the template did not already style */
      .live-jobs .switch-row { align-items: flex-start; }
      .entity-name { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
      .entity-name > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .mini-avatar { width: 24px; height: 24px; flex: none; display: inline-grid; place-items: center; border-radius: 7px; border: 1px solid var(--line-strong); background: rgba(255,255,255,.04); color: var(--muted); font: 9px/1 ui-monospace, monospace; font-weight: 700; letter-spacing: .02em; }
      .mini-avatar.self { border-color: var(--accent-line); background: var(--accent-soft); color: var(--accent); }
      .mini-avatar.player { border-color: rgba(196,181,253,.4); background: rgba(196,181,253,.1); color: #c4b5fd; }
      .mini-avatar.item { border-color: rgba(252,211,77,.35); background: rgba(252,211,77,.08); color: #fcd34d; }
    `;
    document.head.append(style);
  }

  function shortKind(kind) {
    return String(kind || "").replace(/^minecraft:/, "").replace(/_/g, " ");
  }

  function fmtNumber(value, digits) {
    return typeof value === "number" && Number.isFinite(value) ? value.toFixed(digits) : "—";
  }

  function wrapDegrees(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 0;
    return ((number % 360) + 360) % 360;
  }

  function duration(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = String(Math.floor(total / 3600)).padStart(2, "0");
    const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
    const seconds = String(total % 60).padStart(2, "0");
    return `${hours}:${minutes}:${seconds}`;
  }

  function hhmm(at) {
    return new Date(at).toTimeString().slice(0, 5);
  }

  function hhmmss(at) {
    return new Date(at).toTimeString().slice(0, 8);
  }
})();
