# Keeper — Security Review & Remediation Plan

Review date: **2026-08-22**. Scope: `src/`, `public/`, `extensions/`, `migrations/`,
`wrangler.toml.example`. Threat model is a **single-user, token-protected**
deployment: the operator is trusted, but the *content* they save is not — article
HTML, `og:` metadata, Zotero fields, and Pocket exports are all attacker-influenced
data that reaches the DOM.

## Status and setup

All findings below are fixed in the code as shipped, except finding 21, which is
mitigated in code and needs an account-level rule to be fully closed. Verify with:

```bash
npm install
npm test          # 19 tests, no dependencies beyond Node's built-in runner
```

**Auth fails closed.** With no `KEEPER_TOKEN` set, `/api/*` returns `503` rather
than serving your library openly. For local development without a login, set
`ALLOW_UNAUTHENTICATED = "true"` under `[vars]` in `wrangler.toml` — never on a
deployed Worker. Otherwise put a token in `.dev.vars`:

```bash
echo 'KEEPER_TOKEN=local-dev-token' > .dev.vars
```

### After deploying

```bash
npx wrangler deploy
curl -s -o /dev/null -w "%{http_code}\n" https://keeper.<subdomain>.workers.dev/api/articles
```

`401` is healthy — the secret is set and auth is live. **`503` means
`KEEPER_TOKEN` is missing.** A `200` should be impossible unless
`ALLOW_UNAUTHENTICATED` leaked into the deployed config. The root path returns
`200` either way, so checking the homepage alone tells you nothing about auth.

### A note on rate limiting (finding 21)

The in-code throttle is per-isolate, and that limit is easy to underestimate.
Measured against a live deploy: twelve failed attempts over separate connections
never tripped it, because each landed on a different isolate with a fresh budget;
fifteen over a single keep-alive connection tripped it at the tenth. It stops a
naive single-connection guesser and does nothing against one that reconnects.
**A Cloudflare Rate Limiting rule on `/api/*` is the real control** — it is
account configuration, so it cannot ship in this repository.

## Findings

| # | Finding | Severity | Status |
|---|---------|----------|--------|
| 1 | `escapeJsString()` not safe in HTML-attribute context | High | ✅ Fixed |
| 2 | `site_name` / `publication` / `doi` rendered unescaped | High | ✅ Fixed |
| 3 | `htmlToText()` assigns untrusted HTML to `innerHTML` | High | ✅ Fixed |
| 4 | Unescaped URL interpolated into stored fallback content | High | ✅ Fixed |
| 5 | Security headers never reach static HTML | Medium | ✅ Fixed |
| 6 | FTS5 external-content index corrupts on update | Medium | ✅ Fixed |
| 7 | No SSRF validation on third-party URLs / redirects | Medium | ✅ Fixed |
| 8 | `upload-pdf` validates `text` but stores `content` | Medium | ✅ Fixed |
| 9 | Zotero keys interpolated into API paths unvalidated | Medium | ✅ Fixed |
| 10 | List/search return every article's full `content` | Medium | ✅ Fixed |
| 11 | Loose `Bearer` parsing, non-constant-time compare | Low | ✅ Fixed |
| 12 | No SRI on CDN scripts | Low | ✅ Fixed (vendored instead) |
| 13 | Extension manifests: missing `notifications`, dead code | Low | ✅ Fixed |
| 14 | `mapZoteroItem` can emit `url: ''` | Low | ✅ Fixed |
| 15 | FTS query syntax errors surface as 500s | Low | ✅ Fixed |
| 16 | `errorResponse` used where 400 is meant | Low | ✅ Fixed |
| 17 | `/api/articles/range` rejects `start=0` | Low | ✅ Fixed |
| 18 | Misc: duplicate log line, escape-then-truncate | Low | ✅ Fixed |
| 19 | Extension ↔ CORS preflight interaction | Low | ✅ Fixed |
| 20 | Auth fails open when `KEEPER_TOKEN` is unset | Low | ✅ Fixed |
| 21 | No rate limiting on `/api/*` | Low | ◐ Mitigated in code; WAF rule still advised |

