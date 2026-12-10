const toast = document.getElementById('toast');
let toastTimer;

function notify(message) {
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2400);
}

const viewMeta = {
  overview: ['Overview', 'Live from the control API: connection, vitals, position and recent events.'],
  chat: ['Chat & Commands', 'Say text and run !commands through the bot. Incoming chat is not exported yet.'],
  players: ['Players', 'Players and nearby entities from the viewer export.'],
  inventory: ['Inventory', 'Slots and equipment live from /state; containers and crafting are still templates.'],
  navigation: ['Movement & Navigation', 'Teleport and pathfind through the control API; the movement pad is still a template.'],
  automation: ['Automation', 'Saved woodcutter jobs are live; the behaviour toggles below are still templates.'],
  combat: ['Combat & Survival', 'Vitals live from /state; combat and death tracking are still templates.'],
  events: ['Events & Logs', 'Events raised by this page. The API has no event stream yet.'],
  swarm: ['Swarm / Multi-bot', 'Fleet management templates.'],
  settings: ['Settings', 'API address discovered on load; bot launch config is read-only.'],
  developer: ['Developer', 'The control API endpoints this page uses.'],
  help: ['Help & About', 'What is live, what is still a template.'],
};

/* Which sidebar group each view belongs to, used by the breadcrumb. */
const viewGroup = {};
let group = 'Workspace';
document.querySelectorAll('.nav > *').forEach(node => {
  if (node.classList.contains('nav-label')) group = node.textContent.trim();
  else if (node.dataset.view) viewGroup[node.dataset.view] = group;
});

function showView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === name));
  const meta = viewMeta[name] || ['Control Deck', 'UI template shell.'];
  document.getElementById('view-title').textContent = meta[0];
  document.getElementById('view-subtitle').textContent = meta[1];
  const kicker = document.getElementById('view-kicker');
  if (kicker) kicker.textContent = `${viewGroup[name] || 'Workspace'} / ${meta[0]}`;
  window.scrollTo(0, 0);
}

