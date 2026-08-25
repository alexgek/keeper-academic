# Keeper — Setup Guide

This guide is written to be followed **either by you or by Claude Code**. If you
are using Claude Code, open this repository in it and say:

> Read SETUP.md and set up Keeper for me. Ask me for anything you need.

Every step lists the command, what it should print, and how to check it worked.
Do the steps in order — later steps depend on earlier ones.

---

## What you are setting up

Keeper is a personal read-later library with academic reading features. Nothing
is shared and there is no multi-user mode: **one deployment = one person's
library.** Your articles live in your own Cloudflare D1 database, which nobody
else can read.

There are two ways to run it:

| | **Cloudflare Workers** (recommended) | **Local only** |
|---|---|---|
| Reachable from phone/other devices | Yes | No |
| Cost | Free tier is ample | Free |
| Needs a Cloudflare account | Yes | No |
| Data stored | Cloudflare D1 (your account) | A local SQLite file |
| Good for | Everyday use | Trying it out, development |

Start with **Part A** for a real deployment, or **Part B** to try it locally
first. Part B needs no account and takes about two minutes.

---

## Getting the code

**You do not need a GitHub account.** This repository is public, so the code can
be downloaded by anyone, no sign-in and no `git` knowledge required. Pick
whichever of these suits you:

**If you are using Claude Code, just let it fetch the code.** Make an empty
folder, open Claude Code in it, and say:

> Clone https://github.com/alexgek/keeper-academic.git into this folder, then
> read SETUP.md and set up Keeper for me.

It runs the download itself and continues into the setup below. This is the
shortest path and needs nothing from you but answers to its questions.

**Or download a ZIP.** Open
<https://github.com/alexgek/keeper-academic>, click the green **Code** button,
choose **Download ZIP**, and unzip it. No account, no git.

**Or clone it yourself**, if you already use git:

```bash
git clone https://github.com/alexgek/keeper-academic.git
cd keeper-academic
```

A GitHub account only becomes useful later, if you want to track your own
changes or pull in updates — it is not needed to run Keeper.

---

## Prerequisites

- **Node.js 18 or newer** — check with `node --version`. If that errors, install
  from <https://nodejs.org> (the LTS build).
- **A Cloudflare account** (free) — needed only for Part A, and it is the one
  account you cannot avoid if you want Keeper reachable from your phone. Sign up
  at <https://dash.cloudflare.com/sign-up>. No card required; the free tier
  covers this comfortably.
- **Ollama** (optional) — for AI summaries, runs locally. <https://ollama.com>
- **A Zotero account** (optional) — for importing papers. If you already use
  Zotero, you have one.

Part B (running locally) needs **no accounts at all** — Node.js and nothing else.

Install dependencies first, for either part:

```bash
npm install
```

*Check:* completes without errors and creates a `node_modules/` directory.

---

## Part A — Deploy to Cloudflare Workers

### A1. Log in to Cloudflare

```bash
npx wrangler login
```

This opens a browser window to authorise Wrangler. It is a one-time step: the
session is saved in `~/.config/.wrangler` and every later `wrangler` command,
including `npx wrangler deploy`, uses it automatically with no token in the
command line.

*Check:* `npx wrangler whoami` prints your account email and account ID.

> **The login is per-machine.** It is not part of the repository and is not
> inherited by a fresh clone, a CI runner, or a cloud/remote coding session —
> those report "not authenticated" until logged in separately. If you are using
> Claude Code **on the web** rather than on your own machine, it cannot complete
> a browser login, so run deploys locally, or give that environment its own API
> token (below).
>
> On a machine with no browser, create an API token at
> <https://dash.cloudflare.com/profile/api-tokens> using the **Edit Cloudflare
> Workers** template, and supply it as a `CLOUDFLARE_API_TOKEN` environment
> variable set outside the repository — in your shell profile or your
> environment's secret configuration. Never paste it into a committed file, and
> avoid typing it inline as `CLOUDFLARE_API_TOKEN=<token> npx wrangler ...`:
> Claude Code stores approved commands verbatim, so an inline token ends up
> saved in `.claude/settings.local.json`.

