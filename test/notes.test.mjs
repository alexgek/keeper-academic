// Notes: your own take on a saved article (migration 0005).
// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArticleDb, createInsightsDb, cleanNote, NOTE_MAX_LENGTH } from '../src/database.js';
import { migrate } from './migrate.mjs';

let DatabaseSync;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}
const skip = DatabaseSync ? false : 'node:sqlite is not available in this Node version';

// --- FTS ordering (statement log, no real SQLite) ---

function mockDb(log, row) {
  return {
    prepare(sql) {
      const norm = sql.replace(/\s+/g, ' ').trim();
      const stmt = {
        bind: () => stmt,
        run: async () => { log.push(norm); return { meta: { last_row_id: 1 } }; },
        first: async () => { log.push(norm); return row; },
        all: async () => { log.push(norm); return { results: [] }; }
      };
      return stmt;
    }
  };
}

const ROW = { id: 1, title: 't', content: 'body', excerpt: 'e', author: 'a', site_name: 's', note: 'my take' };

test('updateNote() removes the FTS row before writing and re-indexes after', async () => {
  const log = [];
  await createArticleDb(mockDb(log, ROW)).updateNote(1, 'new take');
  const del = log.findIndex(s => s.startsWith('DELETE FROM articles_fts'));
  const write = log.findIndex(s => s.startsWith('UPDATE articles SET note'));
  const ins = log.findIndex(s => s.startsWith('INSERT INTO articles_fts'));
  assert.ok(del !== -1 && write !== -1 && ins !== -1, 'all three statements ran');
  assert.ok(del < write && write < ins);
});

test('the FTS index includes the note column', async () => {
  const log = [];
  await createArticleDb(mockDb(log, ROW)).updateNote(1, 'x');
  const ins = log.find(s => s.startsWith('INSERT INTO articles_fts'));
  assert.match(ins, /site_name, note\)/);
});

test('migration 0005 adds note to the FTS5 table and rebuilds it', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('../migrations/0005_notes.sql', import.meta.url), 'utf8');
  assert.match(sql, /USING fts5\([^)]*\bnote\b/);
  assert.match(sql, /VALUES\('rebuild'\)/);
});

test('cleanNote trims, treats blank as no note, and caps the length', () => {
  assert.equal(cleanNote('  hello  '), 'hello');
  assert.equal(cleanNote('a\r\nb'), 'a\nb');
  assert.equal(cleanNote('   '), null);
  assert.equal(cleanNote(''), null);
  assert.equal(cleanNote(null), null);
  assert.equal(cleanNote(undefined), null);
  assert.equal(cleanNote('x'.repeat(NOTE_MAX_LENGTH + 50)).length, NOTE_MAX_LENGTH);
});

// --- Real SQLite (migrations + queries) ---

function d1(sqlite) {
  return {
    prepare(sql) {
      let params = [];
      // FTS5 is not compiled into node:sqlite; the ordering is covered above.
      const isFts = /articles_fts/.test(sql);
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
  return { sqlite, db: d1(sqlite) };
}

const base = (url) => ({ url, title: url, content: '', excerpt: '', author: null, siteName: null });

test('create() stores a note with a timestamp; no note stays NULL', { skip }, async () => {
  const { db } = freshDb();
  const articles = createArticleDb(db);
  const withNote = await articles.create({ ...base('https://a.example/1'), note: '  I disagree.  ' });
  const without = await articles.create(base('https://a.example/2'));
  const a = await articles.findById(withNote);
  const b = await articles.findById(without);
  assert.equal(a.note, 'I disagree.');
  assert.ok(a.note_updated_at > 0);
  assert.equal(b.note, null);
  assert.equal(b.note_updated_at, null);
});

test('updateNote() sets and clears; list({hasNote}) and counts() follow', { skip }, async () => {
  const { db } = freshDb();
  const articles = createArticleDb(db);
  const one = await articles.create(base('https://a.example/1'));
  const two = await articles.create(base('https://a.example/2'));
  await articles.create(base('https://a.example/3'));

  await articles.updateNote(one, 'first take');
  await new Promise(r => setTimeout(r, 5));
  await articles.updateNote(two, 'second take');

  let noted = await articles.list({ hasNote: true });
  assert.deepEqual(noted.map(a => a.id), [two, one], 'most recently written first');
  assert.equal(noted[0].note, 'second take', 'list projection carries the note');
  assert.equal((await articles.counts()).notes, 2);

  await articles.updateNote(one, '   ');
  noted = await articles.list({ hasNote: true });
  assert.deepEqual(noted.map(a => a.id), [two]);
  const cleared = await articles.findById(one);
  assert.equal(cleared.note, null);
  assert.equal(cleared.note_updated_at, null);
  assert.equal((await articles.counts()).notes, 1);
});

test('insights store take_response; Range Vibe rows carry the note', { skip }, async () => {
  const { db } = freshDb();
  const articles = createArticleDb(db);
  const insights = createInsightsDb(db);
  const id = await articles.create({ ...base('https://a.example/1'), note: 'this is overhyped' });

  await insights.upsert(id, { summary: 's', take_response: 'The article partly supports you.' });
  assert.equal((await insights.get(id)).take_response, 'The article partly supports you.');
  await insights.upsert(id, { summary: 's2' });
  assert.equal((await insights.get(id)).take_response, null, 'regenerating without a take clears it');

  const rows = await insights.getArticlesInRange(0, Date.now() + 1000);
  assert.equal(rows[0].note, 'this is overhyped');
});