document.querySelectorAll('.nav-item').forEach(item => {
  const label = item.querySelector('.label')?.textContent.trim();
  if (label) {
    item.title = label;
    item.setAttribute('aria-label', label);
  }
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
  notify(next === 'light' ? 'Light theme' : 'Dark theme');
}

/* Point the viewer card at the same host the dashboard was opened from. */
const viewerLink = document.getElementById('viewer-link');
if (viewerLink) viewerLink.href = `${location.protocol}//${location.hostname || '127.0.0.1'}:6767/`;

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
if (taskList) tasks.forEach(([name, on]) => {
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
if (pluginList) plugins.forEach(([name, on]) => {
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

/* ------------------------------------------------------ command palette -- */

const palette = document.getElementById('palette');
const paletteInput = document.getElementById('palette-input');
const paletteList = document.getElementById('palette-list');
let paletteItems = [];
let paletteActive = 0;

const clickAction = action => document.querySelector(`[data-action="${action}"]`)?.click();

function buildPaletteItems() {
  const pages = [...document.querySelectorAll('.nav-item')].map(item => ({
    label: item.querySelector('.label')?.textContent.trim() || item.textContent.trim(),
    hint: viewGroup[item.dataset.view] || 'Page',
    use: item.querySelector('use')?.getAttribute('href') || '#i-grid',
    run: () => showView(item.dataset.view),
  }));
  return [
    ...pages,
    { label: 'Toggle theme', hint: 'Ctrl D', use: '#i-sun', run: toggleTheme },
    { label: 'Open 3D world viewer', hint: ':6767', use: '#i-eye', run: () => window.open(viewerLink ? viewerLink.href : `${location.protocol}//${location.hostname}:6767/`, '_blank') },
    { label: 'Ping bot', hint: 'Action', use: '#i-ping', run: () => clickAction('chat-test') },
    { label: 'Refresh inventory', hint: 'Action', use: '#i-refresh', run: () => clickAction('refresh-inv') },
    { label: 'Refresh woodcutter jobs', hint: 'Action', use: '#i-refresh', run: () => clickAction('refresh-jobs') },
    { label: 'Clear event log', hint: 'Action', use: '#i-activity', run: () => clickAction('clear-log') },
    { label: 'Panic stop', hint: 'Action', use: '#i-zap', run: () => clickAction('panic') },
  ];
}

function renderPalette(query = '') {
  const q = query.trim().toLowerCase();
  const all = buildPaletteItems();
  paletteItems = q ? all.filter(item => `${item.label} ${item.hint}`.toLowerCase().includes(q)) : all;
  paletteActive = 0;
  paletteList.replaceChildren();
  if (!paletteItems.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = `No matches for “${query}”`;
    paletteList.append(empty);
    return;
  }
  paletteItems.forEach((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'palette-item' + (index === 0 ? ' active' : '');
    const icon = document.createElement('span');
    icon.className = 'ic';
    icon.innerHTML = `<svg width="13" height="13"><use href="${item.use}"/></svg>`;
    const label = document.createElement('span');
    label.textContent = item.label;
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.textContent = item.hint;
    button.append(icon, label, hint);
    button.addEventListener('mouseenter', () => setPaletteActive(index));
    button.addEventListener('click', () => runPaletteItem(index));
    paletteList.append(button);
  });
}

function setPaletteActive(index) {
  const buttons = [...paletteList.querySelectorAll('.palette-item')];
  if (!buttons.length) return;
  paletteActive = (index + buttons.length) % buttons.length;
  buttons.forEach((button, i) => button.classList.toggle('active', i === paletteActive));
  buttons[paletteActive].scrollIntoView({ block: 'nearest' });
}

function runPaletteItem(index) {
  const item = paletteItems[index];
  closePalette();
  if (item) item.run();
}

function openPalette() {
  if (!palette) return;
  palette.hidden = false;
  paletteInput.value = '';
  renderPalette('');
  setTimeout(() => paletteInput.focus(), 10);
}

function closePalette() {
  if (!palette) return;
  palette.hidden = true;
}

document.querySelectorAll('[data-action="palette"]').forEach(el => el.addEventListener('click', openPalette));
document.querySelectorAll('[data-action="palette-close"]').forEach(el => el.addEventListener('click', closePalette));
if (paletteInput) {
  paletteInput.addEventListener('input', () => renderPalette(paletteInput.value));
  paletteInput.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setPaletteActive(paletteActive + 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setPaletteActive(paletteActive - 1); }
    else if (event.key === 'Enter') { event.preventDefault(); runPaletteItem(paletteActive); }
  });
}

document.addEventListener('click', event => {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (['collapse', 'toggle', 'filter', 'tab', 'swatch', 'palette', 'palette-close'].includes(action)) return;
  event.preventDefault();
  const label = (el.textContent || action).trim().replace(/\s+/g, ' ').slice(0, 40) || action;
  notify(`“${label}” is a template — logic isn't wired yet.`);
});

document.addEventListener('keydown', event => {
  if (event.ctrlKey && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    palette && palette.hidden ? openPalette() : closePalette();
    return;
  }
  if (event.key === 'Escape' && palette && !palette.hidden) { closePalette(); return; }
  if (event.ctrlKey && event.key.toLowerCase() === 'd') { event.preventDefault(); toggleTheme(); }
  if (event.ctrlKey && event.key === ',') { event.preventDefault(); showView('settings'); }
  if (!event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'c' && document.getElementById('view-chat').classList.contains('active')) {
    if (!['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
      document.querySelector('#view-chat .composer input')?.focus();
    }
  }
});

function tick() {
  const clock = document.getElementById('clock');
  if (clock) clock.textContent = new Date().toLocaleTimeString();
}
tick();
setInterval(tick, 1000);
