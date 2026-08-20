// D1 database operations for Keeper
// All operations are async (unlike the better-sqlite3 original)
// FTS sync is manual since D1 doesn't support triggers

export function createArticleDb(db) {
  return {
    async create(article) {
      const now = Date.now();
      const result = await db.prepare(
        `INSERT INTO articles (url, title, content, excerpt, author, site_name, word_count, reading_time,
         source, zotero_key, doi, authors, item_type, publication, abstract, reading_status,
         created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        now,
        now
      ).run();

      const articleId = result.meta.last_row_id;

      // Manual FTS sync (replaces INSERT trigger)
      await db.prepare(
        `INSERT INTO articles_fts(rowid, title, content, excerpt, author, site_name)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(articleId, article.title, article.content, article.excerpt, article.author, article.siteName).run();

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
          SELECT a.*, GROUP_CONCAT(t.name) as tags
          FROM articles a
          JOIN article_tags at ON a.id = at.article_id
          JOIN tags t ON at.tag_id = t.id
          JOIN tags filter_tag ON filter_tag.name = ?
          JOIN article_tags filter_at ON filter_at.article_id = a.id AND filter_at.tag_id = filter_tag.id
        `;
        params.push(filters.tag);
      } else {
        query = `
          SELECT a.*, GROUP_CONCAT(t.name) as tags
          FROM articles a
          LEFT JOIN article_tags at ON a.id = at.article_id
          LEFT JOIN tags t ON at.tag_id = t.id
        `;
      }

      const conditions = [];

      if (filters.archived !== undefined) {
        conditions.push('a.archived = ?');
        params.push(filters.archived ? 1 : 0);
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

      if (conditions.length > 0) {
        query += ' WHERE ' + conditions.join(' AND ');
      }

      query += ' GROUP BY a.id ORDER BY a.created_at DESC';

      if (filters.limit) {
        query += ' LIMIT ?';
        params.push(filters.limit);
      }

      const stmt = db.prepare(query);
      const result = await (params.length > 0 ? stmt.bind(...params) : stmt).all();
      return result.results;
    },

    async search(searchTerm) {
      const result = await db.prepare(
        `SELECT a.*, GROUP_CONCAT(t.name) as tags, articles_fts.rank
         FROM articles_fts
         JOIN articles a ON articles_fts.rowid = a.id
         LEFT JOIN article_tags at ON a.id = at.article_id
         LEFT JOIN tags t ON at.tag_id = t.id
         WHERE articles_fts MATCH ?
         GROUP BY a.id
         ORDER BY articles_fts.rank`
      ).bind(searchTerm).all();
      return result.results;
    },

    async update(id, updates) {
      const fields = [];
      const params = [];

      if (updates.title !== undefined) {
        fields.push('title = ?');
        params.push(updates.title);
      }
      if (updates.archived !== undefined) {
        fields.push('archived = ?');
        params.push(updates.archived ? 1 : 0);
      }
      if (updates.favorite !== undefined) {
        fields.push('favorite = ?');
        params.push(updates.favorite ? 1 : 0);
      }

      if (fields.length === 0) return;

      fields.push('updated_at = ?');
      params.push(Date.now());
      params.push(id);

      await db.prepare(
        `UPDATE articles SET ${fields.join(', ')} WHERE id = ?`
      ).bind(...params).run();

      // Manual FTS sync for title updates (replaces UPDATE trigger)
      if (updates.title !== undefined) {
        const article = await this.findById(id);
        if (article) {
          await db.prepare(
            `DELETE FROM articles_fts WHERE rowid = ?`
          ).bind(id).run();
          await db.prepare(
            `INSERT INTO articles_fts(rowid, title, content, excerpt, author, site_name)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).bind(id, article.title, article.content, article.excerpt, article.author, article.site_name).run();
        }
      }
    },

    async updateReadingStatus(id, status) {
      const now = Date.now();
      await db.prepare(
        'UPDATE articles SET reading_status = ?, reading_status_updated_at = ?, updated_at = ? WHERE id = ?'
      ).bind(status, now, now, id).run();
    },

    async delete(id) {
      // Manual FTS sync (replaces DELETE trigger)
      await db.prepare('DELETE FROM articles_fts WHERE rowid = ?').bind(id).run();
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
           methodology = ?, limitations = ?, updated_at = ? WHERE article_id = ?`
        ).bind(
          data.summary || null, data.key_points || null, data.suggested_tags || null,
          data.model_used || null, data.methodology || null, data.limitations || null,
          now, articleId
        ).run();
      } else {
        await db.prepare(
          `INSERT INTO article_insights (article_id, summary, key_points, suggested_tags, model_used,
           methodology, limitations, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          articleId, data.summary || null, data.key_points || null, data.suggested_tags || null,
          data.model_used || null, data.methodology || null, data.limitations || null,
          now, now
        ).run();
      }
      return await this.get(articleId);
    },

    async getArticlesInRange(startTs, endTs) {
      const result = await db.prepare(
        `SELECT a.id, a.title, a.excerpt, a.site_name, a.reading_time, a.created_at,
                a.source, a.author, a.item_type,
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
    async create(name) {
      await db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)').bind(name).run();
      const tag = await db.prepare('SELECT * FROM tags WHERE name = ?').bind(name).first();
      return tag.id;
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
