import { execFile } from 'node:child_process';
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

    const notesParts = [item.Image, item.Status, mappingSummary].filter(Boolean);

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
      image: item.Image || '',
      dockerStatus: item.Status || '',
      mappings,
    });
  }

  return containers;
}

/**
 * Queries running Docker containers and their published host ports.
 * Never throws; returns `{ available: false, containers: [], error }` if Docker is unavailable.
 */
export async function getDockerContainers({ execFileFn = execFileAsync } = {}) {
  const fetchedAt = new Date().toISOString();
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
  } catch (err) {
    const reason =
      err?.code === 'ENOENT'
        ? 'Docker CLI not found'
        : err?.stderr?.trim() || err?.message || 'Docker daemon unavailable';
    return {
      available: false,
      containers: [],
      error: reason,
      fetchedAt,
    };
  }
}
