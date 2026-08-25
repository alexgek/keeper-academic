// Run: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArticleDb, toFtsQuery } from '../src/database.js';

// Minimal D1 stand-in that records the order statements execute in.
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

const ROW = { id: 1, title: 't', content: 'body', excerpt: 'e', author: 'a', site_name: 's' };

function indices(log) {
  return {
    del: log.findIndex(s => s.startsWith('DELETE FROM articles_fts')),
    write: log.findIndex(s => s.startsWith('UPDATE articles')),
    ins: log.findIndex(s => s.startsWith('INSERT INTO articles_fts'))
  };
}

// articles_fts is an external-content table: DELETE reads the current row out
// of `articles`, so the delete has to happen before the row changes. Getting
// this backwards silently orphans the old terms in the index.
test('update({title}) removes the FTS row before writing', async () => {
  const log = [];
  await createArticleDb(mockDb(log, ROW)).update(1, { title: 'new' });
  const { del, write, ins } = indices(log);
  assert.ok(del !== -1 && write !== -1 && ins !== -1, 'all three statements ran');
  assert.ok(del < write, 'FTS delete precedes the UPDATE');
  assert.ok(write < ins, 'FTS insert follows the UPDATE');
});

test('updateContent() removes the FTS row before writing', async () => {
  const log = [];
  await createArticleDb(mockDb(log, ROW)).updateContent(1, { content: 'x', wordCount: 2, readingTime: 1 });
  const { del, write, ins } = indices(log);
  assert.ok(del < write && write < ins);
});

test('a non-indexed update leaves FTS untouched', async () => {
  const log = [];
  await createArticleDb(mockDb(log, ROW)).update(1, { favorite: true });
  assert.ok(!log.some(s => s.includes('articles_fts')));
});

test('delete() removes the FTS row while the content row still exists', async () => {
  const log = [];
  await createArticleDb(mockDb(log, ROW)).delete(1);
  assert.match(log[0], /^DELETE FROM articles_fts/);
  assert.match(log[1], /^DELETE FROM articles /);
});

test('list() and search() never select the article body', async () => {
  for (const call of [db => db.list({}), db => db.list({ tag: 'x' }), db => db.search('hello')]) {
    const log = [];
    await call(createArticleDb(mockDb(log, ROW)));
    for (const sql of log.filter(s => s.startsWith('SELECT'))) {
      assert.ok(!sql.includes('a.*'), `no wildcard projection: ${sql}`);
      assert.ok(!/SELECT[^;]*\ba\.content\b/.test(sql), `no content column: ${sql}`);
    }
  }
});

test('toFtsQuery neutralizes FTS5 syntax', () => {
  assert.equal(toFtsQuery('hello world'), '"hello" AND "world"');
  assert.equal(toFtsQuery('AND'), '"AND"');
  assert.equal(toFtsQuery('quote" here'), '"quote""" AND "here"');
  assert.equal(toFtsQuery('NEAR(a b)'), '"NEAR(a" AND "b)"');
  assert.equal(toFtsQuery('   '), null);
  assert.equal(toFtsQuery(''), null);
});
