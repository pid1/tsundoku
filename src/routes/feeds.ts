import { deleteFeed, getItem, listFeeds, listItems, markItemsRead, setItemRead } from "../db/feeds.js";
import { FeedError } from "../feeds/fetch.js";
import { subscribe } from "../feeds/poll.js";
import { badRequest, json, notFound, problem } from "../http/responses.js";
import type { RouteContext, Router } from "../router.js";
import { requireSession } from "./api.js";

const PAGE_SIZE = 50;
const NO_STORE = { headers: { "cache-control": "no-store" } };

async function body(c: RouteContext): Promise<Record<string, unknown>> {
  const value = await c.request.json().catch(() => null);
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** Every query is scoped to the signed-in user, administrators included. */
export function registerFeedRoutes(router: Router): void {
  router.get("/api/feeds", async (c) => {
    const who = await requireSession(c);
    if (who instanceof Response) return who;
    return json({ feeds: await listFeeds(c.env.DB, who.userId) }, NO_STORE);
  });

  router.post("/api/feeds", async (c) => {
    const who = await requireSession(c);
    if (who instanceof Response) return who;
    const { url } = await body(c);
    if (typeof url !== "string" || !url.trim() || url.length > 2000) return badRequest("Enter a web address");
    try {
      const added = await subscribe(c.env.DB, who.userId, url);
      return "duplicate" in added ? problem(409, "You already follow that feed") : json(added, { status: 201 });
    } catch (e) {
      if (e instanceof FeedError) return problem(422, e.message);
      throw e;
    }
  });

  router.delete("/api/feeds/:id", async (c) => {
    const who = await requireSession(c);
    if (who instanceof Response) return who;
    return (await deleteFeed(c.env.DB, who.userId, c.params.id)) ? json({ ok: true }) : notFound("No such feed");
  });

  router.get("/api/articles", async (c) => {
    const who = await requireSession(c);
    if (who instanceof Response) return who;
    // Unread is a pile to get through, so it comes whole. Read is an archive, in pages.
    if (c.url.searchParams.get("show") !== "read") {
      return json({ items: await listItems(c.env.DB, who.userId, { read: false, before: null, limit: null }), next: null }, NO_STORE);
    }
    const cursor = /^(\d{1,12})\.(\w{26})$/.exec(c.url.searchParams.get("before") ?? "");
    const items = await listItems(c.env.DB, who.userId, {
      read: true,
      before: cursor ? { publishedAt: Number(cursor[1]), id: cursor[2] } : null,
      limit: PAGE_SIZE + 1,
    });
    const page = items.slice(0, PAGE_SIZE);
    const last = page[page.length - 1];
    return json({ items: page, next: items.length > PAGE_SIZE ? `${last.published_at}.${last.id}` : null }, NO_STORE);
  });

  // Takes the ids on screen rather than "all", so an article that arrived after
  // the list was drawn isn't marked read unseen.
  router.post("/api/articles/read", async (c) => {
    const who = await requireSession(c);
    if (who instanceof Response) return who;
    const { ids } = await body(c);
    if (!Array.isArray(ids) || ids.length > 50_000 || !ids.every((id) => typeof id === "string" && id.length === 26)) {
      return badRequest("ids must be a list of article ids");
    }
    await markItemsRead(c.env.DB, who.userId, ids);
    return json({ ok: true });
  });

  router.get("/api/articles/:id", async (c) => {
    const who = await requireSession(c);
    if (who instanceof Response) return who;
    const item = await getItem(c.env.DB, who.userId, c.params.id);
    return item ? json(item, NO_STORE) : notFound("That article is no longer here");
  });

  router.patch("/api/articles/:id", async (c) => {
    const who = await requireSession(c);
    if (who instanceof Response) return who;
    const { read } = await body(c);
    if (typeof read !== "boolean") return badRequest("read must be true or false");
    return (await setItemRead(c.env.DB, who.userId, c.params.id, read)) ? json({ read }) : notFound("No such article");
  });
}
