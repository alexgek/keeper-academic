// Run: node --test test/*.test.mjs
//
// Tag storage: case-insensitive reuse in create(), and merge() — both the
// statements it runs and the route's validation through the real Hono app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTagDb } from '../src/database.js';

const app = (await import('../src/index.js')).default;

// A tiny in-memory stand-in for the `tags` table: enough SQL recognition to
// answer the lookups create() and merge() make, and a log of every statement.
function tagsDb(rows) {
  const log = [];
  const batches = [];
  const norm = sql => sql.replace(/\s+/g, ' ').trim();
  return {
    log,
    batches,
    prepare(sql) {
      const q = norm(sql);
      let args = [];
      const stmt = {
        sql: q,
        bind(...a) { args = a; stmt.args = a; return stmt; },
        async first() {
          log.push(q);
          if (q.includes('COLLATE NOCASE')) {
            return rows.find(r => r.name.toLowerCase() === String(args[0]).toLowerCase()) || null;
          }
          if (q.startsWith('SELECT') && q.includes('WHERE name = ?')) {
            return rows.find(r => r.name === args[0]) || null;
          }
          return null;
        },
        async run() {
          log.push(q);
          if (q.startsWith('INSERT OR IGNORE INTO tags')) rows.push({ id: rows.length + 100, name: args[0] });
          if (q.startsWith('UPDATE tags SET name')) rows.find(r => r.id === args[1]).name = args[0];
          return { meta: {} };
        },
        async all() { log.push(q); return { results: [] }; }
      };
      return stmt;
    },
    async batch(stmts) { batches.push(stmts.map(s => ({ sql: s.sql, args: s.args }))); return []; }
  };
}

test('create() reuses an existing tag that differs only in case', async () => {
  const db = tagsDb([{ id: 1, name: 'research' }]);
  assert.equal(await createTagDb(db).create('Research'), 1);
  assert.ok(!db.log.some(s => s.startsWith('INSERT')), 'no new row');
});

test('create() prefers an exact match over a case variant', async () => {
  const db = tagsDb([{ id: 1, name: 'Research' }, { id: 2, name: 'research' }]);
  assert.equal(await createTagDb(db).create('research'), 2);
});

test('create() inserts a genuinely new tag', async () => {
  const db = tagsDb([{ id: 1, name: 'research' }]);
  const id = await createTagDb(db).create('ethnography');
  assert.equal(id, 101);
});

test('merge() moves article links, then deletes the old tag, in one batch', async () => {
  const db = tagsDb([{ id: 1, name: 'research' }, { id: 2, name: 'reserach' }]);
  const result = await createTagDb(db).merge('reserach', 'research');
  assert.deepEqual(result, { from: 'reserach', to: 'research', renamed: false });
  assert.equal(db.batches.length, 1);
  const [move, unlink, drop] = db.batches[0];
  assert.match(move.sql, /^INSERT OR IGNORE INTO article_tags .* SELECT article_id, \? FROM article_tags WHERE tag_id = \?$/);
  assert.deepEqual(move.args, [1, 2], 'into target id, from source id');
  assert.match(unlink.sql, /^DELETE FROM article_tags WHERE tag_id = \?$/);
  assert.deepEqual(unlink.args, [2]);
  assert.match(drop.sql, /^DELETE FROM tags WHERE id = \?$/);
  assert.deepEqual(drop.args, [2]);
});

test('merge() into a name that does not exist is a rename', async () => {
  const rows = [{ id: 1, name: 'Research' }];
  const db = tagsDb(rows);
  const result = await createTagDb(db).merge('Research', 'research');
  assert.equal(result.renamed, true);
  assert.equal(rows[0].name, 'research');
  assert.equal(db.batches.length, 0);
});

test('merge() of a missing tag returns null', async () => {
  assert.equal(await createTagDb(tagsDb([])).merge('nope', 'research'), null);
});

const TOKEN = 'tags-test-token';
function post(path, body) {
  return new Request(`https://keeper.example.com${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' },
    body: JSON.stringify(body)
  });
}

test('POST /api/tags/merge validates its input', async () => {
  const env = { DB: tagsDb([{ id: 1, name: 'research' }]), KEEPER_TOKEN: TOKEN };
  assert.equal((await app.fetch(post('/api/tags/merge', { from: 'x' }), env)).status, 400);
  assert.equal((await app.fetch(post('/api/tags/merge', { from: 'a', to: '   ' }), env)).status, 400);
  assert.equal((await app.fetch(post('/api/tags/merge', { from: 'a', to: 'a' }), env)).status, 400);
  assert.equal((await app.fetch(post('/api/tags/merge', { from: 'a', to: { x: 1 } }), env)).status, 400);
  assert.equal((await app.fetch(post('/api/tags/merge', { from: 'missing', to: 'research' }), env)).status, 404);
});

test('POST /api/tags/merge merges an existing pair', async () => {
  const db = tagsDb([{ id: 1, name: 'research' }, { id: 2, name: 'reserach' }]);
  const res = await app.fetch(post('/api/tags/merge', { from: 'reserach', to: ' research ' }), { DB: db, KEEPER_TOKEN: TOKEN });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { from: 'reserach', to: 'research', renamed: false });
});

test('POST /api/articles/:id/tags rejects a non-string or blank tag', async () => {
  const env = { DB: tagsDb([]), KEEPER_TOKEN: TOKEN };
  assert.equal((await app.fetch(post('/api/articles/1/tags', { tag: '  ' }), env)).status, 400);
  assert.equal((await app.fetch(post('/api/articles/1/tags', { tag: ['a'] }), env)).status, 400);
});
