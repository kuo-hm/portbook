import { execFile } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MAX_RANGE_EXPANSION = 100;

/**
 * Parses a Docker `Ports` string (from `docker ps --format '{{json .}}'`)
 * into sorted, deduplicated host-published ports and detailed mappings.
 * Exposed-only container ports (without `->`) are ignored.
 */
export function parseDockerPorts(portsString) {
  if (!portsString || typeof portsString !== 'string') {
    return { hostPorts: [], mappings: [] };
  }

  const hostPortSet = new Set();
  const mappingSeen = new Set();
  const mappings = [];

  for (const rawSegment of portsString.split(',')) {
    const segment = rawSegment.trim();
    if (!segment.includes('->')) continue;

    const arrowIdx = segment.indexOf('->');
    const hostSide = segment.slice(0, arrowIdx).trim();
    const containerSide = segment.slice(arrowIdx + 2).trim();

    // Extract hostIp and hostPort/range (handles IPv4 `0.0.0.0:8080`, IPv6 `[::]:8080-8081`, or bare `8080`)
    const lastColon = hostSide.lastIndexOf(':');
    const hostIp = lastColon >= 0 ? hostSide.slice(0, lastColon) : '0.0.0.0';
    const hostPortExpr = lastColon >= 0 ? hostSide.slice(lastColon + 1) : hostSide;

    const [containerPortExpr, protocol = 'tcp'] = containerSide.split('/');

    const rangeMatch = hostPortExpr.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start >= 1 && end >= start && end <= 65535) {
        const count = Math.min(end - start + 1, MAX_RANGE_EXPANSION);
        const cRangeMatch = containerPortExpr.match(/^(\d+)-(\d+)$/);
        const cStart = cRangeMatch ? Number(cRangeMatch[1]) : null;

        for (let i = 0; i < count; i++) {
          const hp = start + i;
          const cp = cStart !== null ? String(cStart + i) : containerPortExpr;
          hostPortSet.add(hp);
          const key = `${hp}->${cp}/${protocol}`;
          if (!mappingSeen.has(key)) {
            mappingSeen.add(key);
            mappings.push({ hostPort: hp, containerPort: cp, protocol, hostIp });
          }
        }
      }
      continue;
    }

    if (/^\d+$/.test(hostPortExpr)) {
      const hp = Number(hostPortExpr);
      if (hp >= 1 && hp <= 65535) {
        hostPortSet.add(hp);
        const key = `${hp}->${containerPortExpr}/${protocol}`;
        if (!mappingSeen.has(key)) {
          mappingSeen.add(key);
          mappings.push({ hostPort: hp, containerPort: containerPortExpr, protocol, hostIp });
        }
      }
    }
  }

  return {
    hostPorts: [...hostPortSet].sort((a, b) => a - b),
    mappings,
  };
}

function extractComposeProject(labelsString) {
  if (!labelsString || typeof labelsString !== 'string') return '';
  for (const part of labelsString.split(',')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === 'com.docker.compose.project') {
      return part.slice(idx + 1).trim();
    }
  }
  return '';
}

function formatImageName(image) {
  if (!image || typeof image !== 'string') return '';
  return image.startsWith('sha256:') ? image.slice(7, 19) : image;
}

/**
 * Parses newline-delimited JSON output from `docker ps --format '{{json .}}'`
 * into normalized site-compatible entries for containers with published host ports.
 */
export function parseDockerPsOutput(stdout) {
  if (!stdout || typeof stdout !== 'string') return [];

  const containers = [];
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let item;
    try {
      item = JSON.parse(trimmed);
    } catch {
      continue;
    }

    const { hostPorts, mappings } = parseDockerPorts(item.Ports || '');
    if (hostPorts.length === 0) continue;

    const project = extractComposeProject(item.Labels);
    const host = project ? `docker (${project})` : 'docker';
    const mappingSummary = mappings
      .map((m) => `${m.hostPort}->${m.containerPort}/${m.protocol}`)
      .join(', ');

    const image = formatImageName(item.Image || '');
    const notesParts = [image, item.Status, mappingSummary].filter(Boolean);

    containers.push({
      id: `docker:${item.ID}`,
      source: 'docker',
      name: item.Names || item.ID,
      port: hostPorts[0],
      extraPorts: hostPorts.slice(1),
      status: item.State === 'running' ? 'running' : 'stopped',
      host,
      url: `http://localhost:${hostPorts[0]}`,
      notes: notesParts.join(' · '),
      image,
      dockerStatus: item.Status || '',
      mappings,
    });
  }

  return containers;
}

