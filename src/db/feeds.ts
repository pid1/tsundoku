import type { ParsedItem } from "../feeds/parse.js";
import { nowSeconds, ulid } from "../util.js";

export interface Feed {
  id: string;
  user_id: string;
  url: string;
  title: string;
  etag: string | null;
  last_modified: string | null;
  checked_at: number;
  next_check_at: number;
  ttl: number;
  failures: number;
  error: string | null;
  added_at: number;
}

export interface ItemSummary {
  id: string;
  title: string;
  feed_title: string;
  published_at: number;
}

export interface Item extends ItemSummary {
  url: string | null;
  /** The feed's own address, to resolve relative links when the article has none. */
  feed_url: string;
  author: string | null;
  content: string;
  read_at: number | null;
}

const KEEP_READ_SECONDS = 30 * 24 * 60 * 60;
/** D1 refuses a value over 2 MB; this many characters fits whatever the script. */
const BATCH_CHARS = 400_000;

export async function listFeeds(db: D1Database, userId: string): Promise<Pick<Feed, "id" | "url" | "title" | "error">[]> {
  const { results } = await db
    .prepare("SELECT id, url, title, error FROM feeds WHERE user_id = ? ORDER BY title COLLATE NOCASE")
    .bind(userId)
    .all<Pick<Feed, "id" | "url" | "title" | "error">>();
  return results;
}

/** Null when this user already follows that address. */
export async function insertFeed(
  db: D1Database,
  feed: { userId: string; url: string; title: string; etag: string | null; lastModified: string | null; ttl: number; wait: number },
): Promise<string | null> {
  const ts = nowSeconds();
  const row = await db
    .prepare(
      `INSERT INTO feeds (id, user_id, url, title, etag, last_modified, ttl, checked_at, next_check_at, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, url) DO NOTHING RETURNING id`,
    )
    .bind(ulid(), feed.userId, feed.url, feed.title, feed.etag, feed.lastModified, feed.ttl, ts, nextCheck(feed.wait), ts)
    .first<{ id: string }>();
  return row?.id ?? null;
}

export async function deleteFeed(db: D1Database, userId: string, id: string): Promise<boolean> {
  const row = await db.prepare("DELETE FROM feeds WHERE id = ? AND user_id = ? RETURNING id").bind(id, userId).first();
  return row !== null;
}

/** The soonest a feed is asked again, and the longest any site or failure can put it off. */
const MIN_WAIT_SECONDS = 60 * 60;
const MAX_WAIT_SECONDS = 24 * 60 * 60;

const nextCheck = (wait: number): number => nowSeconds() + Math.min(MAX_WAIT_SECONDS, Math.max(MIN_WAIT_SECONDS, wait));

/**
 * Takes the feeds that have waited longest, and books each one as a failure
 * before any is fetched: one hour's wait, then two, four and so on to a day.
 * If a feed exhausts the CPU limit and kills the run, the next run moves on to
 * others instead of dying on the same feed forever, and the error written here
 * is what the Manage page shows for it. finishCheck() clears the booking.
 */
export async function claimDueFeeds(db: D1Database, limit: number): Promise<Feed[]> {
  const ts = nowSeconds();
  const { results } = await db
    .prepare(
      `UPDATE feeds SET checked_at = ?1, error = 'The last check didn''t finish', failures = failures + 1,
         next_check_at = ?1 + MIN(${MAX_WAIT_SECONDS}, ${MIN_WAIT_SECONDS} << MIN(failures, 5))
       WHERE id IN (SELECT id FROM feeds WHERE next_check_at <= ?1 ORDER BY next_check_at LIMIT ?2)
       RETURNING *`,
    )
    .bind(ts, limit)
    .all<Feed>();
  return results;
}

/** Records a check that worked. `fresh` is left out for a 304, which changes nothing but the schedule. */
export async function finishCheck(
  db: D1Database,
  id: string,
  wait: number,
  fresh?: { etag: string | null; lastModified: string | null; ttl: number },
): Promise<void> {
  const done = "UPDATE feeds SET error = NULL, failures = 0, next_check_at = ?";
  await (
    fresh
      ? db
          .prepare(`${done}, etag = ?, last_modified = ?, ttl = ? WHERE id = ?`)
          .bind(nextCheck(wait), fresh.etag, fresh.lastModified, fresh.ttl, id)
      : db.prepare(`${done} WHERE id = ?`).bind(nextCheck(wait), id)
  ).run();
}

/** Says why a check failed. The claim already booked the wait; the site may ask for a longer one. */
export async function failCheck(db: D1Database, id: string, error: string, retryAfter = 0): Promise<void> {
  await db
    .prepare("UPDATE feeds SET error = ?, next_check_at = MAX(next_check_at, ?) WHERE id = ?")
    .bind(error, nextCheck(retryAfter), id)
    .run();
}

