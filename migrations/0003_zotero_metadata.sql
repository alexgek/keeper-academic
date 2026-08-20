-- Zotero integration: extend articles with academic metadata + reading status
-- Settings table for storing Zotero API credentials

ALTER TABLE articles ADD COLUMN source TEXT DEFAULT 'web';
ALTER TABLE articles ADD COLUMN zotero_key TEXT;
ALTER TABLE articles ADD COLUMN doi TEXT;
ALTER TABLE articles ADD COLUMN authors TEXT;
ALTER TABLE articles ADD COLUMN item_type TEXT;
ALTER TABLE articles ADD COLUMN publication TEXT;
ALTER TABLE articles ADD COLUMN abstract TEXT;
ALTER TABLE articles ADD COLUMN reading_status TEXT DEFAULT 'unread';
ALTER TABLE articles ADD COLUMN reading_status_updated_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_articles_zotero_key ON articles(zotero_key);
CREATE INDEX IF NOT EXISTS idx_articles_source ON articles(source);
CREATE INDEX IF NOT EXISTS idx_articles_reading_status ON articles(reading_status);

-- Extend insights for academic-specific fields
ALTER TABLE article_insights ADD COLUMN methodology TEXT;
ALTER TABLE article_insights ADD COLUMN limitations TEXT;

-- Key-value settings store (Zotero API key, user ID, etc.)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
