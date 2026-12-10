/* Job builder — draws a woodcutter's zones in the world view and posts them to
 * the bot's control API. The panel markup lives in index.html; this file only
 * reads the ids it needs, so the panel can be restyled without touching logic.
 *
 * Colours are fixed because the overlay is the contract between the panel and
 * the person clicking: green = the farm area, yellow = a dirt block a sapling
 * goes on, cyan = the necessities chest, red = the dropoff chest.
 */
(() => {
  "use strict";

  // Same origin when the bot serves the page; loopback for a `file://` page.
  // See the note in viewer.js: a phone needs one listener, not two ports.
  const API = location.protocol === "file:" ? "http://127.0.0.1:8788" : location.origin;
  const COLORS = {
    area: 0x3ddc84,
    spot: 0xffd54a,
    necessities: 0x63e6ff,
    dropoff: 0xff7b7b,
  };

  const panel = document.getElementById("jobs");
  const listEl = document.getElementById("job-list");
  const editorEl = document.getElementById("job-editor");
  const statusEl = document.getElementById("job-status");
  const hintEl = document.getElementById("job-hint");

  // viewer.js assigns window.__viewer inside its init, which can finish after
  // this file is parsed.
  const view = () => window.__viewer;

  let jobs = [];
  let running = null;
  let draft = null;
  let selected = null;
  let pickKind = null;

  // --- api ---------------------------------------------------------------

  async function api(path, options) {
    const response = await fetch(API + path, options);
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new Error(`${path}: ${text.slice(0, 120)}`);
    }
    if (!response.ok) throw new Error(data?.error || `${response.status} ${response.statusText}`);
    return data;
  }

  function setStatus(message, kind = "") {
    if (!message) {
      statusEl.textContent = "";
      statusEl.className = "";
      return;
    }
    statusEl.textContent = message;
    statusEl.className = kind;
  }

  // --- data --------------------------------------------------------------

  function blankJob() {
    return {
      id: `job-${jobs.length + 1}`,
      skill: "woodcutter",
      enabled: true,
      sapling_area: null,
      sapling_spots: [],
      chests: { necessities: null, dropoff: null },
      limits: { max_trees: 0, sapling_batch: 16, deposit_at_slots: 28 },
    };
  }

  /// Schema-shaped copy: only the keys the loader reads, area corners ordered.
  function cleanJob(job) {
    const copy = {
      id: String(job.id).trim(),
      skill: job.skill,
      enabled: Boolean(job.enabled),
      sapling_area: job.sapling_area
        ? {
            min: [0, 1, 2].map(i => Math.min(job.sapling_area.min[i], job.sapling_area.max[i])),
            max: [0, 1, 2].map(i => Math.max(job.sapling_area.min[i], job.sapling_area.max[i])),
          }
        : null,
      sapling_spots: job.sapling_spots.map(spot => [spot[0], spot[1], spot[2]]),
      chests: {
        necessities: job.chests.necessities,
        dropoff: job.chests.dropoff,
      },
      limits: {
        max_trees: Number(job.limits.max_trees) || 0,
        sapling_batch: Number(job.limits.sapling_batch) || 16,
        deposit_at_slots: Number(job.limits.deposit_at_slots) || 28,
      },
    };
    return copy;
  }

  async function loadJobs() {
    try {
      const data = await api("/config");
      jobs = Array.isArray(data?.jobs) ? data.jobs : [];
      setStatus("");
    } catch (error) {
      setStatus(`${error.message}\ncontrol API: ${API}`, "error");
      jobs = [];
    }
    try {
      running = (await api("/jobs"))?.running ?? null;
    } catch {
      running = null;
    }
    if (!draft) renderList();
    drawOverlay();
  }

  async function saveJobs(next, message) {
    await api("/config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobs: next }),
    });
    jobs = next;
    setStatus(message, "ok");
    renderList();
  }

  // --- overlay -----------------------------------------------------------

  function marksFor(job) {
    if (!job) return [];
    const marks = [];
    if (job.sapling_area) {
      marks.push({ min: job.sapling_area.min, max: job.sapling_area.max, color: COLORS.area });
    }
    for (const spot of job.sapling_spots || []) marks.push({ cell: spot, color: COLORS.spot });
    if (job.chests?.necessities) {
      marks.push({ cell: job.chests.necessities, color: COLORS.necessities });
    }
    if (job.chests?.dropoff) marks.push({ cell: job.chests.dropoff, color: COLORS.dropoff });
    return marks;
  }

  function drawOverlay() {
    const job = draft ?? jobs.find(entry => entry.id === selected);
    view()?.setOverlay?.(marksFor(job));
  }

  // --- list --------------------------------------------------------------

  function renderList() {
    listEl.replaceChildren();
    if (jobs.length === 0) {
      const empty = document.createElement("div");
      empty.className = "job-row";
      empty.innerHTML = '<span class="meta">no jobs saved</span>';
      listEl.append(empty);
      return;
    }

    for (const job of jobs) {
      const row = document.createElement("div");
      row.className = `job-row${running === job.id ? " running" : ""}`;
      if (job.id === selected) row.style.borderColor = "rgba(99, 230, 255, .6)";

      const name = document.createElement("span");
      name.className = "name";
      name.textContent = job.id;

      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = `${job.skill} · ${job.sapling_spots?.length ?? 0} spot${(job.sapling_spots?.length ?? 0) === 1 ? "" : "s"}`;

      const editBtn = button("Edit", () => edit(job));
      const toggle = running === job.id
        ? button("Stop", () => stopJob(job.id), "danger")
        : button("Start", () => startJob(job.id), "primary");
      const remove = button("×", () => deleteJob(job), "danger");
      remove.title = "delete";

      row.append(name, meta, editBtn, toggle, remove);
      row.addEventListener("click", event => {
        if (event.target.tagName === "BUTTON") return;
        selected = job.id;
        renderList();
        drawOverlay();
      });
      listEl.append(row);
    }
  }

  function button(label, onClick, className = "") {
    const el = document.createElement("button");
    el.textContent = label;
    if (className) el.className = className;
    el.addEventListener("click", onClick);
    return el;
  }

  async function startJob(id) {
    try {
      setStatus(`starting ${id}…`);
      await api(`/jobs/${encodeURIComponent(id)}/start`, { method: "POST" });
      setStatus(`${id} running`, "ok");
    } catch (error) {
      setStatus(error.message, "error");
    }
    loadJobs();
  }

  async function stopJob(id) {
    try {
      await api(`/jobs/${encodeURIComponent(id)}/stop`, { method: "POST" });
      setStatus(`stopping ${id}…`, "ok");
    } catch (error) {
      setStatus(error.message, "error");
    }
    loadJobs();
  }

  async function deleteJob(job) {
    if (!confirm(`Delete job "${job.id}"?`)) return;
    try {
      await saveJobs(jobs.filter(entry => entry.id !== job.id), `deleted ${job.id}`);
      if (draft?.originalId === job.id) closeEditor();
      if (selected === job.id) selected = null;
      drawOverlay();
    } catch (error) {
      setStatus(error.message, "error");
    }
  }

  // --- editor ------------------------------------------------------------

  function newJob() {
    draft = blankJob();
    draft.originalId = null;
    selected = null;
    renderEditor();
    drawOverlay();
  }

  function edit(job) {
    draft = JSON.parse(JSON.stringify(job));
    draft.originalId = job.id;
    selected = job.id;
    renderEditor();
    drawOverlay();
  }

  function closeEditor() {
    draft = null;
    endPick();
    editorEl.hidden = true;
    renderList();
    drawOverlay();
  }

  const cell = value => (value ? value.join(" ") : "not set");

  function renderEditor() {
    if (!draft) {
      editorEl.hidden = true;
      editorEl.replaceChildren();
      return;
    }
    editorEl.hidden = false;
    editorEl.innerHTML = `
      <div class="field">
        <label for="job-id">Id</label>
        <input id="job-id" type="text" value="${escapeAttr(draft.id)}">
      </div>
      <div class="field">
        <label for="job-skill">Skill</label>
        <select id="job-skill">
          <option value="woodcutter">Woodcutter</option>
        </select>
      </div>
      <div class="field">
        <label>Sapling area</label>
        <button data-act="area-min">Set corner</button>
        <button data-act="area-max">Set opposite</button>
      </div>
      <div class="field">
        <label>Area</label>
        <span class="coord${draft.sapling_area ? "" : " empty"}">${draft.sapling_area
          ? `${cell(draft.sapling_area.min)} → ${cell(draft.sapling_area.max)}`
          : "not set"}</span>
      </div>
      <div class="field">
        <label>Sapling spots</label>
        <button data-act="spot">Add spot</button>
        <span class="meta">${draft.sapling_spots.length}</span>
      </div>
      <div class="spots"></div>
      <div class="field">
        <label>Necessities</label>
        <button data-act="necessities">Set chest</button>
        <span class="coord${draft.chests.necessities ? "" : " empty"}">${cell(draft.chests.necessities)}</span>
      </div>
      <div class="field">
        <label>Dropoff</label>
        <button data-act="dropoff">Set chest</button>
        <span class="coord${draft.chests.dropoff ? "" : " empty"}">${cell(draft.chests.dropoff)}</span>
      </div>
      <div class="field">
        <label for="lim-max">Max trees</label>
        <input id="lim-max" type="number" min="0" value="${draft.limits.max_trees}">
      </div>
      <div class="field">
        <label for="lim-batch">Sapling batch</label>
        <input id="lim-batch" type="number" min="1" value="${draft.limits.sapling_batch}">
      </div>
      <div class="field">
        <label for="lim-dep">Deposit at</label>
        <input id="lim-dep" type="number" min="1" max="36" value="${draft.limits.deposit_at_slots}">
      </div>
      <div class="field">
        <button class="primary" data-act="save">Save</button>
        <button data-act="cancel">Cancel</button>
        <button class="danger" data-act="stop-pick" hidden>Stop picking</button>
      </div>
    `;

    const spotsEl = editorEl.querySelector(".spots");
    draft.sapling_spots.forEach((spot, index) => {
      const row = document.createElement("div");
      row.className = "spot";
      row.innerHTML = `<span class="swatch"></span><span>${cell(spot)}</span>`;
      row.append(button("×", () => {
        draft.sapling_spots.splice(index, 1);
        renderEditor();
        drawOverlay();
      }));
      spotsEl.append(row);
    });

    editorEl.querySelector("#job-id").addEventListener("input", event => {
      draft.id = event.target.value;
    });
    editorEl.querySelector("#lim-max").addEventListener("input", event => {
      draft.limits.max_trees = Number(event.target.value) || 0;
    });
    editorEl.querySelector("#lim-batch").addEventListener("input", event => {
      draft.limits.sapling_batch = Number(event.target.value) || 1;
    });
    editorEl.querySelector("#lim-dep").addEventListener("input", event => {
      draft.limits.deposit_at_slots = Number(event.target.value) || 28;
    });

    editorEl.querySelector('[data-act="stop-pick"]').hidden = !pickKind;
  }

  function escapeAttr(text) {
    return String(text).replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
  }

  async function saveDraft() {
    if (!draft.id.trim()) return setStatus("the job needs an id", "error");
    if (!draft.sapling_area) return setStatus("set the sapling area first", "error");
    if (draft.sapling_spots.length === 0) return setStatus("add at least one sapling spot", "error");

    const clean = cleanJob(draft);
    const next = jobs.slice();
    const at = next.findIndex(job => job.id === (draft.originalId ?? clean.id));
    if (at >= 0) next[at] = clean;
    else next.push(clean);

    try {
      await saveJobs(next, `saved ${clean.id} · ${clean.sapling_spots.length} spots`);
      selected = clean.id;
      draft = null;
      endPick();
      renderEditor();
      renderList();
      drawOverlay();
    } catch (error) {
      setStatus(error.message, "error");
    }
  }

  // --- picking -----------------------------------------------------------

  function beginPick(kind, prompt) {
    pickKind = kind;
    hintEl.hidden = false;
    hintEl.textContent = `${prompt} — click a block, Esc to cancel`;
    view()?.onPick?.(onPicked);
    renderEditor();
  }

  function endPick() {
    pickKind = null;
    hintEl.hidden = true;
    view()?.onPick?.(null);
    renderEditor();
  }

  function onPicked(point) {
    if (!draft || !pickKind) return;
    const at = [point.x, point.y, point.z];

    switch (pickKind) {
      case "area-min":
        draft.sapling_area = { min: at, max: draft.sapling_area?.max ?? at };
        pickKind = "area-max";
        hintEl.textContent = "sapling area: click the opposite corner — Esc to cancel";
        break;
      case "area-max":
        draft.sapling_area = { min: draft.sapling_area?.min ?? at, max: at };
        endPick();
        break;
      case "spot":
        // Stays armed: a farm usually needs several dirt blocks, and clicking
        // each one after re-arming the button is busywork.
        if (!draft.sapling_spots.some(spot => spot[0] === at[0] && spot[1] === at[1] && spot[2] === at[2])) {
          draft.sapling_spots.push(at);
        }
        hintEl.textContent = `sapling spots: ${draft.sapling_spots.length} — click more, Esc to stop`;
        break;
      case "necessities":
        draft.chests.necessities = at;
        endPick();
        break;
      case "dropoff":
        draft.chests.dropoff = at;
        endPick();
        break;
      default:
        endPick();
        break;
    }

    renderEditor();
    drawOverlay();
  }

  // --- wiring ------------------------------------------------------------

  editorEl.addEventListener("click", event => {
    const action = event.target.closest("[data-act]")?.dataset.act;
    if (!action) return;
    switch (action) {
      case "area-min": beginPick("area-min", "sapling area: click one corner"); break;
      case "area-max": beginPick("area-max", "sapling area: click the opposite corner"); break;
      case "spot": beginPick("spot", "sapling spots: click a dirt block"); break;
      case "necessities": beginPick("necessities", "necessities chest: click the chest"); break;
      case "dropoff": beginPick("dropoff", "dropoff chest: click the chest"); break;
      case "save": saveDraft(); break;
      case "cancel": closeEditor(); break;
      case "stop-pick": endPick(); break;
      default: break;
    }
  });

  document.getElementById("job-new").addEventListener("click", newJob);
  document.getElementById("btn-jobs").addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    drawOverlay();
  });

  window.addEventListener("keydown", event => {
    if (event.key === "Escape" && pickKind) {
      event.stopPropagation();
      endPick();
    }
  }, true);

  loadJobs();
  // The running job changes from chat and the API too; the list is cheap.
  setInterval(() => {
    if (!draft) loadJobs();
  }, 4000);
})();
