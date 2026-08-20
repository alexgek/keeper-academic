# Saving to Keeper — Extensions, Mobile and Bookmarklet

Keeper's web UI can save articles by pasting a URL, but most saving happens
while you are already reading something. This document covers the quicker
routes.

All of them need two things: your **Keeper URL** (from `npx wrangler deploy`,
e.g. `https://keeper.your-subdomain.workers.dev`) and your **access token**
(the `KEEPER_TOKEN` you set during setup). See [SETUP.md](SETUP.md) if you
don't have those yet.

---

## Browser extensions

One click saves the current tab, with optional tags, without leaving the page.
Chrome and Firefox versions are functionally identical.

### Firefox

1. Go to `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on**
3. Select `extensions/firefox/manifest.json`

Temporary add-ons are removed when Firefox restarts. To install permanently the
extension needs to be signed through
[addons.mozilla.org](https://addons.mozilla.org), or you can use Firefox
Developer Edition with `xpinstall.signatures.required` set to `false`.

### Chrome, Edge, Brave

1. Go to `chrome://extensions/`
2. Enable **Developer mode**
3. Click **Load unpacked** and select the `extensions/chrome/` folder

Unpacked extensions persist across restarts.

### Configure it (required)

The extension ships with no server URL — it cannot know yours. Open the
extension's **Options** and enter:

- **Server URL** — your Keeper URL, with no trailing slash
- **Auth token** — your `KEEPER_TOKEN`

The token is stored in the browser's extension storage. Saving will fail with a
prompt to configure the extension until both are set.

### Using it

Click the Keeper icon on any page. Optionally type comma-separated tags, then
**Save**. The extension sends the URL; the server fetches and extracts the
content.

---

## Mobile

Because Keeper runs on Workers, your phone reaches it at the same URL as your
laptop — no local network configuration, no port forwarding, no tunnel.

### Install as an app

Open your Keeper URL on the phone and use **Add to Home Screen** (Share menu on
iOS, browser menu on Android). Keeper includes a PWA manifest, so it launches
full-screen with its own icon and no browser chrome.

### Share to Keeper (Android)

Keeper registers as a share target. Share a link from any app and pick Keeper
to save it.

### Quick save page

`/mobile.html` is a lightweight standalone save page with quick-tag buttons —
useful as its own home-screen shortcut if you mostly save rather than read on
your phone.

---

## Bookmarklet

Works everywhere, including browsers with no extension support (notably Safari
and iOS). Visit `/bookmarklet.html` on your deployment for the generated link
and drag it to your bookmarks bar. Click it on any page to save that page.

On mobile, save it as a bookmark and then invoke it by typing its name in the
address bar.

---

## Which to use

| | Extension | Bookmarklet | Mobile PWA |
|---|---|---|---|
| Add tags while saving | Yes | No | Yes |
| Setup effort | Medium | Low | Low |
| Desktop Safari / iOS | No | Yes | Yes |
| Best for | Everyday desktop saving | Occasional saving, odd browsers | Phone |

A good default: the extension on your main desktop browser, the PWA on your
phone, and the bookmarklet as a fallback.

---

## Security notes

- The token is a **password equivalent** — it grants full read and write access
  to your library. Store it in a password manager.
- Don't install the extensions in a browser profile you share.
- All traffic to a deployed instance is over HTTPS.
- To revoke access, set a new token with
  `npx wrangler secret put KEEPER_TOKEN`, redeploy, and update it in each
  client. The old token stops working immediately.

---

## Troubleshooting

**"Set your Keeper server URL in the extension options first"**
Expected until you configure the extension. Open its Options page.

**Saving fails with 401 Unauthorized**
The token in the extension doesn't match `KEEPER_TOKEN`. Watch for a trailing
space or newline when pasting.

**Saving fails with a network error**
Check the server URL for a typo or a trailing slash, and confirm the URL loads
in a normal tab.

**The article saves but has no content**
Normal for sites that block automated extraction. The URL, title and source are
still saved. For academic papers, use **Upload PDF** in the reader.

**Extension icon doesn't appear**
Chrome may have collapsed it into the puzzle-piece menu — pin it from there.
