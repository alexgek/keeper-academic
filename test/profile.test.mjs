// Research profile (settings) and research angle (insights, migration 0006).
// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArticleDb, createInsightsDb, PROFILE_MAX_LENGTH } from '../src/database.js';
import { migrate } from './migrate.mjs';

const app = (await import('../src/index.js')).default;

let DatabaseSync;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}
const skip = DatabaseSync ? false : 'node:sqlite is not available in this Node version';

function d1(sqlite) {
  return {
    prepare(sql) {
      let params = [];
      const isFts = /articles_fts/.test(sql); // FTS5 is not in node:sqlite
      const stmt = {
        bind: (...p) => { params = p; return stmt; },
        first: async () => isFts ? null : sqlite.prepare(sql).get(...params) ?? null,
        all: async () => ({ results: isFts ? [] : sqlite.prepare(sql).all(...params) }),
        run: async () => {
          if (isFts) return { meta: {} };
          const r = sqlite.prepare(sql).run(...params);
          return { meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } };
        }
      };
      return stmt;
    }
  };
}

function freshDb() {
  const sqlite = new DatabaseSync(':memory:');
  migrate(sqlite);
  return d1(sqlite);
}

const TOKEN = 'profile-test-token';
function req(method, path, body) {
  return new Request(`https://keeper.example.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.9' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}

test('PUT/GET /api/profile stores, trims and clears the profile', { skip }, async () => {
  const env = { DB: freshDb(), KEEPER_TOKEN: TOKEN };

  let res = await app.fetch(req('GET', '/api/profile'), env);
  assert.deepEqual(await res.json(), { profile: '', updated_at: null });

  res = await app.fetch(req('PUT', '/api/profile', { profile: '  I study AI hype.\r\n  ' }), env);
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.equal(saved.profile, 'I study AI hype.');
  assert.ok(saved.updated_at > 0);

  res = await app.fetch(req('GET', '/api/profile'), env);
  assert.equal((await res.json()).profile, 'I study AI hype.');

  res = await app.fetch(req('PUT', '/api/profile', { profile: '   ' }), env);
  assert.deepEqual(await res.json(), { profile: '', updated_at: null });
  res = await app.fetch(req('GET', '/api/profile'), env);
  assert.equal((await res.json()).profile, '');
});

test('PUT /api/profile rejects non-strings and over-long text', { skip }, async () => {
  const env = { DB: freshDb(), KEEPER_TOKEN: TOKEN };
  assert.equal((await app.fetch(req('PUT', '/api/profile', { profile: 5 }), env)).status, 400);
  assert.equal((await app.fetch(req('PUT', '/api/profile', {}), env)).status, 400);
  const long = 'x'.repeat(PROFILE_MAX_LENGTH + 1);
  assert.equal((await app.fetch(req('PUT', '/api/profile', { profile: long }), env)).status, 400);
});

test('GET /api/profile requires auth', async () => {
  const env = { DB: {}, KEEPER_TOKEN: TOKEN };
  const res = await app.fetch(new Request('https://keeper.example.com/api/profile', {
    headers: { 'CF-Connecting-IP': '198.51.100.10' }
  }), env);
  assert.equal(res.status, 401);
});

test('insights store and update research_angle', { skip }, async () => {
  const db = freshDb();
  const id = await createArticleDb(db).create({ url: 'https://a.example/1', title: 't', content: '' });
  const insights = createInsightsDb(db);
  const angle = JSON.stringify({ puzzles: ['p'], field_sites: ['f'] });

  await insights.upsert(id, { summary: 's', research_angle: angle });
  assert.equal((await insights.get(id)).research_angle, angle);
  await insights.upsert(id, { summary: 's2' });
  assert.equal((await insights.get(id)).research_angle, null, 'regenerating without a profile clears it');
});
