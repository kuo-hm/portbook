import {
  isValidPort,
  parseAdditionalPorts,
  getSitePorts,
  getUsedPortsMap,
  findNextAvailablePort,
  findPortConflicts,
  buildHostUrl,
  parseTags,
} from './ports.js?v=3';

const STORAGE_KEY = 'port-tracker:sites';
const BASE_PORT_KEY = 'port-tracker:base-port';

const SAMPLE_SITES = [
  {
    id: crypto.randomUUID(),
    name: 'Personal Portfolio',
    port: 3000,
    extraPorts: [],
    url: 'https://portfolio.local',
    status: 'running',
    host: 'VPS-1',
    notes: 'Next.js + Caddy reverse proxy',
  },
  {
    id: crypto.randomUUID(),
    name: 'Auth & User API',
    port: 3001,
    extraPorts: [5432, 6379],
    url: 'https://api.portfolio.local',
    status: 'running',
    host: 'VPS-1',
    notes: 'Node API with Postgres (5432) and Redis (6379)',
  },
  {
    id: crypto.randomUUID(),
    name: 'Docs Portal',
    port: 4000,
    extraPorts: [],
    url: 'http://localhost:4000',
    status: 'stopped',
    host: 'localhost',
    notes: 'Static docs preview server',
  },
  {
    id: crypto.randomUUID(),
    name: 'Analytics Dashboard',
    port: 8080,
    extraPorts: [],
    url: '',
    status: 'planned',
    host: 'VPS-2',
    notes: 'Queued for next deployment',
  },
];

let sites = [];
let dockerContainers = [];
let dockerState = { available: false, error: null };
let defaultDomain = '';
let editingHost = '';
let urlAutoManaged = false;
let usingLocalFallback = false;
let basePort = loadSavedBasePort();
let editingId = null;
let pendingDeleteId = null;
let deleteMode = null;
let activePortFilter = null;
const selectedIds = new Set();

// DOM references
const authView = document.getElementById('auth-view');
const appShell = document.getElementById('app-shell');
const loginForm = document.getElementById('login-form');
const loginPasswordInput = document.getElementById('login-password');
const loginErrorEl = document.getElementById('login-error');
const logoutBtn = document.getElementById('logout-btn');

const nextPortValueEl = document.getElementById('next-port-value');
const nextPortNoteEl = document.getElementById('next-port-note');
const copyNextPortBtn = document.getElementById('copy-next-port-btn');
const deployNextPortBtn = document.getElementById('deploy-next-port-btn');
const basePortInput = document.getElementById('base-port-input');
const presetButtons = [...document.querySelectorAll('.preset-btn')];

const statSitesCountEl = document.getElementById('stat-sites-count');
const statPortsCountEl = document.getElementById('stat-ports-count');
const usedPortsStripEl = document.getElementById('used-ports-strip');
const clearPortFilterBtn = document.getElementById('clear-port-filter-btn');

const searchInput = document.getElementById('search-input');
const sourceFilter = document.getElementById('source-filter');
const tagFilter = document.getElementById('tag-filter');
const statusFilter = document.getElementById('status-filter');
const bulkBar = document.getElementById('bulk-bar');
const selectedCountEl = document.getElementById('selected-count');
const deleteSelectedBtn = document.getElementById('delete-selected-btn');
const deleteAllBtn = document.getElementById('delete-all-btn');
const selectAllCheckbox = document.getElementById('select-all-checkbox');
const refreshDockerBtn = document.getElementById('refresh-docker-btn');
const dockerStatusBadge = document.getElementById('docker-status-badge');
const storageBanner = document.getElementById('storage-banner');
const emptyState = document.getElementById('empty-state');
const noResultsState = document.getElementById('no-results-state');
const tableWrapper = document.getElementById('table-wrapper');
const sitesTable = document.getElementById('sites-table');
const sitesTbody = document.getElementById('sites-tbody');
const sortStatusEl = document.getElementById('sort-status');

const siteDialog = document.getElementById('site-dialog');
const siteDialogTitle = document.getElementById('site-dialog-title');
const siteForm = document.getElementById('site-form');
const siteNameInput = document.getElementById('site-name');
const sitePortInput = document.getElementById('site-port');
const siteExtraPortsInput = document.getElementById('site-extra-ports');
const siteUrlInput = document.getElementById('site-url');
const siteStatusSelect = document.getElementById('site-status');
const siteTagsInput = document.getElementById('site-tags');
const existingTagsSuggestionsEl = document.getElementById('existing-tags-suggestions');
const siteNotesInput = document.getElementById('site-notes');
const fillNextPortBtn = document.getElementById('fill-next-port-btn');
const portConflictWarning = document.getElementById('port-conflict-warning');

const deleteDialog = document.getElementById('delete-dialog');
const deleteDialogMessage = document.getElementById('delete-dialog-message');

