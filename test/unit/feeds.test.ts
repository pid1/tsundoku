import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import initSql from "../../migrations/0001_init.sql?raw";
import feedsSql from "../../migrations/0005_feeds.sql?raw";
import scheduleSql from "../../migrations/0006_feed_schedule.sql?raw";
import { getItem, deleteFeed, listFeeds, listItems, markItemsRead, pruneReadItems, setItemRead } from "../../src/db/feeds.js";
import { fetchText, freshFor, urlComplaint } from "../../src/feeds/fetch.js";
import type { Fetcher } from "../../src/feeds/fetch.js";
import { discoverFeed, MAX_ITEMS, parseFeed } from "../../src/feeds/parse.js";
import { pollDueFeeds, subscribe, UNREAD_ON_SUBSCRIBE } from "../../src/feeds/poll.js";

const BASE = "https://blog.example.com/feed.xml";
const rss = (items: string, title = "A blog"): string =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><link>https://blog.example.com</link>${items}</channel></rss>`;
const item = (n: number): string =>
  `<item><guid isPermaLink="false">g${n}</guid><title>Post ${n}</title><link>/p/${n}</link>` +
  `<pubDate>${new Date(Date.UTC(2026, 0, 1, n)).toUTCString()}</pubDate><description>Body ${n}</description></item>`;
const many = (from: number, to: number): string => {
  let out = "";
  for (let n = to; n >= from; n--) out += item(n);
  return out;
};

describe("parseFeed", () => {
  it("reads RSS, preferring content:encoded, and resolves relative links", () => {
    const feed = parseFeed(
      rss(`<item><title>Q&amp;amp;A &lt;b&gt;bold&lt;/b&gt;</title><link>/a?x=1&amp;y=2</link><guid>1</guid>
        <dc:creator>Ann</dc:creator><pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate>
        <source url="https://x.example">Elsewhere</source>
        <description>short</description><content:encoded><![CDATA[<p>Full &amp; long</p>]]></content:encoded></item>`),
      BASE,
    )!;
    expect(feed.title).toBe("A blog");
    expect(feed.items).toEqual([
      { guid: "1", url: "https://blog.example.com/a?x=1&y=2", title: "Q&A bold", author: "Ann", content: "<p>Full &amp; long</p>", publishedAt: 1767225600 },
    ]);
  });

  it("reads Atom, keeping inline xhtml in order and ignoring the source feed's own fields", () => {
    const feed = parseFeed(
      `<feed xmlns="http://www.w3.org/2005/Atom"><title type="html">Notes</title>
       <entry><source><title>Other</title><id>other</id></source><title>One</title><id>tag:1</id>
         <link rel="edit" href="/edit"/><link href="/one"/><updated>2026-01-01T00:00:00Z</updated><author><name>Bo</name></author>
         <content type="xhtml"><div>a <b>b</b> c<br/>d</div></content></entry></feed>`,
      BASE,
    )!;
    expect(feed.items[0]).toEqual({
      guid: "tag:1", url: "https://blog.example.com/one", title: "One", author: "Bo",
      content: "<div>a <b>b</b> c<br/>d</div>", publishedAt: 1767225600,
    });
  });

  it("finds RSS 1.0 items beside the channel", () => {
    const feed = parseFeed(
      `<rdf:RDF><channel><title>Old</title></channel><item rdf:about="https://e.example/1"><title>T</title><link>https://e.example/1</link></item></rdf:RDF>`,
      BASE,
    )!;
    expect(feed.items.map((i) => i.guid)).toEqual(["https://e.example/1"]);
  });

  it("titles an untitled post from its text, and decodes common HTML entities", () => {
    const feed = parseFeed(
      rss(`<item><guid>1</guid><description>&lt;p&gt;Hello&lt;/p&gt;&lt;p&gt;there &lt;a href="/x"&gt;you&lt;/a&gt;&lt;/p&gt;</description></item>
        <item><guid>2</guid><description>${"word ".repeat(60)}</description></item><item><guid>3</guid></item>`, "Team&amp;reg;"),
      BASE,
    )!;
    expect(feed.title).toBe("Team\u00ae");
    expect(feed.items[0].title).toBe("Hello there you");
    expect(feed.items[1].title).toMatch(/^word .*word\u2026$/);
    expect(feed.items[2].title).toBe("Untitled");
  });

  it("never keeps a link that is not http", () => {
    const feed = parseFeed(rss(`<item><guid>1</guid><title>x</title><link>javascript:alert(1)</link></item>`), BASE)!;
    expect(feed.items[0].url).toBeNull();
  });

  it("takes the newest articles even when the feed lists the oldest first", () => {
    const feed = parseFeed(rss(Array.from({ length: 40 }, (_, n) => item(n)).join("")), BASE)!;
    expect(feed.items).toHaveLength(MAX_ITEMS);
    expect(feed.items[0].title).toBe("Post 39");
  });

  it("returns null for a page, and finds the feed the page advertises", () => {
    const html = `<!doctype html><html><head><link rel="stylesheet" href="/x.css">
      <link rel="alternate" type="application/rss+xml" title="RSS" href="/feed?a=1&amp;b=2"></head></html>`;
    expect(parseFeed(html, BASE)).toBeNull();
    expect(discoverFeed(html, BASE)).toBe("https://blog.example.com/feed?a=1&b=2");
  });
});

