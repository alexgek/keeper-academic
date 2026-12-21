// D1 database operations for Keeper
// All operations are async (unlike the better-sqlite3 original)
// FTS sync is manual since D1 doesn't support triggers

// Columns returned by list/search. Deliberately excludes `content` (the full
// article body, often tens of KB) and `authors` (a JSON creators blob the UI
// never reads) — the list endpoints were shipping the entire library's body
// text on every page load and every filter click. The reader re-fetches the
// single article by id when it needs the body.
const LIST_COLUMNS = [
  'a.id', 'a.url', 'a.title', 'a.excerpt', 'a.author', 'a.site_name',
  'a.word_count', 'a.reading_time', 'a.favorite',
  'a.created_at', 'a.updated_at', 'a.source', 'a.zotero_key', 'a.doi',
  'a.item_type', 'a.publication', 'a.abstract', 'a.reading_status',
  'a.reading_status_updated_at', 'a.note', 'a.note_updated_at'
].join(', ');

// Notes are a few sentences of your own; cap them so a pasted article body
// can't end up stored (and sent to the model) as a "note".
export const NOTE_MAX_LENGTH = 10000;

// Normalise a note from the client: trimmed text, or null for "no note".
export function cleanNote(note) {
  if (note === undefined || note === null) return null;
  const text = String(note).replace(/\r\n/g, '\n').trim();
  if (!text) return null;
  return text.slice(0, NOTE_MAX_LENGTH);
}

// An article is "done" — out of My list, in the Done view — when its reading
// status says so. This replaced a separate `archived` flag (migration 0004),
// which tracked the same thing independently and could disagree with it.
// `reading_status` can be NULL on rows written before migration 0003's
// default applied, so NULL counts as unread.
export const DONE_STATUSES = ['read', 'reviewed'];
const DONE_SQL = `COALESCE(a.reading_status, 'unread') IN (${DONE_STATUSES.map(s => `'${s}'`).join(', ')})`;

// --- FTS5 sync helpers ---
//
// `articles_fts` is an EXTERNAL-CONTENT table (content='articles'), which makes
// ordering critical: DELETE FROM articles_fts reads the current row out of
// `articles` to work out which terms to remove. So the delete has to happen
// while the OLD values are still in place. Deleting after an UPDATE removes the
// terms of the NEW text and orphans the old ones, and the index then keeps
// matching text that no longer exists — drifting further with every edit.
//
// Every mutation path therefore goes: removeFts -> write -> insertFts.

async function removeFts(db, id) {
  await db.prepare('DELETE FROM articles_fts WHERE rowid = ?').bind(id).run();
}

async function insertFts(db, id) {
  const row = await db.prepare(
    'SELECT title, content, excerpt, author, site_name, note FROM articles WHERE id = ?'
  ).bind(id).first();
  if (!row) return;
  await db.prepare(
    `INSERT INTO articles_fts(rowid, title, content, excerpt, author, site_name, note)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, row.title, row.content, row.excerpt, row.author, row.site_name, row.note ?? null).run();
}

// Turn free-text input into a valid FTS5 MATCH expression.
//
// Raw user input was passed straight to MATCH, so a stray double quote or a
// bare AND/OR/NEAR threw inside SQLite and surfaced as a 500. Quoting each term
// as a literal and ANDing them keeps multi-word searches behaving the way they
// did while making any input syntactically valid.
export function toFtsQuery(input) {
  const terms = String(input || '')
    .split(/\s+/)
    .filter(Boolean)
    .map(term => `"${term.replace(/"/g, '""')}"`);
  return terms.length ? terms.join(' AND ') : null;
}