### A2. Create your database

```bash
npx wrangler d1 create keeper-db
```

*Check:* it prints a block containing `database_id = "..."` with a UUID.

### A3. Create and fill in `wrangler.toml`

The repository ships `wrangler.toml.example`, a template. Your real config is
`wrangler.toml`, which is deliberately **not** in the repository — it holds
values specific to your account. Create it by copying the template:

```bash
cp wrangler.toml.example wrangler.toml
```

Then open `wrangler.toml` and replace the two placeholders:

- `REPLACE_WITH_YOUR_D1_DATABASE_ID` → the `database_id` from step A2
- `REPLACE_WITH_YOUR_EMAIL` → your real email address

The email is sent to [Unpaywall](https://unpaywall.org) when Keeper looks for
open-access copies of papers. Their API **rejects fake addresses** with an HTTP
422 error, so use a working one. Your institutional address is fine.

*Check:* `grep REPLACE_WITH wrangler.toml` returns nothing.

`wrangler.toml` is gitignored, so these values stay on your machine and survive
every future `git pull` — there is nothing to redo before or after a deploy.

### A4. Create the database tables

```bash
npx wrangler d1 migrations apply keeper-db --remote
```

*Check:* it lists migrations `0001`, `0002`, `0003` as applied. Confirm with:

```bash
npx wrangler d1 execute keeper-db --remote --command "SELECT name FROM sqlite_master WHERE type='table'"
```

You should see `articles`, `tags`, `article_tags`, `articles_fts`,
`article_insights` and `settings`.

### A5. Set your access password

Keeper's API is protected by a single shared token that acts as your password.
Generate a strong random one:

```bash
openssl rand -base64 32
```

Copy the output, then store it as a Cloudflare secret:

```bash
npx wrangler secret put KEEPER_TOKEN
```

Paste the value when prompted. **Save it in your password manager** — you will
type it once in the browser, and again in each browser extension.

> If `KEEPER_TOKEN` is never set, the API refuses every request with `503`
> rather than serving your library openly — so a forgotten secret shows up as a
> broken app, not a silent leak. Always set it for a deployed instance.

*Check:* `npx wrangler secret list` shows `KEEPER_TOKEN`.

### A6. Deploy

```bash
npx wrangler deploy
```

*Check:* it prints a URL like `https://keeper.<your-subdomain>.workers.dev`.
Open it — you should get a login screen. Paste your token from step A5 and you
should land in an empty library.

Your instance is live. Everything below is optional.

---

## Part B — Run locally

No Cloudflare account needed. Wrangler emulates Workers and D1 on your machine.

```bash
npm install
cp wrangler.toml.example wrangler.toml
npx wrangler d1 migrations apply keeper-db --local
npx wrangler dev
```

Open <http://localhost:8787>.

Notes:

- The `cp` step is required: wrangler will not start without a `wrangler.toml`.
  Local mode ignores the `database_id` inside it, though, so you can leave both
  placeholders exactly as they are.
- The API **fails closed**: with no `KEEPER_TOKEN` it returns `503` for every
  request rather than serving your library openly. Two ways to develop:
  - **With auth (recommended, matches production).** Put a token in `.dev.vars`,
    wrangler's gitignored local-secrets file, and sign in with it:
    ```bash
    echo 'KEEPER_TOKEN=local-dev-token' > .dev.vars
    ```
  - **Without auth.** Add `ALLOW_UNAUTHENTICATED = "true"` under `[vars]` in
    `wrangler.toml`. This bypasses authentication entirely and there is no login
    screen. Development only — don't expose the port, and never set it on a
    deployed Worker.
- Data is stored under `.wrangler/state/` and is separate from any deployed
  instance. There is no sync between local and deployed.

---

## Optional: AI insights with Ollama

Keeper can generate summaries, key points and suggested tags for saved
articles, and an academic variant (methodology, findings, limitations,
relevance) for papers imported from Zotero.

This runs entirely on your own machine. **The browser talks directly to Ollama
on `localhost`** — article text is never sent to Keeper's server or to any
cloud AI service. There are no API keys and no per-use costs.

### Install a model

```bash
# Install Ollama from https://ollama.com, then:
ollama pull llama3.1:8b
```

Any instruction-following model works. Larger models write better summaries but
need more memory; `llama3.1:8b` is a reasonable starting point on a laptop with
16 GB of RAM.

### Allow the browser to reach Ollama

Ollama refuses cross-origin requests by default, so it must be told to accept
them from your Keeper page:

**macOS** — the menu-bar app reads its environment from launchd, *not* from
your shell, so `export OLLAMA_ORIGINS=...` in a terminal has no effect:

```bash
launchctl setenv OLLAMA_ORIGINS "*"
# then quit and reopen the Ollama app
```

To make it survive reboots, create a small LaunchAgent at
`~/Library/LaunchAgents/com.yourname.ollama-origins.plist` with `RunAtLoad`
that runs that same `launchctl setenv` command at login.

**Linux / Windows** — set `OLLAMA_ORIGINS="*"` in the environment that starts
the Ollama service, then restart it.

*Check:* open Keeper, click **AI Settings**, and look for a green connection
dot and a populated model dropdown. A red dot almost always means
`OLLAMA_ORIGINS` has not taken effect.

> If `ollama serve` reports "address already in use", the app is already
> running as a background service. Check with
> `lsof -nP -iTCP:11434 -sTCP:LISTEN` rather than starting a second copy.

### Tuning

In **AI Settings** you can set the server URL, the model, the context size, and
`num_predict` (maximum output length). Lowering `num_predict` speeds up
generation noticeably on constrained hardware. It defaults to 1024; `0` means
unlimited, which is best avoided — an unbounded reasoning model can grow its
cache until memory runs out.

If the model you configured is later removed from Ollama, Keeper notices before
generating and falls back to another installed one, telling you which it picked
rather than failing.

---

## Optional: import from Pocket

If you are arriving from Pocket, bring your library with you. Keeper accepts
Pocket's own export files — no API key and no account linking.

1. Export from Pocket (**Settings → Export**). You get a CSV, or an HTML file
   from older exports; both work.
2. Open the file in a text editor and copy its entire contents.
3. In Keeper, click **Import**, choose **CSV Format** or **HTML Format** to
   match your file, paste, and click **Import**.

What happens to each row:

- **Tags are preserved.** Pocket stores them pipe-separated; Keeper recreates
  each one.
- **URLs you already have are skipped**, so re-running an import is safe and
  will not create duplicates.
- **Each article is fetched and extracted** as if you had saved it by hand. Where
  a site blocks that, the entry is still created with its URL, title and source —
  the same graceful fallback used everywhere else.

The import reports how many items were imported, skipped and failed when it
finishes.

> **Large exports take a while.** Every article is fetched one at a time, so a
> library of thousands of items is a long single request and may time out. If
> that happens, split the CSV into a few hundred lines at a time (keeping the
> header row on each chunk) and import them in batches.

---

## Optional: Zotero import

Keeper can pull items from your Zotero library, with their metadata, abstracts,
and where available their full text.

1. Create an API key at <https://www.zotero.org/settings/keys> — "Create new
   private key", allow read access to your library. Copy the key and note your
   **userID**, shown on the same page.
2. In Keeper, open **Zotero Settings**, paste both values, and click **Test
   connection**.

Credentials are stored server-side in your own D1 database, not in the browser.

Import works in three modes, each previewing items before anything is saved:

- **Date range** — filters by when items were *added* to Zotero
  (`dateAdded`), not by publication date. Best for "pull in what I've added
  since last month".
- **Collection** — browse your collections and pick one.
- **Search** — search your library by title/author/text.

Imports are de-duplicated against what you already have, so re-running an
import is safe.

### Getting full text of papers

For a Zotero item with a DOI, the reader shows two buttons:

- **Fetch full text** tries, in order: Unpaywall open-access copies, direct DOI
  resolution, Semantic Scholar, Zotero's own full-text index, and any
  cloud-synced PDF attachment.
- **Upload PDF** extracts the text in your browser and sends just the text.

Be aware that **automatic fetching usually fails for paywalled papers.**
Publisher sites (Taylor & Francis, Elsevier, and others) block server-side
requests or serve JavaScript-rendered pages with no extractable text. Uploading
the PDF is the reliable route, and it is the one to reach for first with
subscription content. Note also that Zotero's API cannot serve PDFs that exist
only in your local Zotero folder — the file must be synced to Zotero storage.

---

## Optional: saving from your browser and phone

- **Browser extensions** — load `extensions/chrome/` or `extensions/firefox/`
  as an unpacked extension, then open its options and enter your Keeper URL and
  your `KEEPER_TOKEN`. See [EXTENSIONS.md](EXTENSIONS.md).
- **Bookmarklet** — visit `/bookmarklet.html` on your deployment.
- **Phone** — open your Keeper URL and use "Add to Home Screen". Keeper is a
  PWA and registers as an Android share target, so you can share links to it
  from other apps.

---

## Updating and customising

Keeper has **no build step** — the frontend is plain HTML, CSS and JavaScript
served as-is from `public/`. Edit a file, run `npx wrangler deploy`, and the
change is live. This makes it unusually easy to modify with Claude Code: ask it
to change something, and it can edit and redeploy directly.

Read [CLAUDE.md](CLAUDE.md) before making changes — it documents the
architecture and a number of non-obvious constraints of the Workers runtime
that will otherwise waste your time.

To change the database schema, add a numbered file to `migrations/` and apply
it with `npx wrangler d1 migrations apply keeper-db --remote`.

---

## Troubleshooting

**Wrangler says it cannot find a configuration file**
There is no `wrangler.toml` yet — it is not in the repository by design. Run
`cp wrangler.toml.example wrangler.toml` and fill it in (step A3).

**Deploy fails with a D1 binding or UUID error**
`wrangler.toml` still has the placeholder `database_id`. Redo steps A2–A3.

**Login screen rejects your token**
The value must match the `KEEPER_TOKEN` secret exactly — watch for a trailing
newline or a space introduced when copying. Re-set it with
`npx wrangler secret put KEEPER_TOKEN` and redeploy.

**Every request fails with 503 "Server misconfigured"**
`KEEPER_TOKEN` is not set. Do step A5 and redeploy. (The API fails closed on a
missing secret, so this is the app telling you the secret did not survive the
deploy — not a bug.)

**No login screen appears on a deployed instance**
`ALLOW_UNAUTHENTICATED` is set on the deployed Worker, so the API is open to
anyone with the URL. Remove it from `wrangler.toml` and redeploy.

**AI features show a red dot / "connection failed"**
`OLLAMA_ORIGINS` is not set in the environment Ollama actually runs in. On
macOS this is the most common single problem — see the `launchctl` note above.

**An article saves but has no content**
Expected for some sites. Many publishers return 403 to server-side fetches.
Keeper still saves the URL, title and site so the entry isn't lost; use
**Upload PDF** for papers.

**"Fetch full text" fails on a paywalled paper**
Also expected — see the note above. Download the PDF and use **Upload PDF**.

**Search returns nothing you expect**
Clear any active tag, source or view filters first; they combine with the
search. D1 does not support triggers, so the full-text index is maintained in
application code — if it ever looks out of date, re-saving the article rebuilds
its entry.
