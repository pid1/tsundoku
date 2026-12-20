// Turns a feed's HTML into something safe to show. An article is untrusted: it
// comes from any site you follow, or from whoever broke into one.
//
// Nothing from the feed is ever inserted as markup. It is parsed into an inert
// document (DOMParser runs no scripts and loads nothing), and that tree is
// rebuilt here one element at a time. An element or attribute that is not
// named below does not exist in the result, so there is no list of bad things
// to keep up to date. The page's Content-Security-Policy (_headers) is the
// second lock: even a mistake here could not run a script.

const KEEP = new Set([
  "a", "abbr", "b", "blockquote", "br", "caption", "cite", "code", "dd", "del", "dl", "dt", "em", "figcaption",
  "figure", "h2", "h3", "h4", "hr", "i", "img", "ins", "kbd", "li", "mark", "ol", "p", "pre", "q", "s", "samp",
  "small", "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul", "var",
]);
// The page's own title is the h1, so the article's headings start below it.
const RENAME = { h1: "h2", h5: "h4", h6: "h4" };
// Dropped with everything inside them. Any other unknown element is unwrapped:
// the element goes and its text stays.
const DROP = new Set([
  "audio", "button", "canvas", "embed", "form", "head", "input", "math", "noscript", "object", "script", "select",
  "style", "svg", "template", "textarea", "title", "video",
]);
const MAX_DEPTH = 100;

/** An absolute http(s) address, or null. */
export function webUrl(raw, base) {
  try {
    const url = new URL(raw.trim(), base ?? undefined);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

export function externalLink(url, text = "") {
  const a = document.createElement("a");
  a.href = url.href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = text;
  return a;
}

function image(node, base) {
  const url = webUrl(node.getAttribute("src") ?? "", base);
  // A 1 or 2 pixel image is there to report that you opened the article.
  const tiny = ["width", "height"].some((side) => /^[0-2](px)?$/.test(node.getAttribute(side) ?? ""));
  if (!url || tiny) return null;
  url.protocol = "https:";
  const img = document.createElement("img");
  img.loading = "lazy";
  img.referrerPolicy = "no-referrer";
  img.alt = node.getAttribute("alt") ?? "";
  // Whole numbers only: they reserve the right shape, so text doesn't jump as pictures load.
  const size = ["width", "height"].map((side) => /^\d{1,5}$/.exec(node.getAttribute(side) ?? "")?.[0]);
  if (size[0] && size[1]) [img.width, img.height] = size.map(Number);
  img.src = url.href;
  return img;
}

function copy(from, to, base, depth) {
  for (const node of from.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      to.append(node.data);
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const source = node.localName;
    const name = RENAME[source] ?? source;
    if (DROP.has(name)) continue;

    if (name === "img") {
      const img = image(node, base);
      if (img) to.append(img);
      continue;
    }
    if (name === "iframe") {
      const url = webUrl(node.getAttribute("src") ?? "", base);
      if (url) {
        const p = document.createElement("p");
        p.append(externalLink(url, `Open the embedded ${url.hostname.replace(/^www\./, "")} page`));
        to.append(p);
      }
      continue;
    }

    let target = to;
    if (KEEP.has(name) && depth < MAX_DEPTH) {
      const url = name === "a" ? webUrl(node.getAttribute("href") ?? "", base) : null;
      if (name !== "a") target = document.createElement(name);
      else if (url) target = externalLink(url);
      if (target !== to) to.append(target);
    }
    if (depth < MAX_DEPTH) copy(node, target, base, depth + 1);
    else to.append(node.textContent);
  }
}

/** A DocumentFragment holding the article. Relative links resolve against `base`. */
export function articleFragment(html, base) {
  const out = document.createDocumentFragment();
  if (!/<[a-z]/i.test(html)) {
    // Plain text, as YouTube and some newsletters send: its line breaks are the layout.
    const text = new DOMParser().parseFromString(html, "text/html").body.textContent;
    for (const block of text.split(/\n\s*\n/).filter((b) => b.trim())) {
      const p = document.createElement("p");
      block.trim().split("\n").forEach((line, i) => p.append(...(i ? [document.createElement("br"), line] : [line])));
      out.append(p);
    }
    return out;
  }
  copy(new DOMParser().parseFromString(html, "text/html").body, out, base, 0);
  return out;
}
