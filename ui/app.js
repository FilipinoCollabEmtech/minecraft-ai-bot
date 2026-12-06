const toast = document.getElementById('toast');
let toastTimer;

function notify(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
}

const viewMeta = {
  overview: ['Overview', 'Everything at a glance. Panels are templates — no feature logic is connected yet.'],
  chat: ['Chat & Commands', 'Message relay, command console and chat rules.'],
  players: ['Players', 'Tab list, inspector and permission templates.'],
  inventory: ['Inventory', 'Slots, equipment, containers and crafting templates.'],
  navigation: ['Movement & Navigation', 'Movement pad, pathfinding, waypoints and world state.'],
  automation: ['Automation', 'Task toggles, schedules, triggers and a rule editor.'],
  combat: ['Combat & Survival', 'Vitals, combat log, death tracking and effects.'],
  events: ['Events & Logs', 'Event stream, metrics, error console and export.'],
  swarm: ['Swarm / Multi-bot', 'Fleet management and coordination templates.'],
  settings: ['Settings', 'Connection, behavior, appearance and advanced options.'],
  developer: ['Developer', 'Local API, scripting, plugins and webhook templates.'],
  help: ['Help & About', 'Quick start, command reference and shortcuts.'],
};

function showView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === name));
  const meta = viewMeta[name] || ['Control Deck', 'UI template shell.'];
  document.getElementById('view-title').textContent = meta[0];
  document.getElementById('view-subtitle').textContent = meta[1];
}

document.querySelectorAll('.nav-item').forEach(item => {
  item.addEventListener('click', () => showView(item.dataset.view));
});

document.querySelectorAll('.panel-head [data-action="collapse"]').forEach(btn => {
  btn.addEventListener('click', () => {
    const panel = btn.closest('.panel');
    panel.classList.toggle('collapsed');
    btn.textContent = panel.classList.contains('collapsed') ? '+' : '–';
  });
});

document.querySelectorAll('.switch').forEach(sw => {
  sw.addEventListener('click', () => sw.classList.toggle('on'));
});

document.querySelectorAll('.chip[data-action="filter"]').forEach(chip => {
  chip.addEventListener('click', () => {
    chip.parentElement.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
    chip.classList.add('active');
  });
});

document.querySelectorAll('.tab[data-action="tab"]').forEach(tab => {
  tab.addEventListener('click', () => {
    tab.parentElement.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
  });
});

document.querySelectorAll('[data-action="swatch"]').forEach(sw => {
  sw.addEventListener('click', () => {
    document.documentElement.style.setProperty('--accent', sw.style.getPropertyValue('--sw'));
  });
});

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
}
applyTheme(localStorage.getItem('cd-theme') || 'dark');

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(next);
  localStorage.setItem('cd-theme', next);
}

function addSlots(id, count, prefix) {
  const root = document.getElementById(id);
  if (!root) return;
  for (let i = 0; i < count; i++) {
    const slot = document.createElement('div');
    slot.className = 'slot';
    slot.dataset.action = 'slot';
    slot.title = `${prefix} ${i + 1} — empty (template)`;
    root.appendChild(slot);
  }
}
addSlots('inventory-grid', 27, 'Slot');
addSlots('hotbar-grid', 9, 'Hotbar slot');
addSlots('container-grid', 27, 'Container slot');

const tasks = [
  ['Auto reconnect', true], ['Auto respawn', true], ['Auto eat', false],
  ['Anti-AFK movement', false], ['Echo normal chat', true], ['Auto-reply to mentions', false],
  ['Auto follow target', false], ['Auto mine', false], ['Chunk load alerts', false],
  ['Death notifications', true], ['Inventory snapshots', false], ['Command whitelist', false],
];
const taskList = document.getElementById('task-list');
tasks.forEach(([name, on]) => {
  const row = document.createElement('div');
  row.className = 'switch-row';
  const label = document.createElement('span');
  label.textContent = name;
  const sw = document.createElement('button');
  sw.className = 'switch' + (on ? ' on' : '');
  sw.dataset.action = 'toggle';
  sw.setAttribute('aria-label', `Toggle ${name}`);
  sw.addEventListener('click', () => sw.classList.toggle('on'));
  row.append(label, sw);
  taskList.appendChild(row);
});

const plugins = [
  ['Default client plugins', true], ['Bot plugins', true], ['Pathfinder', true],
  ['Container tracking', true], ['Auto respawn', true], ['Auto reconnect', true],
  ['Tick broadcast', true], ['Chat signing', true], ['Resource packs', true],
  ['Custom scripting', false], ['HTTP API bridge', false],
];
const pluginList = document.getElementById('plugin-list');
plugins.forEach(([name, on]) => {
  const row = document.createElement('div');
  row.className = 'switch-row';
  const label = document.createElement('span');
  label.textContent = name;
  const sw = document.createElement('button');
  sw.className = 'switch' + (on ? ' on' : '');
  sw.dataset.action = 'toggle';
  sw.setAttribute('aria-label', `Toggle ${name}`);
  sw.addEventListener('click', () => sw.classList.toggle('on'));
  row.append(label, sw);
  pluginList.appendChild(row);
});

document.addEventListener('click', event => {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (['collapse', 'toggle', 'filter', 'tab', 'swatch'].includes(action)) return;
  event.preventDefault();
  const label = (el.textContent || action).trim().replace(/\s+/g, ' ').slice(0, 40) || action;
  notify(`“${label}” is a template — logic isn't wired yet.`);
});

document.addEventListener('keydown', event => {
  if (event.ctrlKey && event.key.toLowerCase() === 'd') { event.preventDefault(); toggleTheme(); }
  if (event.ctrlKey && event.key.toLowerCase() === 'k') { event.preventDefault(); notify('Command palette is a template.'); }
  if (event.ctrlKey && event.key === ',') { event.preventDefault(); showView('settings'); }
  if (!event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'c' && document.getElementById('view-chat').classList.contains('active')) {
    if (!['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
      document.querySelector('#view-chat .composer input')?.focus();
    }
  }
});

function tick() {
  document.getElementById('clock').textContent = new Date().toLocaleTimeString();
}
tick();
setInterval(tick, 1000);
