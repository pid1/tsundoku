/**
 * Fetching addresses that come from outside. Workers cannot reach a private
 * network, but `wrangler dev` can, and so could wherever this runs next, so
 * every hop is checked rather than only the first.
 */

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export class FeedError extends Error {
  /** `retryAfter`: seconds the site asked us to stay away. */
  constructor(message: string, readonly retryAfter = 0) {
    super(message);
  }
}

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 10_000;

export interface Fetched {
  /** Null for 304 Not Modified. */
  body: string | null;
  /** After redirects. */
  url: string;
  etag: string | null;
  lastModified: string | null;
  /** Seconds the site says its answer stays fresh; 0 when it doesn't say. */
  maxAge: number;
}

/** A header that holds either seconds or a date, as Retry-After does. */
function secondsFrom(value: string | null): number {
  if (!value) return 0;
  const seconds = /^\s*\d+\s*$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
}

/** Cache-Control's max-age, or else Expires, less any time already spent in a cache. */
export function freshFor(headers: Headers): number {
  const control = headers.get("cache-control") ?? "";
  if (/\bno-(cache|store)\b/i.test(control)) return 0;
  const maxAge = /(?:^|[\s,])max-age\s*=\s*"?(\d+)/i.exec(control)?.[1];
  if (!maxAge) return secondsFrom(headers.get("expires"));
  return Math.max(0, Number(maxAge) - (Number(headers.get("age")) || 0));
}

/** Why this address may not be fetched, or null when it may. */
export function urlComplaint(url: URL): string | null {
  if (url.protocol !== "https:" && url.protocol !== "http:") return "Only http and https addresses work";
  if (url.username || url.password) return "Addresses with a password in them aren't supported";
  if (url.port) return "Addresses with a port number aren't supported";
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  // URL parsing has already turned every spelling of an IPv4 address into dotted quads.
  if (host.startsWith("[") || /^[\d.]+$/.test(host) || !host.includes(".") || /\.(local|internal|localhost|home\.arpa|lan)$/.test(host)) {
    return "That isn't a public web address";
  }
  return null;
}

export async function fetchText(
  address: string,
  validators: { etag?: string | null; lastModified?: string | null } = {},
  fetcher: Fetcher = (url, init) => fetch(url, init),
): Promise<Fetched> {
  const headers: Record<string, string> = {
    accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/html;q=0.8, */*;q=0.5",
    "user-agent": "tsundoku feed reader",
  };
  if (validators.etag) headers["if-none-match"] = validators.etag;
  if (validators.lastModified) headers["if-modified-since"] = validators.lastModified;

  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = address;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const complaint = urlComplaint(new URL(url));
      if (complaint) throw new FeedError(complaint);

      const response = await fetcher(url, { headers, redirect: "manual", signal });
      const etag = response.headers.get("etag");
      const lastModified = response.headers.get("last-modified");
      const maxAge = freshFor(response.headers);
      if (response.status === 304) return { body: null, url, etag, lastModified, maxAge };

      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        url = new URL(location, url).href;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new FeedError(`The site answered with error ${response.status}`, secondsFrom(response.headers.get("retry-after")));
      }
      return { body: decode(await readCapped(response), response.headers.get("content-type")), url, etag, lastModified, maxAge };
    }
  } catch (e) {
    if (e instanceof FeedError) throw e;
    throw new FeedError(signal.aborted ? "The site took too long to answer" : "Couldn't reach the site");
  }
  throw new FeedError("The site redirects too many times");
}

/** Counts bytes as they arrive: Content-Length is the sender's word, and says nothing about gzip. */
async function readCapped(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new FeedError("That feed is larger than 5 MB");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

function decode(bytes: Uint8Array, contentType: string | null): string {
  const declared =
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType ?? "")?.[1] ??
    /^[^>]*\bencoding\s*=\s*["']([\w-]+)/.exec(new TextDecoder("latin1").decode(bytes.subarray(0, 200)))?.[1];
  try {
    return new TextDecoder(declared ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}