export function createArticleDb(db) {
  return {
    async create(article) {
      const now = Date.now();
      const note = cleanNote(article.note);
      const result = await db.prepare(
        `INSERT INTO articles (url, title, content, excerpt, author, site_name, word_count, reading_time,
         source, zotero_key, doi, authors, item_type, publication, abstract, reading_status,
         note, note_updated_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        article.url,
        article.title,
        article.content,
        article.excerpt,
        article.author,
        article.siteName,
        article.wordCount || 0,
        article.readingTime || 0,
        article.source || 'web',
        article.zoteroKey || null,
        article.doi || null,
        article.authors || null,
        article.itemType || null,
        article.publication || null,
        article.abstract || null,
        article.readingStatus || 'unread',
        note,
        note ? now : null,
        now,
        now
      ).run();

      const articleId = result.meta.last_row_id;

      // Manual FTS sync (replaces INSERT trigger)
      await insertFts(db, articleId);

      return articleId;
    },

    async findById(id) {
      return await db.prepare(
        `SELECT a.*, GROUP_CONCAT(t.name) as tags
         FROM articles a
         LEFT JOIN article_tags at ON a.id = at.article_id
         LEFT JOIN tags t ON at.tag_id = t.id
         WHERE a.id = ?
         GROUP BY a.id`
      ).bind(id).first();
    },

    async findByUrl(url) {
      return await db.prepare('SELECT * FROM articles WHERE url = ?').bind(url).first();
    },

    async findByZoteroKey(zoteroKey) {
      return await db.prepare('SELECT * FROM articles WHERE zotero_key = ?').bind(zoteroKey).first();
    },

    async list(filters = {}) {
      let query;
      const params = [];

      if (filters.tag) {
        query = `
          SELECT ${LIST_COLUMNS}, GROUP_CONCAT(t.name) as tags
          FROM articles a
          JOIN article_tags at ON a.id = at.article_id
          JOIN tags t ON at.tag_id = t.id
          JOIN tags filter_tag ON filter_tag.name = ?
          JOIN article_tags filter_at ON filter_at.article_id = a.id AND filter_at.tag_id = filter_tag.id
        `;
        params.push(filters.tag);
      } else {
        query = `
          SELECT ${LIST_COLUMNS}, GROUP_CONCAT(t.name) as tags
          FROM articles a
          LEFT JOIN article_tags at ON a.id = at.article_id
          LEFT JOIN tags t ON at.tag_id = t.id
        `;
      }

      const conditions = [];

      if (filters.done !== undefined) {
        conditions.push(filters.done ? DONE_SQL : `NOT ${DONE_SQL}`);
      }

      if (filters.favorite !== undefined) {
        conditions.push('a.favorite = ?');
        params.push(filters.favorite ? 1 : 0);
      }

      if (filters.source) {
        conditions.push('a.source = ?');
        params.push(filters.source);
      }

      if (filters.readingStatus) {
        conditions.push('a.reading_status = ?');
        params.push(filters.readingStatus);
      }

      if (filters.hasNote) {
        conditions.push('a.note IS NOT NULL');
      }

      if (conditions.length > 0) {
        query += ' WHERE ' + conditions.join(' AND ');
      }

      // The Notes view lists what you wrote about most recently first.
      query += filters.hasNote
        ? ' GROUP BY a.id ORDER BY a.note_updated_at DESC, a.created_at DESC'
        : ' GROUP BY a.id ORDER BY a.created_at DESC';

      if (filters.limit) {
        query += ' LIMIT ?';
        params.push(filters.limit);
      }

      const stmt = db.prepare(query);
      const result = await (params.length > 0 ? stmt.bind(...params) : stmt).all();
      return result.results;
    },

    async search(searchTerm) {
      const matchExpr = toFtsQuery(searchTerm);
      if (!matchExpr) return [];
      const result = await db.prepare(
        `SELECT ${LIST_COLUMNS}, GROUP_CONCAT(t.name) as tags, articles_fts.rank
         FROM articles_fts
         JOIN articles a ON articles_fts.rowid = a.id
         LEFT JOIN article_tags at ON a.id = at.article_id
         LEFT JOIN tags t ON at.tag_id = t.id
         WHERE articles_fts MATCH ?
         GROUP BY a.id
         ORDER BY articles_fts.rank`
      ).bind(matchExpr).all();
      return result.results;
    },

    async update(id, updates) {
      const fields = [];
      const params = [];

      if (updates.title !== undefined) {
        fields.push('title = ?');
        params.push(updates.title);
      }
      if (updates.favorite !== undefined) {
        fields.push('favorite = ?');
        params.push(updates.favorite ? 1 : 0);
      }

      if (fields.length === 0) return;

      fields.push('updated_at = ?');
      params.push(Date.now());
      params.push(id);

      const touchesFts = updates.title !== undefined;

      // Drop the FTS row first, while `articles` still holds the old title.
      if (touchesFts) await removeFts(db, id);

      await db.prepare(
        `UPDATE articles SET ${fields.join(', ')} WHERE id = ?`
      ).bind(...params).run();

      if (touchesFts) await insertFts(db, id);
    },

    // Replace an article's body (academic full-text fetch, PDF upload).
    // Keeps the remove -> write -> insert ordering that FTS5 external-content
    // tables require; this used to be duplicated as raw SQL in two routes.
    async updateContent(id, { content, wordCount, readingTime }) {
      await removeFts(db, id);
      await db.prepare(
        'UPDATE articles SET content = ?, word_count = ?, reading_time = ?, updated_at = ? WHERE id = ?'
      ).bind(content, wordCount, readingTime, Date.now(), id).run();
      await insertFts(db, id);
    },

    // Set or clear your take on an article. The note is indexed for search,
    // so this keeps the remove -> write -> insert FTS ordering.
    async updateNote(id, note) {
      const text = cleanNote(note);
      const now = Date.now();
      await removeFts(db, id);
      await db.prepare(
        'UPDATE articles SET note = ?, note_updated_at = ?, updated_at = ? WHERE id = ?'
      ).bind(text, text ? now : null, now, id).run();
      await insertFts(db, id);
      return text;
    },

    // Sidebar counts for the whole library. Computed here rather than from
    // whichever list the client last loaded, which only ever held one view.
    async counts() {
      const row = await db.prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN ${DONE_SQL} THEN 1 ELSE 0 END), 0) AS done,
                COALESCE(SUM(a.favorite), 0) AS favorites,
                COALESCE(SUM(CASE WHEN a.note IS NOT NULL THEN 1 ELSE 0 END), 0) AS notes
         FROM articles a`
      ).first();
      const total = row?.total || 0;
      const done = row?.done || 0;
      return { myList: total - done, done, favorites: row?.favorites || 0, notes: row?.notes || 0 };
    },

    async updateReadingStatus(id, status) {
      const now = Date.now();
      await db.prepare(
        'UPDATE articles SET reading_status = ?, reading_status_updated_at = ?, updated_at = ? WHERE id = ?'
      ).bind(status, now, now, id).run();
    },

    async delete(id) {
      // Manual FTS sync (replaces DELETE trigger). Order already correct here:
      // the FTS row goes first, while the content row it reads still exists.
      await removeFts(db, id);
      await db.prepare('DELETE FROM articles WHERE id = ?').bind(id).run();
    }
  };
}

