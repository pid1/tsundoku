import { claimDueFeeds, finishCheck, insertFeed, insertItems } from "../db/feeds.js";
import type { Feed } from "../db/feeds.js";
import { nowSeconds } from "../util.js";
import { FeedError, fetchText, urlComplaint } from "./fetch.js";
import type { Fetcher } from "./fetch.js";
import { discoverFeed, parseFeed } from "./parse.js";

/** Feeds checked per run. Small, because a run gets 10 ms of CPU on the free plan. */
const FEEDS_PER_RUN = 5;
const CHECK_EVERY_SECONDS = 60 * 60;
/** A new subscription starts with this many unread; the rest of its feed arrives as read. */
export const UNREAD_ON_SUBSCRIBE = 5;

const message = (e: unknown): string => (e instanceof FeedError ? e.message : "Couldn't read that feed");

export async function pollDueFeeds(db: D1Database, fetcher?: Fetcher): Promise<void> {
  const due = await claimDueFeeds(db, nowSeconds() - CHECK_EVERY_SECONDS, FEEDS_PER_RUN);
  for (const feed of due) {
    try {
      await checkFeed(db, feed, fetcher);
    } catch (e) {
      if (!(e instanceof FeedError)) console.warn("feed check failed", feed.id, e);
      await finishCheck(db, feed.id, { error: message(e) });
    }
  }
}

async function checkFeed(db: D1Database, feed: Feed, fetcher?: Fetcher): Promise<void> {
  const got = await fetchText(feed.url, { etag: feed.etag, lastModified: feed.last_modified }, fetcher);
  if (got.body === null) return finishCheck(db, feed.id, { error: null });

  const parsed = parseFeed(got.body, got.url);
  if (!parsed) throw new FeedError("That address no longer returns a feed");
  await insertItems(db, feed.id, parsed.items);
  // Last, so a run cut short leaves the old validators and the next one tries again.
  await finishCheck(db, feed.id, { error: null, etag: got.etag, lastModified: got.lastModified });
}

/** Subscribes to a feed, or to the feed a web page advertises. */
export async function subscribe(
  db: D1Database,
  userId: string,
  address: string,
  fetcher?: Fetcher,
): Promise<{ id: string; title: string } | { duplicate: true }> {
  const typed = address.trim();
  let start: URL;
  try {
    start = new URL(/^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`);
  } catch {
    throw new FeedError("That isn't a web address");
  }
  const complaint = urlComplaint(start);
  if (complaint) throw new FeedError(complaint);

  let got = await fetchText(start.href, {}, fetcher);
  let parsed = parseFeed(got.body ?? "", got.url);
  if (!parsed) {
    const found = discoverFeed(got.body ?? "", got.url);
    if (!found) throw new FeedError("No feed found at that address");
    got = await fetchText(found, {}, fetcher);
    parsed = parseFeed(got.body ?? "", got.url);
    if (!parsed) throw new FeedError("No feed found at that address");
  }

  const id = await insertFeed(db, {
    userId,
    url: got.url,
    title: parsed.title,
    etag: got.etag,
    lastModified: got.lastModified,
  });
  if (!id) return { duplicate: true };
  await insertItems(db, id, parsed.items, UNREAD_ON_SUBSCRIBE);
  return { id, title: parsed.title };
}
