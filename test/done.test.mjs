// "Done" is derived from reading_status (migration 0004 retired `archived`).
// These run the real migrations and queries against an in-memory SQLite via
// node:sqlite, wrapped in a minimal D1-shaped adapter.
// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createArticleDb, DONE_STATUSES } from '../src/database.js';

let DatabaseSync;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}
const skip = DatabaseSync ? false : 'node:sqlite is not available in this Node version';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

function d1(sqlite) {
  return {
    prepare(sql) {
      let params = [];
      const stmt = {
        bind: (...p) => { params = p; return stmt; },
        first: async () => sqlite.prepare(sql).get(...params) ?? null,
        all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
        run: async () => {
          const r = sqlite.prepare(sql).run(...params);
          return { meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } };
        }
      };
      return stmt;
    },
    batch: async (stmts) => Promise.all(stmts.map(s => s.run()))
  };
}

// node:sqlite is built without FTS5, and nothing here searches, so the
// articles_fts virtual table is left out.
function migrate(sqlite, upTo) {
  for (const file of readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort()) {
    if (upTo && file > upTo) break;
    const sql = readFileSync(new URL(file, MIGRATIONS), 'utf8')
      .replace(/CREATE VIRTUAL TABLE[^;]*USING fts5\([^;]*\);/gi, '');
    sqlite.exec(sql);
  }
}

function insert(sqlite, url, { archived = 0, status = 'unread', favorite = 0 } = {}) {
  sqlite.prepare(
    `INSERT INTO articles (url, title, archived, favorite, reading_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(url, url, archived, favorite, status, Date.now(), Date.now());
}

test('migration 0004 moves archived articles to Done without touching finished ones', { skip }, () => {
  const sqlite = new DatabaseSync(':memory:');
  migrate(sqlite, '0003_zotero_metadata.sql');
  insert(sqlite, 'a-unread', { archived: 1, status: 'unread' });
  insert(sqlite, 'a-reading', { archived: 1, status: 'reading' });
  insert(sqlite, 'a-reviewed', { archived: 1, status: 'reviewed' });
  insert(sqlite, 'live-unread', { archived: 0, status: 'unread' });
  insert(sqlite, 'live-reading', { archived: 0, status: 'reading' });

  sqlite.exec(readFileSync(new URL('0004_archive_to_done.sql', MIGRATIONS), 'utf8'));

  const status = Object.fromEntries(
    sqlite.prepare('SELECT url, reading_status FROM articles').all().map(r => [r.url, r.reading_status])
  );
  assert.deepEqual(status, {
    'a-unread': 'read',
    'a-reading': 'read',
    'a-reviewed': 'reviewed',
    'live-unread': 'unread',
    'live-reading': 'reading'
  });
});

test('list({done}) splits the library by reading status; counts() agree', { skip }, async () => {
  const sqlite = new DatabaseSync(':memory:');
  migrate(sqlite);
  insert(sqlite, 'unread');
  insert(sqlite, 'reading', { status: 'reading', favorite: 1 });
  insert(sqlite, 'read', { status: 'read', favorite: 1 });
  insert(sqlite, 'reviewed', { status: 'reviewed' });
  insert(sqlite, 'legacy-null', { status: null });
  // The old flag no longer decides anything.
  insert(sqlite, 'archived-but-unread', { archived: 1, status: 'unread' });

  const db = createArticleDb(d1(sqlite));
  const urls = (rows) => rows.map(r => r.url).sort();

  assert.deepEqual(urls(await db.list({ done: false })),
    ['archived-but-unread', 'legacy-null', 'reading', 'unread']);
  assert.deepEqual(urls(await db.list({ done: true })), ['read', 'reviewed']);
  assert.equal((await db.list({})).length, 6);

  assert.deepEqual(await db.counts(), { myList: 4, done: 2, favorites: 2 });
});

test('DONE_STATUSES matches the client copy in public/app.js', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const m = app.match(/const DONE_STATUSES = (\[[^\]]*\]);/);
  assert.ok(m, 'public/app.js declares DONE_STATUSES');
  assert.deepEqual(JSON.parse(m[1].replace(/'/g, '"')), DONE_STATUSES);
});