describe("fetchText", () => {
  it("refuses addresses that are not public websites", () => {
    for (const bad of [
      "file:///etc/passwd", "http://localhost/", "http://127.0.0.1/", "http://2130706433/", "http://0x7f.1/", "http://[::1]/",
      "http://nas.local/", "http://nas/", "http://user:pw@example.com/", "http://example.com:8080/", "http://metadata.google.internal/",
    ]) expect(urlComplaint(new URL(bad)), bad).not.toBeNull();
    expect(urlComplaint(new URL("https://example.com/feed"))).toBeNull();
  });

  it("checks every redirect, not only the first address", async () => {
    const asked: string[] = [];
    const fetcher: Fetcher = async (url) => {
      asked.push(url);
      return new Response(null, { status: 302, headers: { location: "http://192.168.1.1/admin" } });
    };
    await expect(fetchText(BASE, {}, fetcher)).rejects.toThrow("public web address");
    expect(asked).toEqual([BASE]);
  });

  it("stops reading past the size limit", async () => {
    const fetcher: Fetcher = async () => new Response(new Uint8Array(6 * 1024 * 1024));
    await expect(fetchText(BASE, {}, fetcher)).rejects.toThrow("larger than 5 MB");
  });

  it("reads how long an answer stays fresh", () => {
    const fresh = (headers: Record<string, string>) => freshFor(new Headers(headers));
    expect(fresh({})).toBe(0);
    expect(fresh({ "cache-control": "public, max-age=600", age: "100" })).toBe(500);
    expect(fresh({ "cache-control": "s-maxage=600" })).toBe(0);
    expect(fresh({ "cache-control": "no-cache, max-age=600" })).toBe(0);
    expect(fresh({ expires: new Date(Date.now() + 7_200_000).toUTCString() })).toBeGreaterThan(7100);
    expect(fresh({ expires: "0" })).toBe(0);
  });

  it("decodes the charset the XML declares", async () => {
    const bytes = Uint8Array.from([...`<?xml version="1.0" encoding="ISO-8859-1"?><a>caf`].map((c) => c.charCodeAt(0)).concat(0xe9));
    expect((await fetchText(BASE, {}, async () => new Response(bytes))).body).toContain("café");
  });
});

