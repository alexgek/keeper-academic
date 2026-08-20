-- AI Insights table for storing LLM-generated article analysis
CREATE TABLE IF NOT EXISTS article_insights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL UNIQUE,
  summary TEXT,
  key_points TEXT,
  suggested_tags TEXT,
  model_used TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE
);