const themeToggleBtn = document.getElementById('theme-toggle');
const exportBtn = document.getElementById('export-btn');
const importBtn = document.getElementById('import-btn');
const importFileInput = document.getElementById('import-file');

function loadSavedBasePort() {
  try {
    const raw = localStorage.getItem(BASE_PORT_KEY);
    if (raw && isValidPort(raw)) return Number(raw);
  } catch {}
  return 3000;
}

function saveBasePort(port) {
  try {
    localStorage.setItem(BASE_PORT_KEY, String(port));
  } catch {}
}

function showLoginView(errorMessage = '') {
  appShell.hidden = true;
  authView.hidden = false;
  if (errorMessage) {
    loginErrorEl.textContent = errorMessage;
    loginErrorEl.hidden = false;
  } else {
    loginErrorEl.textContent = '';
    loginErrorEl.hidden = true;
  }
  loginPasswordInput.focus();
}

function showAppView(authEnabled) {
  authView.hidden = true;
  appShell.hidden = false;
  logoutBtn.hidden = !authEnabled;
}

// Storage layer: API first, localStorage fallback
async function loadSites() {
  try {
    const res = await fetch('/api/sites', { cache: 'no-store' });
    if (res.status === 401) {
      showLoginView('Session expired. Please sign in again.');
      return false;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    sites = Array.isArray(data) ? data : [];
    usingLocalFallback = false;
  } catch {
    usingLocalFallback = true;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      sites = raw ? JSON.parse(raw) : [];
    } catch {
      sites = [];
    }
    storageBanner.textContent = 'Running in browser-only mode (localStorage). Start server.mjs for JSON file persistence.';
    storageBanner.hidden = false;
  }
  return true;
}

async function persistSites() {
  if (!usingLocalFallback) {
    try {
      const res = await fetch('/api/sites', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sites),
      });
      if (res.status === 401) {
        showLoginView('Session expired. Please sign in again.');
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return;
    } catch {
      usingLocalFallback = true;
      storageBanner.textContent = 'Server unreachable; changes saved to browser localStorage.';
      storageBanner.hidden = false;
    }
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sites));
  } catch {}
}

// Theme toggle (two-state: system default vs explicit opposite)
function getSystemScheme() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyScheme(value) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  meta.content = value ?? 'light dark';
}

themeToggleBtn.addEventListener('click', () => {
  let stored = null;
  try {
    stored = localStorage.getItem('color-scheme');
  } catch {}
  const system = getSystemScheme();
  const currentRendered = stored ?? system;
  const target = currentRendered === 'dark' ? 'light' : 'dark';

  try {
    if (target === system) {
      localStorage.removeItem('color-scheme');
      applyScheme(null);
    } else {
      localStorage.setItem('color-scheme', target);
      applyScheme(target);
    }
  } catch {
    applyScheme(target === system ? null : target);
  }
});

window.addEventListener('storage', (event) => {
  if (event.key === 'color-scheme') {
    applyScheme(event.newValue);
  }
});

// Invoker commands fallback for browsers without commandfor/command support
if (!('commandForElement' in HTMLButtonElement.prototype)) {
  document.addEventListener('click', (event) => {
    const btn = event.target.closest('button[command][commandfor]');
    if (!btn) return;
    const target = document.getElementById(btn.getAttribute('commandfor'));
    if (!target) return;
    const cmd = btn.getAttribute('command');
    if (cmd === 'show-modal' && typeof target.showModal === 'function') {
      target.showModal();
    } else if (cmd === 'close' && typeof target.close === 'function') {
      target.close();
    } else if (cmd === '--sort' && target === sitesTable) {
      sortBy(btn);
    }
  });
}

// closedby="any" fallback for dialogs
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const isOutside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = isOutside(e, dialog);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutside(e, dialog)) dialog.close();
    });
  }
}

// Consistent ARIA validation & polite live announcer
const linkError = (el, shown) => {
  const errorId = el.dataset.error;
  if (!errorId) return;
  const ids = (el.getAttribute('aria-describedby') || '')
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
  else el.removeAttribute('aria-describedby');
};

const announcer = document.createElement('div');
announcer.setAttribute('aria-live', 'polite');
announcer.classList.add('visually-hidden');
document.body.append(announcer);
let announceTimer;
let announcedField;

const flagged = new WeakSet();
const announced = new WeakSet();

const syncAria = (el, announce = false) => {
  if (!el.matches?.('input, select, textarea')) return;
  const invalid = el.matches(':user-invalid') || el.classList.contains('user-invalid-fallback');
  if (invalid) {
    if (announce && !announced.has(el)) {
      const error = document.getElementById(el.dataset.error);
      if (error) {
        clearTimeout(announceTimer);
        announcer.textContent = '';
        announcedField = el;
        announceTimer = setTimeout(() => {
          announcer.textContent = error.textContent.replace(/\s+/g, ' ').trim();
        }, 400);
      }
      announced.add(el);
    }
    el.setAttribute('aria-invalid', 'true');
    linkError(el, true);
    flagged.add(el);
  } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
    el.setAttribute('aria-invalid', 'false');
    linkError(el, false);
    flagged.delete(el);
    announced.delete(el);
    if (announcedField === el) {
      clearTimeout(announceTimer);
      announcer.textContent = '';
    }
  }
};