/** Adds the articles not seen before. Items past `unread`, in feed order, arrive already read. */
export async function insertItems(db: D1Database, feedId: string, items: ParsedItem[], unread = Infinity): Promise<void> {
  if (items.length === 0) return;
  const { results } = await db
    .prepare("SELECT guid FROM feed_items WHERE feed_id = ? AND guid IN (SELECT value FROM json_each(?))")
    .bind(feedId, JSON.stringify(items.map((i) => i.guid)))
    .all<{ guid: string }>();
  const known = new Set(results.map((r) => r.guid));
  const ts = nowSeconds();

  const rows = items.flatMap((item, index) =>
    known.has(item.guid)
      ? []
      : [
          JSON.stringify({
            id: ulid(),
            guid: item.guid,
            url: item.url,
            title: item.title,
            author: item.author,
            content: item.content,
            // A date in the future would pin an article to the top of the list.
            published_at: Math.min(item.publishedAt ?? ts, ts),
            read_at: index < unread ? null : ts,
          }),
        ],
  );

  // One statement per batch of rows rather than per row: the free plan allows
  // 50 queries in an invocation, and a run checks several feeds.
  let batch: string[] = [];
  let size = 0;
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    await db
      .prepare(
        `INSERT INTO feed_items (id, feed_id, guid, url, title, author, content, published_at, read_at)
         SELECT value ->> 'id', ?, value ->> 'guid', value ->> 'url', value ->> 'title', value ->> 'author',
                value ->> 'content', value ->> 'published_at', value ->> 'read_at'
         FROM json_each(?) WHERE true
         ON CONFLICT (feed_id, guid) DO NOTHING`,
      )
      .bind(feedId, `[${batch.join(",")}]`)
      .run();
    batch = [];
    size = 0;
  };
  for (const row of rows) {
    if (size + row.length > BATCH_CHARS) await flush();
    batch.push(row);
    size += row.length;
  }
  await flush();
}

/** Newest first. `before` is the last item of the previous page; a null `limit` returns everything. */
export async function listItems(
  db: D1Database,
  userId: string,
  options: { read: boolean; before: { publishedAt: number; id: string } | null; limit: number | null },
): Promise<ItemSummary[]> {
  const { publishedAt, id } = options.before ?? { publishedAt: Number.MAX_SAFE_INTEGER, id: "" };
  const { results } = await db
    .prepare(
      `SELECT i.id, i.title, f.title AS feed_title, i.published_at
       FROM feed_items i JOIN feeds f ON f.id = i.feed_id
       WHERE f.user_id = ? AND i.read_at IS ${options.read ? "NOT NULL" : "NULL"} AND i.content IS NOT NULL
         AND (i.published_at, i.id) < (?, ?)
       ORDER BY i.published_at DESC, i.id DESC LIMIT ?`,
    )
    .bind(userId, publishedAt, id, options.limit ?? -1) // SQLite reads -1 as no limit
    .all<ItemSummary>();
  return results;
}

export function getItem(db: D1Database, userId: string, id: string): Promise<Item | null> {
  return db
    .prepare(
      `SELECT i.id, i.title, f.title AS feed_title, f.url AS feed_url, i.published_at, i.url, i.author, i.content, i.read_at
       FROM feed_items i JOIN feeds f ON f.id = i.feed_id
       WHERE i.id = ? AND f.user_id = ? AND i.content IS NOT NULL`,
    )
    .bind(id, userId)
    .first<Item>();
}

export async function setItemRead(db: D1Database, userId: string, id: string, read: boolean): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE feed_items SET read_at = ?
       WHERE id = ? AND feed_id IN (SELECT id FROM feeds WHERE user_id = ?) RETURNING id`,
    )
    .bind(read ? nowSeconds() : null, id, userId)
    .first();
  return row !== null;
}

/** Ids that aren't this user's, or are already read, are left alone. */
export async function markItemsRead(db: D1Database, userId: string, ids: string[]): Promise<void> {
  await db
    .prepare(
      `UPDATE feed_items SET read_at = ?
       WHERE id IN (SELECT value FROM json_each(?)) AND read_at IS NULL
         AND feed_id IN (SELECT id FROM feeds WHERE user_id = ?)`,
    )
    .bind(nowSeconds(), JSON.stringify(ids), userId)
    .run();
}

/** Unread articles are kept for as long as they go unread. */
export async function pruneReadItems(db: D1Database): Promise<void> {
  await db
    .prepare("UPDATE feed_items SET content = NULL WHERE content IS NOT NULL AND read_at < ?")
    .bind(nowSeconds() - KEEP_READ_SECONDS)
    .run();
}
