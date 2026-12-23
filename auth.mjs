import crypto from 'node:crypto';
import fs from 'node:fs';

const SESSION_COOKIE_NAME = 'portbook_session';

/**
 * Parses KEY=VALUE lines from .env file content.
 */
export function parseEnvContent(content) {
  const result = {};
  if (!content || typeof content !== 'string') return result;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }

    result[key] = value;
  }

  return result;
}

/**
 * Reads a .env file synchronously and populates targetEnv[key] only when undefined.
 */
export function loadEnvFile(envPath, targetEnv = process.env) {
  let content;
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }

  const parsed = parseEnvContent(content);
  for (const [key, value] of Object.entries(parsed)) {
    if (targetEnv[key] === undefined) {
      targetEnv[key] = value;
    }
  }
  return parsed;
}

/**
 * Timing-safe password comparison using SHA-256 digests.
 */
export function verifyPassword(input, expected) {
  if (typeof input !== 'string' || typeof expected !== 'string' || !expected) {
    return false;
  }
  const a = crypto.createHash('sha256').update(input, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Parses a Cookie header string into a key/value object.
 */
export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;

  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(val);
    } catch {
      cookies[name] = val;
    }
  }

  return cookies;
}

/**
 * Creates an in-memory session & rate-limited admin auth manager.
 */
export function createAuthManager({
  adminPassword = '',
  sessionTtlMs = 7 * 24 * 60 * 60 * 1000,
  maxFailedAttempts = 10,
  windowMs = 15 * 60 * 1000,
} = {}) {
  const sessions = new Map();
  const failedAttempts = new Map();

  function isEnabled() {
    return Boolean(adminPassword);
  }

  function pruneExpired(now = Date.now()) {
    for (const [token, info] of sessions.entries()) {
      if (info.expiresAt <= now) sessions.delete(token);
    }
    for (const [ip, entry] of failedAttempts.entries()) {
      if (now - entry.firstAttemptAt >= windowMs) failedAttempts.delete(ip);
    }
  }

  function isAuthenticated(req) {
    if (!isEnabled()) return true;
    pruneExpired();
    const cookies = parseCookies(req?.headers?.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) return false;
    const session = sessions.get(token);
    if (!session) return false;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(token);
      return false;
    }
    return true;
  }

  function login(password, clientIp = 'unknown') {
    if (!isEnabled()) {
      return { ok: true, token: '' };
    }

    const now = Date.now();
    pruneExpired(now);

    const record = failedAttempts.get(clientIp);
    if (record && now - record.firstAttemptAt < windowMs && record.count >= maxFailedAttempts) {
      return { ok: false, status: 429, error: 'Too many login attempts. Try again later.' };
    }

    if (!verifyPassword(password, adminPassword)) {
      if (!record || now - record.firstAttemptAt >= windowMs) {
        failedAttempts.set(clientIp, { count: 1, firstAttemptAt: now });
      } else {
        record.count += 1;
      }
      return { ok: false, status: 401, error: 'Invalid password' };
    }

    failedAttempts.delete(clientIp);
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { expiresAt: now + sessionTtlMs });
    return { ok: true, token };
  }

  function logout(req) {
    const cookies = parseCookies(req?.headers?.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (token) sessions.delete(token);
  }

  function buildSessionCookie(token, isSecure = false) {
    const maxAge = Math.floor(sessionTtlMs / 1000);
    const parts = [
      `${SESSION_COOKIE_NAME}=${token}`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
      `Max-Age=${maxAge}`,
    ];
    if (isSecure) parts.push('Secure');
    return parts.join('; ');
  }

  function buildClearCookie() {
    return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
  }

  return {
    isEnabled,
    isAuthenticated,
    login,
    logout,
    buildSessionCookie,
    buildClearCookie,
  };
}
