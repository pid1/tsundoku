# AGENTS.md

## Homepage

The README is tsundoku's homepage and its documentation. The repository's GitHub "website" field points at it (https://github.com/pid1/tsundoku#readme). There is no GitHub Pages site or separate landing page, and none should be added. Detail goes in USAGE.md, PLAN.md and docs/security.md, which the README links to.

- When a change adds, removes or renames a feature, a reader, an address, a requirement or a setting, update the README and USAGE.md in the same PR. public/help.html repeats the reader setup, so update it too when the catalog address, the sync settings or the reader instructions change.
- Screenshots in docs/screenshots/ are used by the README and USAGE.md. When the UI changes visibly, retake them or say in the PR that they need it. Never edit an image to fake a UI it doesn't show, and never show a copyrighted book. Take them from a fresh local instance (`wrangler dev --persist-to` a new folder) holding only public-domain books from Standard Ebooks, with demo sync positions pushed through kosync. Capture with Playwright at 2x: desktop at 1440x900, downscaled to 2000px wide, and phone at 390x844. Shots full of cover art are JPEG and the rest PNG. Keep the file names.

## Sadr

### Build and test
- Install with `npm ci`, then run `npm run typecheck` (tsc --noEmit) and `npm test` (vitest inside workerd through @cloudflare/vitest-plugin). Passing is a clean typecheck and every test passing. Neither needs a Cloudflare account.
- Run the app with `npm run db:migrate:local`, then `npx wrangler dev --port 8787 --ip 127.0.0.1 --var PEPPER:ci-pepper --var SESSION_KEY:ci-session --var ADMIN_USERNAME:ciuser --var ADMIN_PASSWORD:cipassword`. `GET /healthcheck` answers `{"state":"OK"}`. The first authenticated request seeds the admin account.
- With `wrangler dev --persist-to DIR`, apply the migrations with `npx wrangler d1 migrations apply tsundoku --local --persist-to DIR` first, so that both use the same local D1.
- The kosync protocol check clones https://github.com/pid1/kosync-conformance and runs its `verify.mjs` against the local Worker, as .github/workflows/kosync-conformance.yml does. Passing is "conformant (every MUST satisfied)".
- Never run `npm run deploy`, `npm run db:migrate`, `npm run setup` or `npm run db:backup`. They write to the Cloudflare account.
- vitest.config.ts sets its own `compatibilityDate` for the tests. Keep it equal to `compatibility_date` in wrangler.toml.
- `npx wrangler deploy --dry-run --outdir <dir>` bundles the Worker without uploading anything. Use it to check the build.

- Run the feed check locally with `curl 'http://127.0.0.1:8787/cdn-cgi/handler/scheduled?cron=*/10+*+*+*+*'`. The 04:10 UTC run does housekeeping instead. Keep to one cron trigger: the Workers free plan allows five per account, and a deploy that goes over publishes the code but fails to add the schedule.
- public/article-html.js is the only thing between a feed's HTML and the page. Never insert feed content any other way (no `innerHTML`), and never return it outside JSON. It needs a DOM, which the workerd tests don't have, so check a change to it in a browser with a hostile article.

### Toolchain
- npm is the only package manager, with package-lock.json. CI installs Node with actions/setup-node and runs `npm ci`.
- pid1/kosync-conformance has no release tags, so kosync-conformance.yml clones its default branch.

### Design system
The web UI follows the Cygnus Strategy design system, the same one RxD uses. Book pages are the exception: they and the reader's bars take their colors from a reading theme (below). The tokens live at the top of public/app.css; components use the tokens and never a raw hex value. If you change a color, re-measure its contrast and update this table in the same commit.

- **Type.** Archivo for headings, navigation and buttons (`--f-head`), Atkinson Hyperlegible Next for everything else and Atkinson Hyperlegible Mono for figures (`--f-mono`), all self-hosted from public/fonts. Body 16px with line height 1.55. Scale: `--text-xs` 13px, `--text-sm` 14px, `--text-md` 16px, `--text-lg` 18px, `--text-xl` 22px, `--text-2xl` 28px, with page titles at 40px. Nothing is set smaller than 13px. Size type in rem, so the browser's text size setting applies.
- **Color.** Stone and ink, with verdigris for what is current or good. There is no red: amber plus words marks errors. Light and dark follow `prefers-color-scheme`.

  | Token | Use | Light | Dark |
  |---|---|---|---|
  | `--bg`, `--panel` | page, header, dialogs, menus | #e9e7e2 | #14181d |
  | `--sunken` | inputs, hover | #f6f5f2 | #1c2128 |
  | `--ink` | body text, primary buttons, the rules around a list | #15191f | #ebe9e4 |
  | `--muted`, `--control` | secondary text; borders that identify a control | #5a6472 | #a3adb9 |
  | `--line` | hairlines between rows (decorative only) | ink at 14% | paper at 16% |
  | `--signal` | current page, meters, focus ring | #1f6f5c | #4fb39a |
  | `--accent`, `--ok` | links, success | #175446 | #7fd3bb |
  | `--danger` | errors, destructive actions | #8a5a12 | #e2ab52 |

  Measured contrast, worst case across `--bg` and `--sunken`: ink 14.2:1 (light) and 13.3:1 (dark), muted 4.8:1 and 7.1:1, signal 4.8:1 and 6.3:1, accent 7.1:1 and 9.2:1, danger 4.7:1 and 7.8:1. Text needs at least 4.5:1 and controls and focus rings at least 3:1 (WCAG 2.2 AA). `--line` is below 3:1 on purpose, so never use it as the only edge of a control.
- **Reading themes.** Each is one file of plain data in public/themes, listed in index.js, which documents the format. The first light and first dark theme are the defaults, and they match the UI. test/unit/themes.test.ts checks the format and contrast. An id is saved in people's browsers, so never rename one that has shipped. There is no upload; new themes come by PR.
- **Space and shape.** The spacing scale is `--space-1` to `--space-7` (4, 8, 12, 16, 24, 32 and 48px). Structure comes from rules, not cards: an ink rule opens and closes a list and hairlines separate its rows. Corners are 2px and nothing has a shadow. The page gutter is 16px and content is at most 1100px wide.
- **Touch and focus.** Every control is at least `--tap` (48px) in both directions. Focus shows as an outline on `:focus-visible`; never remove it. State is never shown by color alone: the current page also gets a bar, and errors also get text.
- **Navigation.** There is one header, drawn by `mountChrome()` in app.js, and no page hand-writes its own. Main destinations are Home, Library and Feeds. Preferences, Admin (including sync status), Help and Sign out sit in the account menu, which is a disclosure button over a list of links (not ARIA `role="menu"`). It closes on Escape or an outside click and returns focus to its button. Up to 640px wide, the header shrinks to the brand and the page's own actions, and a bottom tab bar holds Home, Library, Feeds and Account, clear of the safe-area inset. Account opens the same menu as a sheet above the tab bar. Mark the current page with `aria-current="page"`. Each page starts with a "Skip to content" link.
- **Components.** Primary button: `--ink` fill with `--bg` text, one per view. Secondary button: transparent with a `--control` border. Danger button: `--danger` text and border. Inputs: `--sunken` fill, `--control` border and a visible `<label>` (visually hidden only for a lone search field). Separate metadata with commas, not middle dots. Use `<dialog>` with `showModal()` for anything modal. Icons are inline stroke SVGs with `aria-hidden="true"` next to a visible label; an icon-only button needs an `aria-label`. No emoji.
- **Motion.** Keep transitions under 200ms, and use none at all under `prefers-reduced-motion: reduce`.

### Deploys outside CI
- Cloudflare Workers Builds deploys the Worker on every push to main, with build command `./build.sh` and deploy command `npx wrangler deploy` (wrangler.toml). .github/workflows/cf-fallback.yml deploys only when the live `/.build-id` does not match the pushed commit.
- `packageManager` in package.json pins the npm that Workers Builds installs with. Its default, npm 10.9.2, ignores `min-release-age` in .npmrc. Node there stays on the image default, 24.22.1, because the repo has no .node-version.