## Verifying

```bash
npm test          # node --test test/*.test.mjs
```

19 tests, no dependencies beyond Node's built-in runner. Covers the URL guard
(24 blocked forms, 5 allowed), the FTS5 remove→write→insert ordering, the
list/search projections, `toFtsQuery` neutralization, the server-side HTML
escapers, and the auth middleware — the last of these drives the real Hono app,
so the fail-closed path, `Bearer` parsing, and the per-IP throttle are exercised
as they actually run.

The frontend escapers (`escapeJsAttr`, `escapeHtml`, `truncate`,
`safeExternalHref`) have no runner — they need a DOM. They were verified by
hand against the breakout payloads recorded in Phase 1 below.

## Phase 1 — Stored XSS chain (High)

The reader panel is sanitized with DOMPurify, but four paths reach the DOM
*around* it. Each is independently exploitable by saving one hostile page.

### 1. `escapeJsString()` is not attribute-safe — `public/app.js`

It backslash-escapes `"` into `\"`, but the result is interpolated into a
**double-quoted HTML attribute**. The HTML parser terminates the attribute at
that literal `"` before JS ever sees it:

```
tag  = a" onmouseover=alert(1) x="
html = <span onclick="filterByTag('a\" onmouseover=alert(1) x=\"')">
```

`onmouseover` becomes a real attribute. Tag names are unvalidated server-side and
also arrive from Zotero and Pocket imports.

**Fix:** HTML-escape the JS-escaped string (`&` → `&amp;`, `"` → `&quot;`) so the
attribute survives parsing and the browser's HTML-decode hands valid JS to the
handler. Also escape newlines and U+2028/2029, which terminate a JS string
literal. Renamed to `escapeJsAttr()` to make the context explicit.

### 2. Unescaped article metadata — `public/app.js` `renderArticles()`

`site_name`, `publication`, and `doi` were interpolated raw while every
neighbouring field went through `escapeHtml`. `site_name` comes from the saved
page's `<meta property="og:site_name">`, i.e. fully attacker-controlled.

**Fix:** wrap all three in `escapeHtml`. The same sweep also caught unescaped
Zotero and Ollama values elsewhere in the UI: `item.date` and `item.itemType` in
the import preview, `collection.key` in the collection `<option>`, model names in
the AI Settings `<select>`, and `reading_status` in the card badge (server-side
allowlisted, escaped anyway so the renderer does not depend on that).

### 3. `htmlToText()` bypasses sanitization — `public/ollama.js`

`div.innerHTML = html` on raw stored content. The div is detached so `<script>`
will not run, but browsers still load `<img src=x>` from detached subtrees, so
`onerror=` fires. Reached by "Generate Insights" on any article.

**Fix:** `new DOMParser().parseFromString(html, 'text/html')` — inert by spec, no
resource loads, no handler execution.

### 4. Unescaped URL in fallback content — `src/fetcher.js`

`buildFallback()` interpolated the **raw** user-supplied URL string into an
`<a href="...">`. `validateUrl` only checks scheme and host, so path/query markup
passes straight through into the DB.

**Fix:** emit the normalized `new URL(url).href` through an HTML escaper, and
apply URL validation to the Pocket importers, which called `fetchArticle` with no
`validateUrl` check at all (`javascript:` URLs reached `originalLink.href`).
The reader now also refuses to set a non-HTTP(S) `href`.

## Phase 2 — Server-side correctness & hardening (Medium)

### 5. Security headers never reach the HTML — `public/_headers`

`wrangler.toml` sets `assets = { directory = "public" }` with no
`run_worker_first`, so static assets are served **before** the Worker runs. The
CSP / `X-Frame-Options` / `X-Content-Type-Options` middleware in `src/index.js`
therefore only ever applied to `/api/*` JSON responses. `index.html` shipped with
no CSP and was framable.

