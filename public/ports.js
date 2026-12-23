export const MIN_PORT = 1;
export const MAX_PORT = 65535;

/**
 * Checks whether a value is a valid TCP/UDP port integer (1..65535).
 */
export function isValidPort(value) {
  if (typeof value === 'string') {
    if (!/^\d+$/.test(value.trim())) return false;
    value = Number(value.trim());
  }
  return Number.isInteger(value) && value >= MIN_PORT && value <= MAX_PORT;
}

/**
 * Parses a comma- or whitespace-separated list of additional ports.
 * Returns deduplicated valid ports and any invalid tokens.
 */
export function parseAdditionalPorts(raw) {
  if (!raw || !String(raw).trim()) {
    return { ports: [], invalid: [] };
  }

  const tokens = String(raw)
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const seen = new Set();
  const ports = [];
  const invalid = [];

  for (const token of tokens) {
    if (isValidPort(token)) {
      const num = Number(token);
      if (!seen.has(num)) {
        seen.add(num);
        ports.push(num);
      }
    } else {
      invalid.push(token);
    }
  }

  return { ports, invalid };
}

/**
 * Returns a sorted, deduplicated list of all valid ports belonging to a site.
 */
export function getSitePorts(site) {
  const set = new Set();
  if (site && isValidPort(site.port)) {
    set.add(Number(site.port));
  }
  if (site && Array.isArray(site.extraPorts)) {
    for (const p of site.extraPorts) {
      if (isValidPort(p)) set.add(Number(p));
    }
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Builds a Map<number, Array<site>> of every occupied port to the site(s) using it.
 */
export function getUsedPortsMap(sites, excludeId = null) {
  const map = new Map();
  for (const site of sites) {
    if (excludeId && site.id === excludeId) continue;
    for (const port of getSitePorts(site)) {
      let list = map.get(port);
      if (!list) {
        list = [];
        map.set(port, list);
      }
      list.push(site);
    }
  }
  return map;
}

/**
 * Finds the lowest unoccupied port >= startPort (clamped to MIN_PORT..MAX_PORT).
 * Returns null if every port up to MAX_PORT is occupied.
 */
export function findNextAvailablePort(sites, startPort = 3000) {
  const used = getUsedPortsMap(sites);
  const start = isValidPort(startPort) ? Number(startPort) : MIN_PORT;
  for (let port = start; port <= MAX_PORT; port++) {
    if (!used.has(port)) return port;
  }
  return null;
}

/**
 * Finds any ports in the given list that are already occupied by other sites.
 */
export function findPortConflicts(sites, ports, excludeId = null) {
  const used = getUsedPortsMap(sites, excludeId);
  const conflicts = [];
  const checked = new Set();

  for (const rawPort of ports) {
    if (!isValidPort(rawPort)) continue;
    const port = Number(rawPort);
    if (checked.has(port)) continue;
    checked.add(port);
    const occupying = used.get(port);
    if (occupying && occupying.length > 0) {
      conflicts.push({ port, sites: occupying });
    }
  }

  return conflicts;
}

/**
 * Builds a clickable HTTP/HTTPS URL from a host and port.
 * Resolves `docker` / `docker (<project>)` hosts to `defaultDomain` (or `localhost`).
 */
export function buildHostUrl(host, port, defaultDomain = '') {
  if (!host || typeof host !== 'string' || !isValidPort(port)) return null;

  let target = host.trim();
  if (!target) return null;

  if (target === 'docker' || target.startsWith('docker (')) {
    target = (defaultDomain && String(defaultDomain).trim()) || 'localhost';
  }

  if (/\s/.test(target)) return null;

  if (/^https?:\/\//i.test(target)) {
    try {
      const url = new URL(target);
      if (!url.port) url.port = String(port);
      return url.toString().replace(/\/+$/, '');
    } catch {
      return null;
    }
  }

  target = target.replace(/\/+$/, '');
  if (/:\d+$/.test(target)) {
    return `http://${target}`;
  }
  return `http://${target}:${port}`;
}

/**
 * Parses a comma-separated string or array of tags into a deduplicated list.
 */
export function parseTags(raw) {
  const items = Array.isArray(raw)
    ? raw.map((t) => (typeof t === 'string' ? t : ''))
    : typeof raw === 'string'
      ? raw.split(',')
      : [];

  const seen = new Set();
  const tags = [];

  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(trimmed);
  }

  return tags;
}