siteForm.querySelectorAll('input, select, textarea').forEach((el) => syncAria(el));
siteForm.addEventListener('blur', (e) => syncAria(e.target, true), true);
siteForm.addEventListener('input', (e) => {
  if (e.target.hasAttribute('aria-invalid')) syncAria(e.target);
});
siteForm.addEventListener('invalid', (e) => {
  announced.add(e.target);
  syncAria(e.target);
}, true);

// Sortable table logic
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

sitesTable.addEventListener('command', (event) => {
  if (event.command === '--sort') sortBy(event.source);
});

function sortBy(button, forcedDirection = null) {
  const th = button.closest('th');
  const direction =
    forcedDirection ?? (th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending');

  for (const header of sitesTable.tHead.rows[0].cells) {
    header.removeAttribute('aria-sort');
  }
  th.setAttribute('aria-sort', direction);

  const rows = sortRows([...sitesTbody.rows], th.cellIndex, th.dataset.type, direction);
  reorderRows(rows);
  sortStatusEl.textContent = `Sorted by ${button.textContent.trim()}, ${direction}, ${rows.length} rows`;
}

function sortRows(rows, index, type, direction) {
  const factor = direction === 'ascending' ? 1 : -1;
  const val = (row) => row.cells[index].dataset.value ?? row.cells[index].textContent.trim();
  return rows.sort((a, b) =>
    factor * (type === 'number' ? Number(val(a)) - Number(val(b)) : collator.compare(val(a), val(b)))
  );
}

function reorderRows(orderedRows) {
  const apply = () => {
    for (const row of orderedRows) {
      if (typeof sitesTbody.moveBefore === 'function') {
        sitesTbody.moveBefore(row, null);
      } else {
        sitesTbody.appendChild(row);
      }
    }
  };

  if (typeof sitesTable.startViewTransition === 'function') {
    sitesTable.startViewTransition(apply);
  } else {
    apply();
  }
}

function applyCurrentSort() {
  const activeTh = sitesTable.tHead.querySelector('th[aria-sort]');
  if (!activeTh) return;
  const direction = activeTh.getAttribute('aria-sort');
  const rows = sortRows([...sitesTbody.rows], activeTh.cellIndex, activeTh.dataset.type, direction);
  for (const row of rows) sitesTbody.appendChild(row);
}

async function loadConfig() {
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (res.status === 401) {
      showLoginView('Session expired. Please sign in again.');
      return false;
    }
    if (!res.ok) return true;
    const data = await res.json();
    defaultDomain = typeof data.defaultDomain === 'string' ? data.defaultDomain.trim() : '';
  } catch {}
  return true;
}