describe("subscriptions", () => {
  const db = (env as unknown as { DB: D1Database }).DB;
  const serve = (body: string, headers: Record<string, string> = {}): Fetcher => async () => new Response(body, { headers });
  const unread = (user = "u1") => listItems(db, user, { read: false, before: null, limit: 100 });
  const due = () => db.prepare("UPDATE feeds SET next_check_at = 0").run();

  beforeEach(async () => {
    await db.batch(["feed_items", "feeds"].map((t) => db.prepare(`DROP TABLE IF EXISTS ${t}`)));
    const users = /CREATE TABLE users[\s\S]*?\n\);/.exec(initSql)![0].replace("CREATE TABLE", "CREATE TABLE IF NOT EXISTS");
    const statements = [users, ...(feedsSql + scheduleSql).replace(/--.*$/gm, "").split(";")].filter((s) => s.trim());
    await db.batch(statements.map((s) => db.prepare(s)));
    for (const id of ["u1", "u2"]) {
      await db
        .prepare("INSERT OR IGNORE INTO users (id, username, role, opds_verifier, kosync_verifier, created_at, password_set_at) VALUES (?, ?, 'reader', '', '', 0, 0)")
        .bind(id, id).run();
    }
  });

  it("starts with a few unread, then adds only what is new", async () => {
    await subscribe(db, "u1", "blog.example.com/feed.xml", serve(rss(many(1, 20))));
    expect((await unread()).map((i) => i.title)).toEqual(["Post 20", "Post 19", "Post 18", "Post 17", "Post 16"]);
    expect(await unread()).toHaveLength(UNREAD_ON_SUBSCRIBE);

    await due();
    await pollDueFeeds(db, serve(rss(many(1, 22))));
    expect((await unread()).slice(0, 3).map((i) => i.title)).toEqual(["Post 22", "Post 21", "Post 20"]);
    expect(await unread()).toHaveLength(7);
  });

  it("refuses the same feed twice for one user, but not for another", async () => {
    const fetcher = serve(rss(item(1)));
    expect(await subscribe(db, "u1", BASE, fetcher)).toHaveProperty("id");
    expect(await subscribe(db, "u1", BASE, fetcher)).toEqual({ duplicate: true });
    expect(await subscribe(db, "u2", BASE, fetcher)).toHaveProperty("id");
  });

  it("keeps one user out of another's articles", async () => {
    const added = (await subscribe(db, "u1", BASE, serve(rss(item(1))))) as { id: string };
    const [article] = await unread();
    expect(await unread("u2")).toEqual([]);
    expect(await getItem(db, "u2", article.id)).toBeNull();
    expect(await setItemRead(db, "u2", article.id, true)).toBe(false);
    expect(await deleteFeed(db, "u2", added.id)).toBe(false);
    expect(await unread()).toHaveLength(1);
  });

  it("marks read and unread, and unfollowing removes the articles", async () => {
    const added = (await subscribe(db, "u1", BASE, serve(rss(item(1))))) as { id: string };
    const [article] = await unread();
    await setItemRead(db, "u1", article.id, true);
    expect(await unread()).toEqual([]);
    await setItemRead(db, "u1", article.id, false);
    expect(await unread()).toHaveLength(1);
    await deleteFeed(db, "u1", added.id);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM feed_items").first("n")).toBe(0);
  });

  it("marks a list read, leaving other users and later arrivals alone", async () => {
    for (const user of ["u1", "u2"]) await subscribe(db, user, BASE, serve(rss(many(1, 3))));
    const [mine, theirs] = [await unread("u1"), await unread("u2")];
    await due();
    await pollDueFeeds(db, serve(rss(many(1, 4))));
    await markItemsRead(db, "u1", [...mine, ...theirs].map((i) => i.id));
    expect((await unread("u1")).map((i) => i.title)).toEqual(["Post 4"]);
    expect(await unread("u2")).toHaveLength(4);
  });

  it("lists every unread article when there is no limit", async () => {
    for (let n = 0; n < 15; n++) await subscribe(db, "u1", `https://b${n}.example.com/`, serve(rss(many(1, 5))));
    expect(await listItems(db, "u1", { read: false, before: null, limit: null })).toHaveLength(75);
  });

  it("prunes old read articles without importing them again", async () => {
    await subscribe(db, "u1", BASE, serve(rss(item(1))));
    await db.prepare("UPDATE feed_items SET read_at = 1").run();
    await pruneReadItems(db);
    expect(await listItems(db, "u1", { read: true, before: null, limit: 10 })).toEqual([]);
    await due();
    await pollDueFeeds(db, serve(rss(item(1))));
    expect(await unread()).toEqual([]);
  });

  it("sends validators back, and a 304 clears an earlier error", async () => {
    await subscribe(db, "u1", BASE, serve(rss(item(1)), { etag: '"v1"' }));
    await db.prepare("UPDATE feeds SET next_check_at = 0, error = 'x'").run();
    let sent: string | null = null;
    await pollDueFeeds(db, async (_url, init) => {
      sent = new Headers(init.headers).get("if-none-match");
      return new Response(null, { status: 304 });
    });
    expect(sent).toBe('"v1"');
    expect((await listFeeds(db, "u1"))[0].error).toBeNull();
  });

  it("records a failure, waits before retrying, and keeps going", async () => {
    await subscribe(db, "u1", BASE, serve(rss(item(1))));
    await subscribe(db, "u1", "https://two.example.com/", serve(rss(item(1), "Two")));
    await due();
    await pollDueFeeds(db, async (url) => (url === BASE ? new Response("", { status: 500 }) : new Response(rss(many(1, 2)))));
    expect((await listFeeds(db, "u1")).map((f) => f.error)).toEqual(["The site answered with error 500", null]);
    expect(await unread()).toHaveLength(3);
    await pollDueFeeds(db, () => Promise.reject(new Error("nothing is due, so nothing should be fetched")));
  });

  it("waits as long as the site asks, between an hour and a day", async () => {
    const wait = async (body: string, headers: Record<string, string> = {}) => {
      await db.prepare("DELETE FROM feeds").run();
      await subscribe(db, "u1", BASE, serve(body, headers));
      const first = (await db.prepare("SELECT next_check_at - checked_at AS s FROM feeds").first<number>("s"))!;
      // The same answer as a 304 must not forget the feed's own ttl.
      await due();
      await pollDueFeeds(db, async () => new Response(null, { status: 304, headers }));
      const second = (await db.prepare("SELECT next_check_at - checked_at AS s FROM feeds").first<number>("s"))!;
      expect(Math.abs(first - second)).toBeLessThan(3);
      return Math.round(first / 60);
    };
    const ttl = (n: number) => rss(`<ttl>${n}</ttl>${item(1)}`);
    expect(await wait(rss(item(1)))).toBe(60);
    expect(await wait(rss(item(1)), { "cache-control": "max-age=300" })).toBe(60);
    expect(await wait(rss(item(1)), { "cache-control": "public, max-age=10800" })).toBe(180);
    expect(await wait(ttl(120))).toBe(120);
    expect(await wait(ttl(120), { "cache-control": "max-age=10800" })).toBe(180);
    expect(await wait(ttl(999_999))).toBe(24 * 60);
  });

  it("backs off while a feed keeps failing, honors Retry-After, and recovers", async () => {
    await subscribe(db, "u1", BASE, serve(rss(item(1))));
    const poll = async (fetcher: Fetcher) => {
      await due();
      await pollDueFeeds(db, fetcher);
      return Math.round((await db.prepare("SELECT next_check_at - checked_at AS s FROM feeds").first<number>("s"))! / 3600);
    };
    const down: Fetcher = async () => new Response("", { status: 503 });
    const waits: number[] = [];
    for (let n = 0; n < 7; n++) waits.push(await poll(down));
    expect(waits).toEqual([1, 2, 4, 8, 16, 24, 24]);
    expect(await poll(serve(rss(item(1))))).toBe(1);
    expect(await poll(async () => new Response("", { status: 429, headers: { "retry-after": "18000" } }))).toBe(5);
  });

  it("stores large articles across several statements", async () => {
    const big = "é\"".repeat(200_000);
    const items = [1, 2, 3].map((n) => `<item><guid>${n}</guid><title>${n}</title><description>${big}</description></item>`).join("");
    await subscribe(db, "u1", BASE, serve(rss(items)));
    expect(await unread()).toHaveLength(3);
  });

  it("pages without skipping or repeating", async () => {
    await subscribe(db, "u1", BASE, serve(rss(many(1, 5))));
    const first = await listItems(db, "u1", { read: false, before: null, limit: 3 });
    const last = first[2];
    const rest = await listItems(db, "u1", { read: false, before: { publishedAt: last.published_at, id: last.id }, limit: 3 });
    expect([...first, ...rest].map((i) => i.title)).toEqual(["Post 5", "Post 4", "Post 3", "Post 2", "Post 1"]);
  });
});
