# Keeper

A self-hosted read-later app with academic reading features — a Pocket
replacement that also knows what a DOI is.

Save web articles and read them in a clean reader; import papers from Zotero
with their metadata and full text; and generate summaries with a local LLM that
never sends your reading to a cloud service. Runs on Cloudflare Workers' free
tier, or entirely on your own machine.

Built for researchers who want their reading list and their literature in one
searchable place.

## Features

**Reading**
- Save any URL — content extracted with Mozilla Readability into a clean,
  distraction-free reader
- Full-text search across titles, content, authors and sources (SQLite FTS5)
- Tags, favourites, and reading status (unread / reading / read / reviewed);
  finished articles move from My list to Done
- **Notes ("Your take")**: write a few sentences of your own on any saved
  link — when saving, on the phone save page, or later in the reader. Notes
  show on the card, are searchable, and collect in the **Notes** view
- Graceful fallback when a site blocks extraction: the URL, title and source
  are still saved, so nothing is lost
- Import your existing Pocket export — CSV or HTML, with tags carried over and
  already-saved URLs skipped

**Academic**
- Import from Zotero by date range, collection or search, with a preview step
  and de-duplication
- Academic metadata: DOI, authors, publication, item type, abstract
- Reading status tracking — unread / reading / read / reviewed
- Full-text retrieval for papers via Unpaywall, DOI resolution, Semantic
  Scholar and Zotero, with browser-side PDF upload as the reliable fallback

**AI (local, private, free)**
- Per-article summaries, key points and suggested tags
- Your take is part of the prompt: insights add an **On your take** section
  saying where the article supports or challenges your view (the summary itself
  stays about the article), and Range Vibe reflects your notes as well as your
  reading
- **Research profile and Research angle**: describe your own research once
  (what you study, your concepts, methods, sites) and each article's insights
  add puzzles, concepts it bears on, possible field sites and research
  questions, turning everyday reading into research leads
- A separate academic prompt for papers — methodology, key findings,
  limitations, relevance
- Batch processing with progress and cancellation
- **Range Vibe**: an analysis of what you've been reading over a period —
  topic clusters, connections across themes, and gaps
- All inference runs against [Ollama](https://ollama.com) on your own machine.
  Article text goes from your browser straight to `localhost`; the server never
  sees it, and there are no API keys or usage costs.

**Everywhere**
- Phone layout with a bottom bar, a save sheet with one-tap paste, and a
  save page that saves first and lets you tag afterwards
- Tag suggestions as you type, a "did you mean" check for near-misspellings,
  and **Tidy tags** to merge existing duplicates (case, hyphens, typos)
- PWA with Android share-target support (see [EXTENSIONS.md](EXTENSIONS.md)
  for Firefox on Android, which does not support share targets itself)
- Chrome and Firefox extensions, plus a bookmarklet
- Dark and light themes

## Setup

See **[SETUP.md](SETUP.md)** for step-by-step instructions covering both
deployment options.

The fastest way, if you have [Claude Code](https://claude.com/claude-code):
clone this repository, open it in Claude Code, and say *"Read SETUP.md and set
up Keeper for me."*

To try it locally without any account:

```bash
npm install
cp wrangler.toml.example wrangler.toml
echo 'KEEPER_TOKEN=local-dev-token' > .dev.vars   # see note below
npx wrangler d1 migrations apply keeper-db --local
npx wrangler dev          # http://localhost:8787
```

Sign in at `http://localhost:8787` with `local-dev-token`.

(Local mode ignores the placeholders inside `wrangler.toml`, but the file has to
exist — it is gitignored, so it is not in a fresh clone. `.dev.vars` is wrangler's
local-secrets file and is gitignored too.)

The API **fails closed**: with no `KEEPER_TOKEN` it returns `503` rather than
serving your library unauthenticated, so a token is needed even locally. To skip
the login screen during development instead, uncomment
`ALLOW_UNAUTHENTICATED = "true"` in `wrangler.toml` — never on a deployed
instance.

```bash
npm test    # node --test test/*.test.mjs — no build, no extra dependencies
```

## Your data

One deployment serves one person. There is no multi-user mode, no shared
storage, and no telemetry.

Your articles live in a Cloudflare D1 database in your own account (or in a
local SQLite file). Zotero credentials are stored in that same database, not in
your browser. The API is protected by a single token you generate yourself, sent
as an `Authorization: Bearer` header.

If that token is missing, the API refuses every request with `503` — it will not
fall back to serving your library openly, so a secret that fails to deploy shows
up as a broken app rather than a silent leak.

The frontend loads no third-party code: DOMPurify and pdf.js are vendored in
`public/vendor/`, so nothing is fetched from a CDN at runtime.

## Architecture

Vanilla JavaScript frontend with **no build step** — files in `public/` are
served exactly as written, so any change is one `wrangler deploy` away from
being live.

```
src/            Worker: Hono router, D1 access, content extraction, Zotero client
public/         Frontend: HTML, CSS, JS, served as static assets
public/vendor/  DOMPurify + pdf.js, vendored (no CDN at runtime)
migrations/     D1 schema migrations
extensions/     Chrome and Firefox browser extensions
test/           node --test suites, no dependencies
```

- **Runtime**: Cloudflare Workers + [Hono](https://hono.dev)
- **Database**: Cloudflare D1 (SQLite) with FTS5 full-text search
- **Extraction**: `linkedom` + `@mozilla/readability`
- **AI**: Ollama, called client-side

[CLAUDE.md](CLAUDE.md) documents the architecture in depth, along with the
Workers-specific constraints worth knowing before you change anything.
[SECURITY.md](SECURITY.md) records the security review, what each fix changed,
and what is deliberately still open.

## License

MIT — see [LICENSE](LICENSE).
