-- When each feed may next be asked, instead of a fixed hour after the last time:
-- sites say how long their feed stays fresh, and a failing one is given room.
ALTER TABLE feeds ADD COLUMN next_check_at INTEGER NOT NULL DEFAULT 0;
-- RSS <ttl>, in seconds. Stored because a 304 answer has no feed to read it from.
ALTER TABLE feeds ADD COLUMN ttl INTEGER NOT NULL DEFAULT 0;
-- Failed checks in a row.
ALTER TABLE feeds ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
UPDATE feeds SET next_check_at = checked_at + 3600;
-- The ttl is only read from a full answer, so ask each feed for one once.
UPDATE feeds SET etag = NULL, last_modified = NULL;
DROP INDEX idx_feeds_checked;
CREATE INDEX idx_feeds_next_check ON feeds (next_check_at);
