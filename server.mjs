import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDockerContainers } from './docker.mjs';
import { loadEnvFile, createAuthManager } from './auth.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_DATA_FILE = path.join(__dirname, 'data', 'sites.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readSites(dataFile) {
  try {
    const raw = await fs.readFile(dataFile, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function writeSites(dataFile, sites) {
  const dir = path.dirname(dataFile);
  await fs.mkdir(dir, { recursive: true });
  const tmpFile = `${dataFile}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpFile, JSON.stringify(sites, null, 2) + '\n', 'utf8');
  await fs.rename(tmpFile, dataFile);
}

function readRequestBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function serveStatic(res, reqPath) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  try {
    const stat = await fs.stat(resolved);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.readFile(resolved);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch (err) {
    if (err.code === 'ENOENT') {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }
    sendJson(res, 500, { error: 'Internal server error' });
  }
}

export function createServer(dataFile = DEFAULT_DATA_FILE, options = {}) {
  const getDockerFn = options.getDockerFn ?? getDockerContainers;
  const auth = createAuthManager({ adminPassword: options.adminPassword || '' });
  const defaultDomain = typeof options.defaultDomain === 'string' ? options.defaultDomain.trim() : '';

  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (url.pathname === '/api/auth/status') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }
      sendJson(res, 200, {
        authEnabled: auth.isEnabled(),
        authenticated: auth.isAuthenticated(req),
      });
      return;
    }

    if (url.pathname === '/api/auth/login') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }
      try {
        const raw = await readRequestBody(req, 8192);
        const parsed = JSON.parse(raw || '{}');
        const clientIp = req.socket?.remoteAddress || 'unknown';
        const result = auth.login(parsed?.password, clientIp);
        if (!result.ok) {
          sendJson(res, result.status, { error: result.error });
          return;
        }
        const isSecure = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
        const body = JSON.stringify({ ok: true });
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          'Cache-Control': 'no-store',
          'Set-Cookie': auth.buildSessionCookie(result.token, isSecure),
        });
        res.end(body);
      } catch (err) {
        const status = err instanceof SyntaxError ? 400 : 500;
        sendJson(res, status, { error: err.message || 'Invalid login request' });
      }
      return;
    }

    if (url.pathname === '/api/auth/logout') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }
      auth.logout(req);
      const body = JSON.stringify({ ok: true });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
        'Set-Cookie': auth.buildClearCookie(),
      });
      res.end(body);
      return;
    }

    if (url.pathname === '/api/config') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }
      if (!auth.isAuthenticated(req)) {
        sendJson(res, 401, { error: 'Authentication required' });
        return;
      }
      sendJson(res, 200, { defaultDomain });
      return;
    }

    if (url.pathname === '/api/docker') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }
      if (!auth.isAuthenticated(req)) {
        sendJson(res, 401, { error: 'Authentication required' });
        return;
      }
      const result = await getDockerFn();
      sendJson(res, 200, result);
      return;
    }

    if (url.pathname === '/api/sites') {
      if (!auth.isAuthenticated(req)) {
        sendJson(res, 401, { error: 'Authentication required' });
        return;
      }
      if (req.method === 'GET') {
        try {
          const sites = await readSites(dataFile);
          sendJson(res, 200, sites);
        } catch {
          sendJson(res, 500, { error: 'Failed to read sites data' });
        }
        return;
      }

      if (req.method === 'PUT') {
        try {
          const raw = await readRequestBody(req);
          const parsed = JSON.parse(raw);
          if (!Array.isArray(parsed)) {
            sendJson(res, 400, { error: 'Payload must be a JSON array' });
            return;
          }
          await writeSites(dataFile, parsed);
          sendJson(res, 200, { ok: true, count: parsed.length });
        } catch (err) {
          const status = err instanceof SyntaxError || err.message === 'Request body too large' ? 400 : 500;
          sendJson(res, status, { error: err.message || 'Failed to save sites' });
        }
        return;
      }

      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    await serveStatic(res, url.pathname);
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  loadEnvFile(path.join(__dirname, '.env'));
  const port = Number(process.env.PORT) || 4173;
  const host = process.env.HOST || '127.0.0.1';
  const adminPassword = process.env.ADMIN_PASSWORD || '';
  const defaultDomain = (process.env.DEFAULT_DOMAIN || '').trim();
  const server = createServer(DEFAULT_DATA_FILE, { adminPassword, defaultDomain });
  server.listen(port, host, () => {
    console.log(`PortBook running at http://${host}:${port} (auth: ${adminPassword ? 'enabled' : 'disabled'})`);
  });
}