export function createInsightsDb(db) {
  return {
    async get(articleId) {
      return await db.prepare(
        'SELECT * FROM article_insights WHERE article_id = ?'
      ).bind(articleId).first();
    },

    async upsert(articleId, data) {
      const now = Date.now();
      const existing = await this.get(articleId);
      if (existing) {
        await db.prepare(
          `UPDATE article_insights SET summary = ?, key_points = ?, suggested_tags = ?, model_used = ?,
           methodology = ?, limitations = ?, take_response = ?, research_angle = ?, updated_at = ?
           WHERE article_id = ?`
        ).bind(
          data.summary || null, data.key_points || null, data.suggested_tags || null,
          data.model_used || null, data.methodology || null, data.limitations || null,
          data.take_response || null, data.research_angle || null, now, articleId
        ).run();
      } else {
        await db.prepare(
          `INSERT INTO article_insights (article_id, summary, key_points, suggested_tags, model_used,
           methodology, limitations, take_response, research_angle, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          articleId, data.summary || null, data.key_points || null, data.suggested_tags || null,
          data.model_used || null, data.methodology || null, data.limitations || null,
          data.take_response || null, data.research_angle || null, now, now
        ).run();
      }
      return await this.get(articleId);
    },

    async getArticlesInRange(startTs, endTs) {
      const result = await db.prepare(
        `SELECT a.id, a.title, a.excerpt, a.site_name, a.reading_time, a.created_at,
                a.source, a.author, a.item_type, a.note,
                ai.summary as insight_summary,
                GROUP_CONCAT(t.name) as tags
         FROM articles a
         LEFT JOIN article_tags at ON a.id = at.article_id
         LEFT JOIN tags t ON at.tag_id = t.id
         LEFT JOIN article_insights ai ON a.id = ai.article_id
         WHERE a.created_at >= ? AND a.created_at <= ?
         GROUP BY a.id
         ORDER BY a.created_at DESC`
      ).bind(startTs, endTs).all();
      return result.results;
    }
  };
}

export function createTagDb(db) {
  return {
    // `tags.name` is UNIQUE but case-sensitive, so a plain INSERT OR IGNORE
    // happily creates "Research" next to "research". Reuse an existing
    // spelling when one matches case-insensitively; an exact match wins.
    async create(name) {
      const exact = await db.prepare('SELECT id FROM tags WHERE name = ?').bind(name).first();
      if (exact) return exact.id;
      const variant = await db.prepare(
        'SELECT id FROM tags WHERE name = ? COLLATE NOCASE ORDER BY id LIMIT 1'
      ).bind(name).first();
      if (variant) return variant.id;
      await db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)').bind(name).run();
      const tag = await db.prepare('SELECT id FROM tags WHERE name = ?').bind(name).first();
      return tag.id;
    },

    // Fold tag `fromName` into `toName` across every article, then drop it.
    // If `toName` does not exist yet this is a plain rename. Returns null when
    // `fromName` does not exist. The three writes go in one batch, which D1
    // runs as a single transaction, so a failure cannot leave articles
    // half-moved.
    async merge(fromName, toName) {
      const from = await db.prepare('SELECT id, name FROM tags WHERE name = ?').bind(fromName).first();
      if (!from) return null;
      const target = await db.prepare('SELECT id, name FROM tags WHERE name = ?').bind(toName).first();
      if (!target) {
        await db.prepare('UPDATE tags SET name = ? WHERE id = ?').bind(toName, from.id).run();
        return { from: from.name, to: toName, renamed: true };
      }
      await db.batch([
        db.prepare(
          `INSERT OR IGNORE INTO article_tags (article_id, tag_id)
           SELECT article_id, ? FROM article_tags WHERE tag_id = ?`
        ).bind(target.id, from.id),
        db.prepare('DELETE FROM article_tags WHERE tag_id = ?').bind(from.id),
        db.prepare('DELETE FROM tags WHERE id = ?').bind(from.id)
      ]);
      return { from: from.name, to: target.name, renamed: false };
    },

    async list() {
      const result = await db.prepare(
        `SELECT t.*, COUNT(at.article_id) as count
         FROM tags t
         LEFT JOIN article_tags at ON t.id = at.tag_id
         GROUP BY t.id
         ORDER BY t.name`
      ).all();
      return result.results;
    },

    async addToArticle(articleId, tagName) {
      const tagId = await this.create(tagName);
      await db.prepare(
        'INSERT OR IGNORE INTO article_tags (article_id, tag_id) VALUES (?, ?)'
      ).bind(articleId, tagId).run();
    },

    async removeFromArticle(articleId, tagName) {
      await db.prepare(
        `DELETE FROM article_tags
         WHERE article_id = ? AND tag_id = (SELECT id FROM tags WHERE name = ?)`
      ).bind(articleId, tagName).run();
    },

    async getForArticle(articleId) {
      const result = await db.prepare(
        `SELECT t.* FROM tags t
         JOIN article_tags at ON t.id = at.tag_id
         WHERE at.article_id = ?
         ORDER BY t.name`
      ).bind(articleId).all();
      return result.results;
    }
  };
}

// Your research profile: free text describing what you study, handed to the
// model so insights can say what an article could mean for your research.
export const PROFILE_KEY = 'research_profile';
export const PROFILE_MAX_LENGTH = 4000;

export function createSettingsDb(db) {
  return {
    async get(key) {
      const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
      return row ? row.value : null;
    },

    async set(key, value) {
      await db.prepare(
        'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)'
      ).bind(key, value).run();
    },

    async delete(key) {
      await db.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
    },

    async getMultiple(keys) {
      const result = {};
      for (const key of keys) {
        result[key] = await this.get(key);
      }
      return result;
    }
  };
}
