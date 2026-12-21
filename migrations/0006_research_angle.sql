-- Research angle: what a saved article could mean for your research.
--
-- Generated alongside the summary when a research profile is set (stored in
-- `settings` under `research_profile`). JSON object:
--   { "puzzles": [], "concepts": [], "field_sites": [], "questions": [] }
-- Kept in its own column so the summary stays an account of the article.

ALTER TABLE article_insights ADD COLUMN research_angle TEXT;