**Fix:** a `public/_headers` file, which Workers Static Assets applies to asset
responses. It mirrors the Worker's header set. The two must be kept in sync —
there is no shared source, so a change to one needs the same change to the other.

`script-src` still needs `'unsafe-inline'` because the UI uses inline `onclick`
handlers throughout; removing that is a separate refactor (see Deferred).

### 6. FTS5 index corrupts on update — `src/database.js`, `src/index.js`

`articles_fts` is an **external-content** table (`content='articles'`). On such a
table `DELETE FROM articles_fts WHERE rowid = ?` reads the *current* row from
`articles` to work out which terms to remove. All three update paths wrote the new
value first and deleted second, so the old terms were never removed — search kept
matching text that no longer existed, and the index drifted with every edit.

**Fix:** delete the FTS row **before** mutating `articles`, then re-insert. The
sequence is now centralized in `database.js` (`syncFtsAfter()` /
`updateContent()`); the two raw-SQL copies in `src/index.js` are gone.

### 7. SSRF — `src/urlguard.js` (new)

`validateUrl` (index.js) and `isAllowedUrl` (fetcher.js) were near-duplicate
blocklists. Three real gaps:

- **Missing ranges:** `0.0.0.0/8`, `[::]`, IPv4-mapped IPv6 (`[::ffff:127.0.0.1]`),
  `fc00::/7`, `fe80::/10`, `100.64/10` CGNAT, and all of `127.0.0.0/8` beyond
  the single literal `127.0.0.1`.
- **Redirects unchecked.** Both validated only the *initial* URL while fetching
  with `redirect: 'follow'`, so a public host could 302 into the private range.
- **Third-party URLs unvalidated.** `url_for_pdf` from Unpaywall and
  `openAccessPdf.url` from Semantic Scholar went straight to `fetch()`.

*Correction to the initial review:* the legacy IPv4 encodings
(`http://2130706433/`, `http://0177.0.0.1/`, `http://127.1/`) were **not** a
bypass. The WHATWG URL parser normalizes all of them to `127.0.0.1` before the
hostname check ever runs, so the old code already caught them.

**Fix:** one `isPublicHttpUrl()` in `src/urlguard.js`, used everywhere, plus
`safeFetch()` which follows redirects **manually** (max 5 hops) and re-validates
each hop. All third-party-supplied URLs now go through it. Covered by 27 unit
cases.

### 8. `upload-pdf` field confusion — `src/index.js`

The route validated `text` but persisted `content`, so a request carrying only
`text` produced a D1 bind error, and `word_count` described a different string
than the one stored.

**Fix:** the server now builds the stored HTML from `text` itself (escape, wrap
paragraphs). Client-supplied HTML is no longer trusted or stored, which removes
the sink entirely. `public/app.js` no longer sends `content`.

### 9. Zotero path injection — `src/zotero.js`

`collectionKey`, `itemKey`, and `userId` came from client JSON or the DB and went
straight into the API path. `collectionKey = "../../users/X/items"` is normalized
by `fetch` into a different endpoint, called with the stored API key.

**Fix:** `assertItemKey()` / `assertUserId()` guards — `^[A-Z0-9]{8}$` and
`^\d+$` — applied at every interpolation site.

### 10. List endpoints return full article bodies — `src/database.js`

`list()` and `search()` did `SELECT a.*`, including the whole `content` column,
and the frontend never passes `limit`. Every page load and filter click
downloaded the entire library's body text.

**Fix:** explicit column projections that omit `content`. Verified no frontend
caller reads `content` off a list result — the reader and batch insights both
re-fetch the single article by id.

## Phase 3 — Low severity

- **11.** Auth accepted a bare token with no `Bearer ` prefix and compared with
  `!==`. Now requires the prefix and uses a constant-time comparison.
