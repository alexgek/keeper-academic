// Shared by the node:sqlite tests: apply migrations/ to an in-memory DB.
import { readFileSync, readdirSync } from 'node:fs';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

// node:sqlite is built without FTS5, and nothing here searches, so the
// articles_fts virtual table — and every statement touching it — is left out.
export function migrate(sqlite, upTo) {
  for (const file of readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort()) {
    if (upTo && file > upTo) break;
    const sql = readFileSync(new URL(file, MIGRATIONS), 'utf8')
      .replace(/CREATE VIRTUAL TABLE[^;]*USING fts5\([^;]*\);/gi, '')
      .replace(/^(DROP TABLE|INSERT INTO) [^;]*articles_fts[^;]*;/gim, '');
    sqlite.exec(sql);
  }
}
