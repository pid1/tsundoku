import { attr, children, decodeEntities, deepText, findFirst, firstChild, parseXml } from "../books/xml.js";
import type { XmlNode } from "../books/xml.js";

/**
 * RSS 2.0, RSS 1.0 (RDF) and Atom, reduced to the few fields the reader shows.
 *
 * Content is passed through untouched. It is never made safe here: the browser
 * does that, with the same parser that will draw it (public/article-html.js).
 */

export interface ParsedItem {
  guid: string;
  url: string | null;
  title: string;
  author: string | null;
  content: string;
  /** Seconds, or null when the feed gives no usable date. */
  publishedAt: number | null;
}

export interface ParsedFeed {
  title: string;
  /** Seconds the feed asks readers to wait between checks (RSS `<ttl>`, in minutes there); 0 if it doesn't. */
  ttl: number;
  items: ParsedItem[];
}

/** Newest articles taken from one check. Anything further down a feed is back catalogue. */
export const MAX_ITEMS = 30;
/** Keeps a row well inside D1's 2 MB limit, whatever the script or escaping. */
const MAX_CONTENT_CHARS = 300_000;

const NO_VOID_TAGS: ReadonlySet<string> = new Set();

/** http(s) only, resolved against `base`. A feed can put `javascript:` in a link. */
export function webUrl(raw: string | null | undefined, base?: string): string | null {
  if (!raw?.trim()) return null;
  try {
    const url = new URL(raw.trim(), base);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** HTML's entities, not XML's, so the XML scanner leaves them. Titles are full of these few. */
const HTML_ENTITIES: Record<string, string> = {
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", ndash: "\u2013", mdash: "\u2014",
  hellip: "\u2026", reg: "\u00ae", copy: "\u00a9", trade: "\u2122",
};

/** A title is plain text, but feeds send it with tags and doubly escaped entities in it. */
function plain(raw: string, max: number): string {
  return decodeEntities(raw.replace(/<[^>]*>/g, ""))
    .replace(/&([a-z]+);/g, (match, name: string) => HTML_ENTITIES[name] ?? match)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Stands in for a title. Mastodon and other short-post feeds send none. */
function excerpt(content: string): string {
  const text = plain(content.slice(0, 2000).replace(/<(br|\/p|\/div)\b[^>]*>/gi, " "), 2000);
  return text.length > 100 ? `${text.slice(0, 100).replace(/\s+\S*$/, "")}\u2026` : text;
}

const textOf = (node: XmlNode, name: string, prefix = ""): string =>
  node.children.find((c) => c.name === name && c.prefix === prefix)?.text.trim() ?? "";

function seconds(raw: string): number | null {
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

function rssItem(item: XmlNode, base: string): ParsedItem {
  const guidNode = firstChild(item, "guid");
  const guid = guidNode?.text.trim() ?? "";
  const permalink = attr(guidNode, "ispermalink") !== "false" && /^https?:/i.test(guid) ? guid : null;
  const url = webUrl(textOf(item, "link") || permalink, base);
  const content = textOf(item, "encoded", "content") || textOf(item, "description");
  return {
    guid: guid || attr(item, "rdf:about") || url || "",
    url,
    title: plain(textOf(item, "title"), 500),
    author: plain(textOf(item, "creator", "dc") || textOf(item, "author"), 200) || null,
    content,
    publishedAt: seconds(textOf(item, "pubdate") || textOf(item, "date", "dc")),
  };
}

/** Atom text: `xhtml` is markup inline in the XML, everything else is text that may be HTML. */
function atomText(node: XmlNode | null, source: string): string {
  if (!node) return "";
  if (attr(node, "type") === "xhtml" && node.inner) return source.slice(node.inner[0], node.inner[1]);
  return node.text.trim();
}

function atomLink(node: XmlNode, base: string): string | null {
  const links = children(node, "link");
  const link = links.find((l) => (attr(l, "rel") ?? "alternate") === "alternate");
  return webUrl(attr(link ?? null, "href"), base);
}

function atomItem(entry: XmlNode, base: string, source: string): ParsedItem {
  const url = atomLink(entry, base);
  const author = firstChild(entry, "author");
  // YouTube and other media feeds put their only text in media:group.
  const content =
    atomText(firstChild(entry, "content"), source) ||
    atomText(firstChild(entry, "summary"), source) ||
    (findFirst(entry, "description")?.text.trim() ?? "");
  return {
    guid: textOf(entry, "id") || url || "",
    url,
    title: plain(atomText(firstChild(entry, "title"), source), 500),
    author: author ? plain(textOf(author, "name"), 200) || null : null,
    content,
    publishedAt: seconds(textOf(entry, "published") || textOf(entry, "updated")),
  };
}

/** Null when the document is not a feed. `base` is the address it came from. */
export function parseFeed(source: string, base: string): ParsedFeed | null {
  const doc = parseXml(source, NO_VOID_TAGS);
  const root = doc.children.find((c) => c.name === "rss" || c.name === "rdf" || c.name === "feed");
  if (!root) return null;

  let title: string;
  let ttl = 0;
  let items: ParsedItem[];
  if (root.name === "feed") {
    title = deepText(firstChild(root, "title") ?? root.children[0] ?? root);
    items = children(root, "entry").map((e) => atomItem(e, base, source));
  } else {
    const channel = firstChild(root, "channel");
    if (!channel) return null;
    title = textOf(channel, "title");
    const minutes = textOf(channel, "ttl");
    if (/^\d{1,6}$/.test(minutes)) ttl = Number(minutes) * 60;
    // RSS 1.0 puts the items beside the channel, not in it.
    items = [...children(channel, "item"), ...children(root, "item")].map((i) => rssItem(i, base));
  }

  const seen = new Set<string>();
  items = items.filter((item) => {
    item.guid ||= item.title;
    if (!item.guid || seen.has(item.guid)) return false;
    seen.add(item.guid);
    return true;
  });
  // Feeds are newest first by convention but not by rule, so sort when the dates allow it.
  if (items.every((i) => i.publishedAt !== null)) items.sort((a, b) => b.publishedAt! - a.publishedAt!);

  return {
    title: plain(title, 200) || new URL(base).hostname,
    ttl,
    items: items.slice(0, MAX_ITEMS).map((i) => ({
      ...i,
      guid: i.guid.slice(0, 1000),
      title: i.title || excerpt(i.content) || "Untitled",
      content: i.content.slice(0, MAX_CONTENT_CHARS),
    })),
  };
}

/** The feed a web page advertises in its head, so pasting a site's address works. */
export function discoverFeed(html: string, base: string): string | null {
  for (const [tag] of html.slice(0, 300_000).matchAll(/<link\b[^>]{0,2000}>/gi)) {
    const link = parseXml(tag).children[0];
    if (!link) continue;
    const rel = (attr(link, "rel") ?? "").toLowerCase().split(/\s+/);
    if (rel.includes("alternate") && /^application\/(rss|atom)\+xml/i.test(attr(link, "type") ?? "")) {
      const url = webUrl(attr(link, "href"), base);
      if (url) return url;
    }
  }
  return null;
}