- **12.** DOMPurify and pdf.js loaded from cdnjs with no `integrity`. DOMPurify
  is the sole XSS defense for reader content, and its absence is *silent* —
  `sanitizeHtml()` falls back to stripping all tags, so the reader just looks
  broken. **Superseded:** the first pass deferred this because the hashes could
  not be computed here, then closed it by vendoring both libraries instead of
  authenticating a CDN fetch. See Phase 4 § 12.
- **13.** Both extension manifests call `notifications.create` without the
  `notifications` permission, so it throws at runtime — but the only caller was
  `background.js`, whose `action.onClicked` / `browserAction.onClicked` listener
  never fires while a `default_popup` is set. The whole file was unreachable.
  **Fix:** deleted `background.js` from both extensions and dropped the
  `background` key from both manifests. Saving already happens entirely in
  `popup.js`, which reports status in the popup rather than via notifications, so
  no permission is needed and nothing else changes.
- **14.** `mapZoteroItem` emitted `url: ''` for items with neither URL nor DOI;
  the dedup check skips empty strings, so the second such item hit the `UNIQUE`
  constraint. Now uses a synthetic `keeper://zotero/{key}` URL, matching the
  existing vibe-entry convention.
- **15.** FTS5 syntax errors (searching `"` or `AND`) threw inside SQLite and
  surfaced as "An internal error occurred." The query is now quoted as a literal
  phrase, so any input is a valid search.
- **16.** `getZoteroClient` throwing "Zotero not configured" became a generic 500
  on every import/preview route. Now a 400 with the real reason.
- **17.** `/api/articles/range` used `if (!start || !end)`, rejecting a valid
  `start=0`. Now an explicit `Number.isFinite` check.
- **18.** Duplicate `attempts.push` in `fetch-fulltext`; `escapeHtml(x)
  .substring(0, 200)` truncated after escaping and could cut `&amp;` in half.

## Phase 4 — the items initially deferred

All four were written off too early in the first pass. Three were fixable
without a live deploy; the fourth is partly fixable in code and the rest is a
dashboard control. Recorded here because the reasoning for *not* fixing
something is worth as much as the fix.

### 12. CDN integrity → vendored instead

**Initially deferred** because this environment's egress policy 403s cdnjs, so
the SRI hashes could not be computed and a guessed `integrity` bricks the page.
That reasoning was sound but the conclusion was not: **npm is reachable**, and
cdnjs is only a mirror of npm for both of these packages. Pulling from the
source removes the CDN rather than authenticating it.

`public/vendor/` now holds the unmodified npm `dist` builds at the exact
versions the app already pinned:

| File | Package | Size |
|------|---------|------|
| `purify.min.js` | `dompurify@3.2.4` | 22 KB |
| `pdf.min.mjs` | `pdfjs-dist@4.4.168` | 327 KB |
| `pdf.worker.min.mjs` | `pdfjs-dist@4.4.168` | 1.4 MB |
| `fonts/literata-*.woff2` | `@fontsource-variable/literata@5.3.1` (`files/`, latin + latin-ext, normal + italic, `wght` axis) | 192 KB total |

The Literata files are OFL-1.1; the licence travels with them as
`fonts/LICENSE-Literata-OFL.txt`. Self-hosting keeps `font-src` at `'self'`.

This is strictly better than SRI: SRI would have detected a compromised or
missing CDN and then failed the load anyway, and DOMPurify failing to load is
*silent* — `sanitizeHtml()` falls back to stripping every tag, so the reader
just looks broken rather than insecure. With the files served from the Worker's
own assets there is no third party in the path at all, and `script-src` drops to
`'self' 'unsafe-inline'`.

To refresh a version:

