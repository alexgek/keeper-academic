// Run: node --test test/*.test.mjs
//
// Exercises the auth middleware through the real Hono app, so the fail-closed
// path, the Bearer parsing, and the throttle are tested as they actually run.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const app = (await import('../src/index.js')).default;

const TOKEN = 'correct-horse-battery-staple';

function req(path, { token, raw, ip = '203.0.113.1' } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (raw !== undefined) headers.Authorization = raw;
  else if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  return new Request(`https://keeper.example.com${path}`, { headers });
}

// A DB stub: the auth middleware runs before any query, and authorized
// requests only need to not explode.
const DB = { prepare: () => ({ bind() { return this; }, all: async () => ({ results: [] }), first: async () => null, run: async () => ({ meta: {} }) }) };

test('no KEEPER_TOKEN fails CLOSED with 503, not open access', async () => {
  const res = await app.fetch(req('/api/articles'), { DB });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.match(body.error, /KEEPER_TOKEN/);
});

test('ALLOW_UNAUTHENTICATED is the only way to an open API', async () => {
  const res = await app.fetch(req('/api/articles'), { DB, ALLOW_UNAUTHENTICATED: 'true' });
  assert.equal(res.status, 200);
});

test('ALLOW_UNAUTHENTICATED only counts when exactly "true"', async () => {
  for (const value of ['1', 'yes', 'TRUE', '']) {
    const res = await app.fetch(req('/api/articles'), { DB, ALLOW_UNAUTHENTICATED: value });
    assert.equal(res.status, 503, `value ${JSON.stringify(value)} must not open the API`);
  }
});

test('a correct Bearer token is accepted', async () => {
  const res = await app.fetch(req('/api/articles', { token: TOKEN }), { DB, KEEPER_TOKEN: TOKEN });
  assert.equal(res.status, 200);
});

test('a bare token without the Bearer scheme is rejected', async () => {
  const res = await app.fetch(req('/api/articles', { raw: TOKEN, ip: '203.0.113.2' }), { DB, KEEPER_TOKEN: TOKEN });
  assert.equal(res.status, 401);
});

test('a token with Bearer appearing mid-header is rejected', async () => {
  const res = await app.fetch(
    req('/api/articles', { raw: `Basic Bearer ${TOKEN}`, ip: '203.0.113.3' }),
    { DB, KEEPER_TOKEN: TOKEN }
  );
  assert.equal(res.status, 401);
});

test('repeated failures from one IP are throttled with 429 + Retry-After', async () => {
  const ip = '198.51.100.7';
  const env = { DB, KEEPER_TOKEN: TOKEN };
  let last;
  for (let i = 0; i < 10; i++) {
    last = await app.fetch(req('/api/articles', { token: 'wrong', ip }), env);
    assert.equal(last.status, 401, `attempt ${i + 1} should still be a plain 401`);
  }
  const throttled = await app.fetch(req('/api/articles', { token: 'wrong', ip }), env);
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('Retry-After')) > 0, 'Retry-After is set');
});

test('a successful auth clears that IP\'s failure count', async () => {
  const ip = '198.51.100.8';
  const env = { DB, KEEPER_TOKEN: TOKEN };
  for (let i = 0; i < 9; i++) {
    await app.fetch(req('/api/articles', { token: 'wrong', ip }), env);
  }
  assert.equal((await app.fetch(req('/api/articles', { token: TOKEN, ip }), env)).status, 200);
  // Budget reset: another 10 failures are needed before the throttle fires.
  for (let i = 0; i < 10; i++) {
    const res = await app.fetch(req('/api/articles', { token: 'wrong', ip }), env);
    assert.equal(res.status, 401, `post-reset attempt ${i + 1} should be 401`);
  }
});

test('throttling is per-IP, not global', async () => {
  const env = { DB, KEEPER_TOKEN: TOKEN };
  for (let i = 0; i < 12; i++) {
    await app.fetch(req('/api/articles', { token: 'wrong', ip: '198.51.100.9' }), env);
  }
  const other = await app.fetch(req('/api/articles', { token: TOKEN, ip: '198.51.100.10' }), env);
  assert.equal(other.status, 200, 'a different IP is unaffected');
});
