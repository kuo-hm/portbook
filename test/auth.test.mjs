import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseEnvContent,
  loadEnvFile,
  verifyPassword,
  parseCookies,
  createAuthManager,
} from '../auth.mjs';
import { createServer } from '../server.mjs';

test('parseEnvContent parses key-value pairs, comments, and quotes', () => {
  const parsed = parseEnvContent(`
    # comment
    PORT=5000
    ADMIN_PASSWORD="my secret"
    SINGLE='quoted_val'
    EMPTY=
  `);
  assert.deepEqual(parsed, {
    PORT: '5000',
    ADMIN_PASSWORD: 'my secret',
    SINGLE: 'quoted_val',
    EMPTY: '',
  });
});

test('loadEnvFile respects existing targetEnv values', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'portbook-env-'));
  const envFile = path.join(dir, '.env');
  await fs.writeFile(envFile, 'PORT=9999\nADMIN_PASSWORD=fromfile\n', 'utf8');

  try {
    const env = { PORT: '4000' };
    loadEnvFile(envFile, env);
    assert.equal(env.PORT, '4000');
    assert.equal(env.ADMIN_PASSWORD, 'fromfile');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('verifyPassword and parseCookies work as expected', () => {
  assert.equal(verifyPassword('secret', 'secret'), true);
  assert.equal(verifyPassword('wrong', 'secret'), false);
  assert.equal(verifyPassword('', ''), false);
  assert.deepEqual(parseCookies('foo=bar; portbook_session=abc123'), {
    foo: 'bar',
    portbook_session: 'abc123',
  });
});

test('createAuthManager handles login, session, logout, and rate limiting', () => {
  const auth = createAuthManager({ adminPassword: 'pw', maxFailedAttempts: 2 });
  assert.equal(auth.isEnabled(), true);

  const bad1 = auth.login('nope', '1.2.3.4');
  assert.equal(bad1.ok, false);
  assert.equal(bad1.status, 401);

  const bad2 = auth.login('nope', '1.2.3.4');
  assert.equal(bad2.ok, false);
  assert.equal(bad2.status, 401);

  const locked = auth.login('pw', '1.2.3.4');
  assert.equal(locked.ok, false);
  assert.equal(locked.status, 429);

  const good = auth.login('pw', '5.6.7.8');
  assert.equal(good.ok, true);
  assert.ok(good.token);

  const req = { headers: { cookie: `portbook_session=${good.token}` } };
  assert.equal(auth.isAuthenticated(req), true);

  auth.logout(req);
  assert.equal(auth.isAuthenticated(req), false);
});

test('HTTP server enforces admin auth on /api/sites and /api/docker', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'portbook-http-auth-'));
  const dataFile = path.join(dir, 'sites.json');
  const server = createServer(dataFile, {
    adminPassword: 'test-secret',
    defaultDomain: '185.215.167.70',
    getDockerFn: async () => ({ available: true, containers: [], error: null }),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const statusBefore = await fetch(`${base}/api/auth/status`);
    assert.equal(statusBefore.status, 200);
    assert.deepEqual(await statusBefore.json(), { authEnabled: true, authenticated: false });

    const unauthSites = await fetch(`${base}/api/sites`);
    assert.equal(unauthSites.status, 401);

    const unauthDocker = await fetch(`${base}/api/docker`);
    assert.equal(unauthDocker.status, 401);

    const unauthConfig = await fetch(`${base}/api/config`);
    assert.equal(unauthConfig.status, 401);

    const badLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'test-secret' }),
    });
    assert.equal(goodLogin.status, 200);
    const setCookie = goodLogin.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('HttpOnly'));
    const cookiePair = setCookie.split(';')[0];

    const authSites = await fetch(`${base}/api/sites`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(authSites.status, 200);

    const putSites = await fetch(`${base}/api/sites`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify([{ id: '1', name: 'App', port: 3000 }]),
    });
    assert.equal(putSites.status, 200);

    const authDocker = await fetch(`${base}/api/docker`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(authDocker.status, 200);

    const authConfig = await fetch(`${base}/api/config`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(authConfig.status, 200);
    assert.deepEqual(await authConfig.json(), { defaultDomain: '185.215.167.70' });

    const logoutRes = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${base}/api/sites`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