```bash
npm pack dompurify@<version> pdfjs-dist@<version>
tar xzf dompurify-<version>.tgz -C /tmp/dp && tar xzf pdfjs-dist-<version>.tgz -C /tmp/pj
cp /tmp/dp/package/dist/purify.min.js        public/vendor/
cp /tmp/pj/package/build/pdf.min.mjs         public/vendor/
cp /tmp/pj/package/build/pdf.worker.min.mjs  public/vendor/
```

pdf.js's main module and its worker must stay on the same version — a mismatch
throws at PDF-open time.

### 19. Extension and bookmarklet ↔ CORS

**Initially deferred** pending a live-deploy test. That was over-cautious: the
mechanism is determinate, and the two clients need different fixes because they
sit in different places.

- **Extensions.** The popup fetches with `Content-Type: application/json`, which
  is preflighted, from origin `chrome-extension://<id>` — never in the derived
  allowlist, and neither manifest declares `host_permissions` to bypass CORS.
  **Fix:** the Worker now allows `chrome-extension://`, `moz-extension://` and
  `safari-web-extension://` origins. This is not a weakening. CORS is not the
  boundary here — the API is bearer-token authenticated and sets no cookies, so
  nothing is reachable without the token, and an extension that already has the
  token is by definition configured by the user.

- **Bookmarklet.** Its origin is *whatever page you are reading*, so no
  allowlist can cover it without allowing everything. **Fix:** it no longer
  calls the API. It opens `/mobile.html?url=…` — Keeper's existing save page,
  which already accepts a `url` parameter — so the request happens same-origin
  from Keeper itself. This also removes a standing problem the review had not
  flagged: the old bookmarklet **embedded the bearer token in the bookmark
  URL**, which then synced to every browser profile the user signed into. The
  new one carries no secret, survives token rotation, and gains the tag UI.

### 20. Auth now fails closed

**Initially deferred** as "by design". It is not: the deploy checklist in
`CLAUDE.md` exists specifically to catch this case by curling for a `401`, which
means the failure mode is real and the mitigation was "remember to check".

A missing `KEEPER_TOKEN` used to mean "no auth required", so a deploy that lost
the secret served the entire library to anyone with the URL — and the homepage
looks identical either way, so nothing surfaced it.

**Fix:** `/api/*` returns `503` with a message naming the fix. Local development
opts in explicitly with `ALLOW_UNAUTHENTICATED = "true"`. The failure is now
loud and closed instead of quiet and open.

### 21. Rate limiting — mitigated, not solved

**Partly fixable in code, and the honest answer is that the code part is the
smaller half.**

**In code:** failed authentications are tracked per `CF-Connecting-IP` in
isolate memory, returning `429` with `Retry-After` past 10 failures a minute.
The tracker is capped at 10,000 entries and prunes expired ones, so rotating
source IPs cannot grow it without bound.

**Its limits, stated plainly:** Workers isolates are ephemeral and there is at
least one per colo, so an attacker who spreads attempts across colos or waits
out an isolate recycle gets a fresh budget. This raises the cost of online
guessing; it does not bound it.

**The real control** is a Cloudflare Rate Limiting rule on `/api/*`, configured
in the dashboard (Security → WAF → Rate limiting rules) — it is account
configuration, not repository content, so it cannot be committed here. A rule
matching `http.request.uri.path contains "/api/"` at ~60 requests/minute per IP
is a sensible starting point. The stronger structural answer is simply a
high-entropy `KEEPER_TOKEN`: at 32 random characters, online brute force is not
a threat regardless of rate limiting.

## Still open

- **Inline event handlers.** The UI builds `onclick="fn('...')"` strings
  throughout, which is why `script-src` still carries `'unsafe-inline'`. Moving
  to `data-*` attributes plus delegated listeners would let the CSP drop it and
  would retire `escapeJsAttr()` entirely. This is a refactor of every render
  path in `app.js`, not a security patch, so it is deliberately not bundled with
  these fixes.
- **A Cloudflare Rate Limiting rule** (see 21) — account configuration.