async function loadDocker() {
  try {
    const res = await fetch('/api/docker', { cache: 'no-store' });
    if (res.status === 401) {
      showLoginView('Session expired. Please sign in again.');
      return false;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    dockerState = {
      available: Boolean(data.available),
      error: data.error || null,
    };
    dockerContainers = Array.isArray(data.containers) ? data.containers : [];
  } catch {
    dockerState = { available: false, error: 'Unavailable' };
    dockerContainers = [];
  }

  if (dockerState.available) {
    dockerStatusBadge.textContent = String(dockerContainers.length);
    dockerStatusBadge.classList.add('is-online');
    refreshDockerBtn.title = `Docker connected (${dockerContainers.length} container(s) with published ports)`;
  } else {
    dockerStatusBadge.textContent = 'off';
    dockerStatusBadge.classList.remove('is-online');
    refreshDockerBtn.title = dockerState.error || 'Docker unavailable';
  }
  return true;
}

function getCombinedEntries() {
  return [...sites, ...dockerContainers];
}

// Rendering
function renderOverview() {
  const combined = getCombinedEntries();
  const nextPort = findNextAvailablePort(combined, basePort);
  if (nextPort !== null) {
    nextPortValueEl.textContent = String(nextPort);
    nextPortNoteEl.textContent =
      nextPort === basePort
        ? `Port ${basePort} is free`
        : `Skipped occupied ports from ${basePort}`;
    copyNextPortBtn.disabled = false;
    deployNextPortBtn.disabled = false;
    deployNextPortBtn.textContent = `Deploy on :${nextPort}`;
    deployNextPortBtn.dataset.port = String(nextPort);
  } else {
    nextPortValueEl.textContent = 'None';
    nextPortNoteEl.textContent = `No free ports from ${basePort} to 65535`;
    copyNextPortBtn.disabled = true;
    deployNextPortBtn.disabled = true;
  }

  basePortInput.value = String(basePort);
  for (const btn of presetButtons) {
    btn.classList.toggle('is-active', Number(btn.dataset.basePort) === basePort);
  }

  const usedMap = getUsedPortsMap(combined);
  const sortedPorts = [...usedMap.keys()].sort((a, b) => a - b);

  statSitesCountEl.textContent = String(combined.length);
  statPortsCountEl.textContent = String(sortedPorts.length);
  clearPortFilterBtn.hidden = activePortFilter === null;

  usedPortsStripEl.replaceChildren();
  if (sortedPorts.length === 0) {
    const span = document.createElement('span');
    span.className = 'muted-text';
    span.textContent = 'No ports assigned yet.';
    usedPortsStripEl.appendChild(span);
    return;
  }

  for (const port of sortedPorts) {
    const owners = usedMap.get(port);
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'port-pill';
    if (activePortFilter === port) pill.classList.add('is-selected');
    if (owners.length > 1) pill.classList.add('is-conflict');
    else if (owners.some((s) => s.source === 'docker')) pill.classList.add('is-docker');
    pill.textContent = `:${port}`;
    pill.title = owners.map((s) => (s.source === 'docker' ? `${s.name} (Docker)` : s.name)).join(', ');
    pill.addEventListener('click', () => {
      activePortFilter = activePortFilter === port ? null : port;
      renderAll();
    });
    usedPortsStripEl.appendChild(pill);
  }
}

function getAllTags() {
  const seen = new Map();
  for (const site of sites) {
    for (const tag of parseTags(site.tags || [])) {
      const key = tag.toLowerCase();
      if (!seen.has(key)) seen.set(key, tag);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

function renderTagFilter() {
  const previous = tagFilter.value;
  const tags = getAllTags();
  tagFilter.replaceChildren();

  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = 'All tags';
  tagFilter.appendChild(allOpt);

  for (const tag of tags) {
    const opt = document.createElement('option');
    opt.value = tag.toLowerCase();
    opt.textContent = tag;
    tagFilter.appendChild(opt);
  }

  if (previous !== 'all' && tags.some((t) => t.toLowerCase() === previous)) {
    tagFilter.value = previous;
  } else {
    tagFilter.value = 'all';
  }
}

function getFilteredSites() {
  const query = searchInput.value.trim().toLowerCase();
  const status = statusFilter.value;
  const source = sourceFilter.value;
  const tag = tagFilter.value;

  return getCombinedEntries().filter((site) => {
    const entrySource = site.source === 'docker' ? 'docker' : 'manual';
    if (source !== 'all' && entrySource !== source) return false;
    if (status !== 'all' && (site.status || 'running') !== status) return false;
    if (tag !== 'all') {
      const siteTags = parseTags(site.tags || []).map((t) => t.toLowerCase());
      if (!siteTags.includes(tag)) return false;
    }
    if (activePortFilter !== null && !getSitePorts(site).includes(activePortFilter)) {
      return false;
    }
    if (!query) return true;

    const haystack = [
      site.name,
      site.url,
      site.host,
      site.notes,
      site.status,
      ...parseTags(site.tags || []),
      ...getSitePorts(site).map(String),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    return haystack.includes(query);
  });
}

function updateBulkControls(visibleSavedSites = []) {
  const validIds = new Set(sites.map((s) => s.id));
  for (const id of [...selectedIds]) {
    if (!validIds.has(id)) selectedIds.delete(id);
  }

  bulkBar.hidden = sites.length === 0;
  selectedCountEl.textContent = `${selectedIds.size} selected`;
  deleteSelectedBtn.hidden = selectedIds.size === 0;
  deleteAllBtn.disabled = sites.length === 0;

  if (visibleSavedSites.length === 0) {
    selectAllCheckbox.checked = false;
    selectAllCheckbox.indeterminate = false;
    selectAllCheckbox.disabled = true;
    return;
  }

  selectAllCheckbox.disabled = false;
  const selectedVisible = visibleSavedSites.filter((s) => selectedIds.has(s.id)).length;
  selectAllCheckbox.checked = selectedVisible === visibleSavedSites.length;
  selectAllCheckbox.indeterminate = selectedVisible > 0 && selectedVisible < visibleSavedSites.length;
}

function renderTable() {
  const combined = getCombinedEntries();
  const usedMap = getUsedPortsMap(combined);
  const filtered = getFilteredSites();
  const visibleSaved = filtered.filter((s) => s.source !== 'docker');

  sitesTbody.replaceChildren();
  updateBulkControls(visibleSaved);

  if (combined.length === 0) {
    emptyState.hidden = false;
    noResultsState.hidden = true;
    tableWrapper.hidden = true;
    return;
  }

  emptyState.hidden = true;

  if (filtered.length === 0) {
    noResultsState.hidden = false;
    tableWrapper.hidden = true;
    return;
  }

  noResultsState.hidden = true;
  tableWrapper.hidden = false;

  for (const site of filtered) {
    const tr = document.createElement('tr');
    tr.dataset.id = site.id;
    if (activePortFilter !== null) tr.classList.add('is-highlighted');

    // Select cell
    const selectTd = document.createElement('td');
    selectTd.className = 'select-col';
    if (site.source !== 'docker') {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'row-checkbox';
      cb.checked = selectedIds.has(site.id);
      cb.setAttribute('aria-label', `Select ${site.name || 'website'}`);
      cb.addEventListener('change', () => {
        if (cb.checked) selectedIds.add(site.id);
        else selectedIds.delete(site.id);
        updateBulkControls(visibleSaved);
      });
      selectTd.appendChild(cb);
    }

    // Website cell
    const nameTd = document.createElement('td');
    nameTd.className = 'site-name-cell';
    nameTd.dataset.value = site.name || '';
    const nameRow = document.createElement('div');
    nameRow.className = 'site-name-row';
    const nameText = document.createElement('span');
    nameText.textContent = site.name || 'Untitled';
    nameRow.appendChild(nameText);

    if (site.source === 'docker') {
      const badge = document.createElement('span');
      badge.className = 'source-badge-docker';
      badge.textContent = 'Docker';
      nameRow.appendChild(badge);
    }
    nameTd.appendChild(nameRow);

    const effectiveHost = site.host || defaultDomain;
    const hostUrl = buildHostUrl(effectiveHost, site.port, defaultDomain);
    const redirectUrl = site.url || hostUrl;

    if (redirectUrl) {
      const link = document.createElement('a');
      link.className = 'site-url-link';
      link.href = redirectUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = redirectUrl;
      nameTd.appendChild(link);
    }

    const siteTags = parseTags(site.tags || []);
    if (siteTags.length > 0) {
      const tagList = document.createElement('div');
      tagList.className = 'tag-list';
      for (const t of siteTags) {
        const tagBtn = document.createElement('button');
        tagBtn.type = 'button';
        tagBtn.className = 'tag-chip';
        if (tagFilter.value === t.toLowerCase()) tagBtn.classList.add('is-active');
        tagBtn.textContent = t;
        tagBtn.title = `Filter by tag: ${t}`;
        tagBtn.addEventListener('click', () => {
          tagFilter.value = tagFilter.value === t.toLowerCase() ? 'all' : t.toLowerCase();
          renderTable();
        });
        tagList.appendChild(tagBtn);
      }
      nameTd.appendChild(tagList);
    }

    if (site.notes) {
      const notes = document.createElement('span');
      notes.className = 'site-notes-preview';
      notes.textContent = site.notes;
      notes.title = site.notes;
      nameTd.appendChild(notes);
    }

    // Ports cell
    const portTd = document.createElement('td');
    portTd.className = 'ports-cell';
    portTd.dataset.value = String(site.port ?? 0);

    const primaryBadge = document.createElement('span');
    primaryBadge.className = 'port-badge';
    if ((usedMap.get(Number(site.port))?.length || 0) > 1) {
      primaryBadge.classList.add('conflict');
      primaryBadge.title = 'Port shared by multiple websites';
    }
    primaryBadge.textContent = `:${site.port}`;
    portTd.appendChild(primaryBadge);

    if (Array.isArray(site.extraPorts)) {
      for (const extra of site.extraPorts) {
        const extraBadge = document.createElement('span');
        extraBadge.className = 'port-badge extra';
        if ((usedMap.get(Number(extra))?.length || 0) > 1) {
          extraBadge.classList.add('conflict');
          extraBadge.title = 'Port shared by multiple websites';
        }
        extraBadge.textContent = `:${extra}`;
        portTd.appendChild(extraBadge);
      }
    }

    // Status cell
    const statusTd = document.createElement('td');
    const st = site.status || 'running';
    statusTd.dataset.value = st;
    const statusBadge = document.createElement('span');
    statusBadge.className = `status-badge status-${st}`;
    statusBadge.textContent = st;
    statusTd.appendChild(statusBadge);

    // Host cell
    const hostTd = document.createElement('td');
    hostTd.dataset.value = effectiveHost || '';
    if (hostUrl) {
      const hostLink = document.createElement('a');
      hostLink.className = 'host-link';
      hostLink.href = hostUrl;
      hostLink.target = '_blank';
      hostLink.rel = 'noopener noreferrer';
      hostLink.title = hostUrl;
      if (effectiveHost.startsWith('docker') || /:\d+$/.test(effectiveHost.trim())) {
        hostLink.textContent = effectiveHost;
      } else {
        hostLink.textContent = `${effectiveHost}:${site.port}`;
      }
      hostTd.appendChild(hostLink);
    } else {
      hostTd.textContent = effectiveHost || '—';
    }

    // Actions cell
    const actionsTd = document.createElement('td');
    actionsTd.className = 'actions-cell';
    const actionsWrap = document.createElement('div');
    actionsWrap.className = 'row-actions';

    if (site.source === 'docker') {
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'btn btn-secondary btn-sm';
      saveBtn.textContent = 'Save';
      saveBtn.title = 'Save this Docker container to your tracked websites list';
      saveBtn.addEventListener('click', () => openSaveFromDockerDialog(site));
      actionsWrap.appendChild(saveBtn);
    } else {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-secondary btn-sm';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => openEditDialog(site));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-ghost btn-sm';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', () => openDeleteDialog(site));

      actionsWrap.append(editBtn, delBtn);
    }
    actionsTd.appendChild(actionsWrap);

    tr.append(selectTd, nameTd, portTd, statusTd, hostTd, actionsTd);
    sitesTbody.appendChild(tr);
  }

  applyCurrentSort();
}

function renderAll() {
  renderTagFilter();
  renderOverview();
  renderTable();
}

// Modal helpers
function resetFormValidation() {
  siteForm.reset();
  for (const el of siteForm.querySelectorAll('input, select, textarea')) {
    el.setCustomValidity('');
    el.classList.remove('user-invalid-fallback');
    syncAria(el);
  }
  portConflictWarning.hidden = true;
  portConflictWarning.textContent = '';
}

function updateConflictWarning() {
  const portsToCheck = [];
  if (isValidPort(sitePortInput.value)) {
    portsToCheck.push(Number(sitePortInput.value));
  }
  const extra = parseAdditionalPorts(siteExtraPortsInput.value);
  portsToCheck.push(...extra.ports);

  const conflicts = findPortConflicts(getCombinedEntries(), portsToCheck, editingId);
  if (conflicts.length === 0) {
    portConflictWarning.hidden = true;
    portConflictWarning.textContent = '';
    return;
  }

  const details = conflicts
    .map((c) => `:${c.port} (used by ${c.sites.map((s) => s.name).join(', ')})`)
    .join('; ');
  portConflictWarning.textContent = `Port conflict detected: ${details}. You can still save if this is on a different host.`;
  portConflictWarning.hidden = false;
}

function renderTagSuggestions() {
  const allTags = getAllTags();
  existingTagsSuggestionsEl.replaceChildren();
  if (allTags.length === 0) {
    existingTagsSuggestionsEl.hidden = true;
    return;
  }

  existingTagsSuggestionsEl.hidden = false;
  const activeLower = new Set(parseTags(siteTagsInput.value).map((t) => t.toLowerCase()));

  for (const tag of allTags) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'tag-suggestion-chip';
    if (activeLower.has(tag.toLowerCase())) chip.classList.add('is-selected');
    chip.textContent = `+ ${tag}`;
    chip.addEventListener('click', () => {
      const current = parseTags(siteTagsInput.value);
      const idx = current.findIndex((t) => t.toLowerCase() === tag.toLowerCase());
      if (idx >= 0) current.splice(idx, 1);
      else current.push(tag);
      siteTagsInput.value = current.join(', ');
      renderTagSuggestions();
    });
    existingTagsSuggestionsEl.appendChild(chip);
  }
}

function applyDefaultDomainAndUrl(prefillPort = null) {
  editingId = null;
  editingHost = defaultDomain;
  urlAutoManaged = false;
  resetFormValidation();
  siteDialogTitle.textContent = 'Add Website';
  const suggested = prefillPort ?? findNextAvailablePort(getCombinedEntries(), basePort);
  if (suggested !== null) {
    sitePortInput.value = String(suggested);
  }
  renderTagSuggestions();
  updateConflictWarning();
}

function openAddDialog(prefillPort = null) {
  applyDefaultDomainAndUrl(prefillPort);
  if (!siteDialog.open) siteDialog.showModal();
}

function openSaveFromDockerDialog(container) {
  editingId = null;
  editingHost = defaultDomain || container.host || 'docker';
  urlAutoManaged = false;
  resetFormValidation();
  siteDialogTitle.textContent = 'Save Docker Container as Website';
  siteNameInput.value = container.name || '';
  sitePortInput.value = String(container.port ?? '');
  siteExtraPortsInput.value = Array.isArray(container.extraPorts) ? container.extraPorts.join(', ') : '';
  siteUrlInput.value = '';
  siteStatusSelect.value = container.status || 'running';
  siteTagsInput.value = 'docker';
  siteNotesInput.value = container.notes || '';
  renderTagSuggestions();
  updateConflictWarning();
  siteDialog.showModal();
}

function openEditDialog(site) {
  editingId = site.id;
  editingHost = site.host || defaultDomain;
  urlAutoManaged = false;
  resetFormValidation();
  siteDialogTitle.textContent = 'Edit Website';
  siteNameInput.value = site.name || '';
  sitePortInput.value = String(site.port ?? '');
  siteExtraPortsInput.value = Array.isArray(site.extraPorts) ? site.extraPorts.join(', ') : '';
  siteUrlInput.value = site.url || '';
  siteStatusSelect.value = site.status || 'running';
  siteTagsInput.value = parseTags(site.tags || []).join(', ');
  siteNotesInput.value = site.notes || '';
  renderTagSuggestions();
  updateConflictWarning();
  siteDialog.showModal();
}

function openDeleteDialog(site) {
  deleteMode = 'single';
  pendingDeleteId = site.id;
  deleteDialogMessage.textContent = `Remove "${site.name}" (port ${site.port}) from your tracker?`;
  deleteDialog.showModal();
}

function openDeleteSelectedDialog() {
  if (selectedIds.size === 0) return;
  deleteMode = 'selected';
  pendingDeleteId = null;
  deleteDialogMessage.textContent = `Remove ${selectedIds.size} selected website(s) from your tracker?`;
  deleteDialog.showModal();
}

function openDeleteAllDialog() {
  if (sites.length === 0) return;
  deleteMode = 'all';
  pendingDeleteId = null;
  deleteDialogMessage.textContent = `Remove all ${sites.length} saved website(s) from your tracker? This cannot be undone.`;
  deleteDialog.showModal();
}

// Event bindings
document.getElementById('add-site-btn').addEventListener('click', () => {
  applyDefaultDomainAndUrl();
});

document.getElementById('empty-add-btn').addEventListener('click', () => {
  applyDefaultDomainAndUrl();
});

deployNextPortBtn.addEventListener('click', () => {
  const port = Number(deployNextPortBtn.dataset.port);
  openAddDialog(isValidPort(port) ? port : null);
});

copyNextPortBtn.addEventListener('click', async () => {
  const portText = nextPortValueEl.textContent.trim();
  if (!isValidPort(portText)) return;
  try {
    await navigator.clipboard.writeText(portText);
    const prev = copyNextPortBtn.textContent;
    copyNextPortBtn.textContent = 'Copied!';
    setTimeout(() => {
      copyNextPortBtn.textContent = prev;
    }, 1400);
  } catch {}
});

for (const btn of presetButtons) {
  btn.addEventListener('click', () => {
    basePort = Number(btn.dataset.basePort);
    saveBasePort(basePort);
    renderOverview();
  });
}

basePortInput.addEventListener('input', () => {
  if (isValidPort(basePortInput.value)) {
    basePort = Number(basePortInput.value);
    saveBasePort(basePort);
    renderOverview();
  }
});

clearPortFilterBtn.addEventListener('click', () => {
  activePortFilter = null;
  renderAll();
});

searchInput.addEventListener('input', () => renderTable());
sourceFilter.addEventListener('change', () => renderTable());
tagFilter.addEventListener('change', () => renderTable());
statusFilter.addEventListener('change', () => renderTable());

selectAllCheckbox.addEventListener('change', () => {
  const visibleSaved = getFilteredSites().filter((s) => s.source !== 'docker');
  for (const s of visibleSaved) {
    if (selectAllCheckbox.checked) selectedIds.add(s.id);
    else selectedIds.delete(s.id);
  }
  renderTable();
});

deleteSelectedBtn.addEventListener('click', openDeleteSelectedDialog);
deleteAllBtn.addEventListener('click', openDeleteAllDialog);
siteTagsInput.addEventListener('input', renderTagSuggestions);

refreshDockerBtn.addEventListener('click', async () => {
  refreshDockerBtn.disabled = true;
  await loadDocker();
  renderAll();
  refreshDockerBtn.disabled = false;
});

document.getElementById('reset-filters-btn').addEventListener('click', () => {
  searchInput.value = '';
  sourceFilter.value = 'all';
  tagFilter.value = 'all';
  statusFilter.value = 'all';
  activePortFilter = null;
  renderAll();
});

document.getElementById('load-sample-btn').addEventListener('click', async () => {
  sites = SAMPLE_SITES.map((s) => ({ ...s, id: crypto.randomUUID() }));
  await persistSites();
  renderAll();
});

fillNextPortBtn.addEventListener('click', () => {
  const next = findNextAvailablePort(getCombinedEntries(), basePort);
  if (next !== null) {
    sitePortInput.value = String(next);
    sitePortInput.setCustomValidity('');
    syncAria(sitePortInput);
    updateConflictWarning();
  }
});

sitePortInput.addEventListener('input', updateConflictWarning);
siteExtraPortsInput.addEventListener('input', () => {
  const parsed = parseAdditionalPorts(siteExtraPortsInput.value);
  if (parsed.invalid.length > 0) {
    siteExtraPortsInput.setCustomValidity('Invalid port numbers');
  } else {
    siteExtraPortsInput.setCustomValidity('');
  }
  syncAria(siteExtraPortsInput);
  updateConflictWarning();
});

siteForm.addEventListener('submit', async (event) => {
  event.preventDefault();

  const parsedExtra = parseAdditionalPorts(siteExtraPortsInput.value);
  if (parsedExtra.invalid.length > 0) {
    siteExtraPortsInput.setCustomValidity('Invalid port numbers');
    siteExtraPortsInput.classList.add('user-invalid-fallback');
  } else {
    siteExtraPortsInput.setCustomValidity('');
    siteExtraPortsInput.classList.remove('user-invalid-fallback');
  }

  if (!siteForm.checkValidity()) {
    for (const el of siteForm.querySelectorAll('input, select, textarea')) {
      syncAria(el);
    }
    const firstInvalid = siteForm.querySelector(':invalid');
    firstInvalid?.focus();
    return;
  }

  const primaryPort = Number(sitePortInput.value);
  const extraPorts = parsedExtra.ports.filter((p) => p !== primaryPort);

  const entry = {
    id: editingId ?? crypto.randomUUID(),
    name: siteNameInput.value.trim(),
    port: primaryPort,
    extraPorts,
    url: siteUrlInput.value.trim(),
    status: siteStatusSelect.value,
    host: editingId ? (editingHost || defaultDomain) : defaultDomain,
    tags: parseTags(siteTagsInput.value),
    notes: siteNotesInput.value.trim(),
  };

  if (editingId) {
    const idx = sites.findIndex((s) => s.id === editingId);
    if (idx >= 0) sites[idx] = entry;
  } else {
    sites.push(entry);
  }

  await persistSites();
  siteDialog.close();
  renderAll();
});

siteDialog.addEventListener('close', () => {
  siteDialog.returnValue = '';
});

deleteDialog.addEventListener('close', async () => {
  const action = deleteDialog.returnValue;
  deleteDialog.returnValue = '';
  const mode = deleteMode;
  deleteMode = null;

  if (action === 'delete') {
    if (mode === 'single' && pendingDeleteId) {
      sites = sites.filter((s) => s.id !== pendingDeleteId);
      selectedIds.delete(pendingDeleteId);
    } else if (mode === 'selected') {
      sites = sites.filter((s) => !selectedIds.has(s.id));
      selectedIds.clear();
    } else if (mode === 'all') {
      sites = [];
      selectedIds.clear();
    }
    pendingDeleteId = null;
    await persistSites();
    renderAll();
  } else {
    pendingDeleteId = null;
  }
});

// Export / Import JSON
exportBtn.addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(sites, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `portbook-sites-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

importBtn.addEventListener('click', () => importFileInput.click());

importFileInput.addEventListener('change', async () => {
  const file = importFileInput.files?.[0];
  importFileInput.value = '';
  if (!file) return;

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) throw new Error('Expected a JSON array');
    sites = parsed
      .filter((item) => item && typeof item.name === 'string' && isValidPort(item.port))
      .map((item) => ({
        id: item.id || crypto.randomUUID(),
        name: item.name.trim(),
        port: Number(item.port),
        extraPorts: Array.isArray(item.extraPorts)
          ? item.extraPorts.filter((p) => isValidPort(p)).map(Number)
          : [],
        url: typeof item.url === 'string' ? item.url.trim() : '',
        status: ['running', 'stopped', 'planned'].includes(item.status) ? item.status : 'running',
        host: typeof item.host === 'string' ? item.host.trim() : '',
        tags: parseTags(item.tags || []),
        notes: typeof item.notes === 'string' ? item.notes.trim() : '',
      }));
    await persistSites();
    renderAll();
  } catch (err) {
    sortStatusEl.textContent = `Import failed: ${err.message}`;
  }
});

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginErrorEl.hidden = true;
  const password = loginPasswordInput.value;

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      loginErrorEl.textContent = data.error || 'Sign in failed';
      loginErrorEl.hidden = false;
      loginPasswordInput.select();
      return;
    }
    loginPasswordInput.value = '';
    showAppView(true);
    const [okSites] = await Promise.all([loadSites(), loadDocker(), loadConfig()]);
    if (okSites) renderAll();
  } catch {
    loginErrorEl.textContent = 'Unable to reach server.';
    loginErrorEl.hidden = false;
  }
});

logoutBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
  } catch {}
  sites = [];
  dockerContainers = [];
  showLoginView();
});

// Boot
async function boot() {
  try {
    const res = await fetch('/api/auth/status', { cache: 'no-store' });
    if (res.ok) {
      const status = await res.json();
      if (status.authEnabled && !status.authenticated) {
        showLoginView();
        return;
      }
      showAppView(Boolean(status.authEnabled));
      const [okSites] = await Promise.all([loadSites(), loadDocker(), loadConfig()]);
      if (okSites) renderAll();
      return;
    }
  } catch {}

  showAppView(false);
  await Promise.all([loadSites(), loadDocker(), loadConfig()]);
  renderAll();
}

await boot();
