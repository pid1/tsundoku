// The Feeds pages: the list, one article, and the subscriptions. One module,
// because the Content-Security-Policy on these pages refuses inline script.
import { api, el, formatDate, loadDeviceSettings, mountChrome, showMessage } from "/app.js";
import { articleFragment, externalLink, webUrl } from "/article-html.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

async function listPage() {
  const read = params.get("show") === "read";
  $(read ? "show-read" : "show-unread").setAttribute("aria-current", "page");
  let next = null;
  let shown = [];

  const row = (item) =>
    el(
      "li",
      {},
      el(
        "a",
        { href: `/article.html?id=${encodeURIComponent(item.id)}` },
        el("span", { class: "article-title", text: item.title }),
        el("span", { class: "muted", text: `${item.feed_title} · ${formatDate(item.published_at)}` }),
      ),
    );

  async function load(more) {
    const query = new URLSearchParams({ show: read ? "read" : "unread" });
    if (more && next) query.set("before", next);
    try {
      const page = await api(`/api/articles?${query}`);
      next = page.next;
      const rows = page.items.map(row);
      if (more) $("articles").append(...rows);
      else $("articles").replaceChildren(...rows);
      $("more").hidden = !next;
      shown = page.items.map((item) => item.id);
      $("read-all").hidden = read || shown.length === 0;
      if (!more) await empty(page.items.length === 0);
      showMessage("msg", "");
    } catch (error) {
      showMessage("msg", error.message);
    }
  }

  async function empty(isEmpty) {
    $("empty").hidden = !isEmpty;
    if (!isEmpty) return;
    const { feeds } = await api("/api/feeds");
    $("empty").replaceChildren(
      ...(feeds.length === 0
        ? [
            el("p", { class: "resume-title", text: "No feeds yet" }),
            el("p", { class: "muted", text: "Follow a site and its new articles show up here." }),
            el("a", { class: "button", href: "/subscriptions.html", text: "Add a feed" }),
          ]
        : [
            el("p", { class: "resume-title", text: read ? "Nothing read yet" : "All caught up" }),
            el("p", { class: "muted", text: read ? "Articles you open move here." : "New articles show up here within about an hour." }),
          ]),
    );
  }

  $("more").addEventListener("click", () => load(true));
  $("read-all").addEventListener("click", async () => {
    const button = $("read-all");
    button.disabled = true;
    try {
      await api("/api/articles/read", { method: "POST", body: JSON.stringify({ ids: shown }) });
      await load(false);
      scrollTo(0, 0);
    } catch (error) {
      showMessage("msg", error.message);
      $("msg").scrollIntoView({ block: "center" });
    }
    button.disabled = false;
  });
  // Coming back from an article can restore this page as it was left, with that
  // article still in the list.
  addEventListener("pageshow", (event) => event.persisted && load(false));
  await load(false);
}

async function articlePage() {
  let item;
  try {
    item = await api(`/api/articles/${encodeURIComponent(params.get("id") ?? "")}`);
  } catch (error) {
    showMessage("msg", error.message);
    return;
  }

  // The text size and line spacing chosen for books on this device.
  const { fontSize, lineHeight } = loadDeviceSettings();
  const article = $("article");
  article.style.fontSize = `${fontSize / 16}rem`;
  article.style.lineHeight = String(lineHeight);

  document.title = `${item.title} - tsundoku`;
  $("title").textContent = item.title;
  $("byline").textContent = [item.feed_title, item.author, formatDate(item.published_at)].filter(Boolean).join(" · ");
  const original = item.url ? webUrl(item.url) : null;
  if (original) {
    const link = externalLink(original, "Open original");
    link.className = "button";
    $("original").replaceChildren(link);
  }
  const body = articleFragment(item.content, item.url ?? item.feed_url);
  $("body").replaceChildren(body.textContent.trim() || body.querySelector("img") ? body : el("p", { class: "muted", text: "This feed sends only a title. Open the original to read it." }));
  article.hidden = false;

  const toggle = $("toggle");
  let read = item.read_at !== null;
  const draw = () => {
    toggle.textContent = read ? "Mark as unread" : "Mark as read";
    $("state").textContent = read ? "Read" : "Unread";
  };
  const save = async (value) => {
    toggle.disabled = true;
    try {
      ({ read } = await api(`/api/articles/${encodeURIComponent(item.id)}`, { method: "PATCH", body: JSON.stringify({ read: value }) }));
      showMessage("msg", "");
    } catch (error) {
      showMessage("msg", error.message);
    }
    toggle.disabled = false;
    draw();
  };
  toggle.addEventListener("click", () => save(!read));
  draw();
  if (!read) await save(true);
}

async function subscriptionsPage() {
  const dialog = $("unfollow");
  let doomed = null;

  async function load() {
    const { feeds } = await api("/api/feeds");
    $("feeds-h").hidden = feeds.length === 0;
    $("feeds").replaceChildren(
      ...feeds.map((feed) =>
        el(
          "li",
          {},
          el(
            "div",
            { class: "subscription-text" },
            el("strong", { text: feed.title }),
            el("span", { class: "muted", text: feed.url }),
            feed.error ? el("span", { class: "subscription-error", text: `Last check failed: ${feed.error}` }) : null,
          ),
          el("button", {
            type: "button",
            class: "secondary",
            "aria-label": `Unfollow ${feed.title}`,
            text: "Unfollow",
            onclick: () => {
              doomed = feed;
              $("unfollow-name").textContent = feed.title;
              dialog.showModal();
            },
          }),
        ),
      ),
    );
  }

  $("add").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("add-button");
    button.disabled = true;
    button.textContent = "Adding…";
    showMessage("msg", "");
    try {
      const { title } = await api("/api/feeds", { method: "POST", body: JSON.stringify({ url: $("url").value }) });
      $("url").value = "";
      showMessage("msg", `Following ${title}. Its newest articles are in your unread list.`, "ok");
      await load();
    } catch (error) {
      showMessage("msg", error.message);
    }
    button.disabled = false;
    button.textContent = "Follow";
  });
  $("unfollow-cancel").addEventListener("click", () => dialog.close());
  $("unfollow-confirm").addEventListener("click", async () => {
    dialog.close();
    try {
      await api(`/api/feeds/${encodeURIComponent(doomed.id)}`, { method: "DELETE" });
      showMessage("msg", `Unfollowed ${doomed.title}.`, "ok");
      await load();
    } catch (error) {
      showMessage("msg", error.message);
    }
  });
  await load().catch((error) => showMessage("msg", error.message));
}

await mountChrome();
await { list: listPage, article: articlePage, subscriptions: subscriptionsPage }[document.body.dataset.page]();
