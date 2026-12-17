-- RSS and Atom subscriptions, and the articles they publish. A subscription
-- belongs to one user: what someone follows, and what they have read, is
-- nobody else's business. Two people following the same feed get two rows.
CREATE TABLE feeds (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url           TEXT NOT NULL,
  title         TEXT NOT NULL,
  -- Sent back as If-None-Match / If-Modified-Since, so an unchanged feed costs a 304.
  etag          TEXT,
  last_modified TEXT,
  checked_at    INTEGER NOT NULL DEFAULT 0,
  error         TEXT,                        -- why the last check failed, or NULL
  added_at      INTEGER NOT NULL,
  UNIQUE (user_id, url)
);
CREATE INDEX idx_feeds_checked ON feeds (checked_at);

CREATE TABLE feed_items (
  id           TEXT PRIMARY KEY,
  feed_id      TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
  guid         TEXT NOT NULL,
  url          TEXT,
  title        TEXT NOT NULL,
  author       TEXT,
  -- The publisher's HTML, exactly as sent and NOT sanitized. It is only ever
  -- returned inside JSON, and public/article-html.js rebuilds it from an allowlist.
  -- NULL once pruned: the row stays so the article is not imported again.
  content      TEXT,
  published_at INTEGER NOT NULL,
  read_at      INTEGER,
  UNIQUE (feed_id, guid)
);
CREATE INDEX idx_feed_items_published ON feed_items (feed_id, published_at);