/**
 * Parses the JSON array returned by Docker Engine API `GET /containers/json`
 * into the same normalized site-compatible entries.
 */
export function parseDockerApiContainers(items) {
  if (!Array.isArray(items)) return [];

  const containers = [];
  for (const item of items) {
    if (!item || !Array.isArray(item.Ports)) continue;

    const hostPortSet = new Set();
    const mappingSeen = new Set();
    const mappings = [];

    for (const p of item.Ports) {
      const hp = Number(p?.PublicPort);
      if (!Number.isInteger(hp) || hp < 1 || hp > 65535) continue;

      const cp = String(p.PrivatePort ?? '');
      const protocol = p.Type || 'tcp';
      const hostIp = p.IP || '0.0.0.0';

      hostPortSet.add(hp);
      const key = `${hp}->${cp}/${protocol}`;
      if (!mappingSeen.has(key)) {
        mappingSeen.add(key);
        mappings.push({ hostPort: hp, containerPort: cp, protocol, hostIp });
      }
    }

    const hostPorts = [...hostPortSet].sort((a, b) => a - b);
    if (hostPorts.length === 0) continue;

    const shortId = typeof item.Id === 'string' ? item.Id.slice(0, 12) : '';
    const rawName = Array.isArray(item.Names) && item.Names[0] ? item.Names[0] : shortId;
    const name = rawName.replace(/^\/+/, '');
    const project = item.Labels?.['com.docker.compose.project'] || '';
    const host = project ? `docker (${project})` : 'docker';
    const image = formatImageName(item.Image || '');
    const mappingSummary = mappings
      .map((m) => `${m.hostPort}->${m.containerPort}/${m.protocol}`)
      .join(', ');
    const notesParts = [image, item.Status, mappingSummary].filter(Boolean);

    containers.push({
      id: `docker:${shortId}`,
      source: 'docker',
      name,
      port: hostPorts[0],
      extraPorts: hostPorts.slice(1),
      status: item.State === 'running' ? 'running' : 'stopped',
      host,
      url: `http://localhost:${hostPorts[0]}`,
      notes: notesParts.join(' · '),
      image,
      dockerStatus: item.Status || '',
      mappings,
    });
  }

  return containers;
}

/**
 * Queries Docker Engine directly over its Unix socket without requiring the `docker` CLI.
 */
export function queryDockerSocket(socketPath = '/var/run/docker.sock', timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ socketPath, path: '/containers/json', timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`Docker socket HTTP ${res.statusCode}`));
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(parseDockerApiContainers(parsed));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Docker socket request timed out'));
    });
    req.on('error', reject);
  });
}

/**
 * Queries running Docker containers and their published host ports.
 * Tries the Docker Engine Unix socket first (works in Nixpacks/Docker without CLI),
 * then falls back to `docker ps`. Never throws.
 */
export async function getDockerContainers({
  socketPath = process.env.DOCKER_SOCKET || '/var/run/docker.sock',
  querySocketFn = queryDockerSocket,
  execFileFn = execFileAsync,
} = {}) {
  const fetchedAt = new Date().toISOString();

  try {
    const containers = await querySocketFn(socketPath);
    return {
      available: true,
      containers,
      error: null,
      fetchedAt,
    };
  } catch (socketErr) {
    try {
      const { stdout } = await execFileFn('docker', ['ps', '--format', '{{json .}}'], {
        timeout: 5000,
      });
      const containers = parseDockerPsOutput(stdout);
      return {
        available: true,
        containers,
        error: null,
        fetchedAt,
      };
    } catch (cliErr) {
      const reason =
        cliErr?.code === 'ENOENT'
          ? `Docker socket (${socketPath}) not accessible and Docker CLI not found`
          : cliErr?.stderr?.trim() || socketErr?.message || cliErr?.message || 'Docker daemon unavailable';
      return {
        available: false,
        containers: [],
        error: reason,
        fetchedAt,
      };
    }
  }
}
