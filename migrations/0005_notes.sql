-- Notes: your own take on a saved link.
--
-- One note per article, written by you (not the AI). It is shown on the card
-- and in the reader, searchable, and handed to the local model so insights
-- and Range Vibe can respond to what you think, not just what the article says.

ALTER TABLE articles ADD COLUMN note TEXT;
ALTER TABLE articles ADD COLUMN note_updated_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_articles_note_updated_at ON articles(note_updated_at);

-- The model's answer to your take ("where the article supports, challenges or
-- complicates it"), kept apart from the summary so the summary stays a
-- faithful account of the article itself.
ALTER TABLE article_insights ADD COLUMN take_response TEXT;

-- Make notes searchable. FTS5 tables cannot gain a column, so recreate the
-- index with `note` added and rebuild it from `articles` (external content).
DROP TABLE IF EXISTS articles_fts;

CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
  title, content, excerpt, author, site_name, note,
  content='articles',
  content_rowid='id'
);

INSERT INTO articles_fts(articles_fts) VALUES('rebuild');
