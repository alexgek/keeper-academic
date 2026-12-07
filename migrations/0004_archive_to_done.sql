-- Retire the `archived` flag in favour of reading status.
--
-- Archive (inherited from Pocket) and reading status (added with Zotero) both
-- answered "am I done with this?" and never talked to each other. The library
-- now derives My list / Done from reading_status alone: 'read' and 'reviewed'
-- are done, everything else is in My list.
--
-- Carry existing archived articles across so none of them reappear in My
-- list: anything archived but not yet read/reviewed becomes 'read'. Articles
-- already marked read or reviewed keep their status.
--
-- The `archived` column itself is left in place (unused) rather than dropped,
-- so this migration loses no data and can be inspected or reversed by hand.

UPDATE articles
SET reading_status = 'read',
    reading_status_updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE archived = 1
  AND COALESCE(reading_status, 'unread') NOT IN ('read', 'reviewed');
