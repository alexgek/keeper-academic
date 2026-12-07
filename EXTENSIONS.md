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

**Firefox for Android.** The manifest declares Android support
(`browser_specific_settings.gecko_android`), so the same extension runs there:
on a page, open the Firefox menu → **Extensions** → **Keeper** to get the save
popup. Release Firefox on Android only installs **signed** add-ons. Signing for
your own use is free: create an addons.mozilla.org account, then run
`npx web-ext sign --channel=unlisted` in `extensions/firefox/` with your AMO API
credentials. That gives you an `.xpi` that is never listed publicly. How you
then install that file on the phone depends on your Firefox version (recent
versions offer **Install extension from file** in the hidden debug menu, opened
by tapping the Firefox logo in *Settings → About Firefox* several times). Check
Mozilla's current instructions rather than relying on this paragraph.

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

On a phone the library has a bottom bar (List, Favourites, **Save**, Archive,
Tags & more). **Save** opens a sheet with a one-tap **Paste** button and the tag
field.

### The save page: save first, tag after

`/mobile.html` saves a link **the moment it arrives**, from a share, the
bookmarklet or the clipboard. You then add tags to the saved article while
the server is still fetching the page. **Undo save** removes it again if the
share was a mistake. If the link is already in your library, the tags go onto
the existing entry. Links that arrive before you have logged in are kept and
saved once you have.

### Firefox on Android: the shortest routes

Firefox for Android does **not** support Web Share Targets, so Keeper cannot
appear in Firefox's own share menu as a web page. Three routes, fastest first:

1. **Install Keeper with Chrome, share from Firefox.** Open your Keeper URL in
   Chrome, log in, and choose **Install app** (not just *Add to Home screen*).
   Chrome turns it into a real Android app, which appears in the system share
   sheet. Firefox uses that same sheet, so in Firefox: long-press a link (or
   menu → **Share**) → **Keeper** → tap tags → **Done**. You must log in once
   *inside the installed app*, since it keeps its own storage. If Chrome only
   offers *Add to Home screen*, the app was not installed as an Android app and
   will not appear in the share sheet.
2. **Copy, tap, paste.** In Firefox, open `/mobile.html` and use menu → **Add
   to Home screen**. Then saving is: long-press link → **Copy link**, tap the
   home-screen icon, tap **Paste link and save**. Firefox asks you to confirm the
   first clipboard read with a small *Paste* bubble. That is the browser's
   permission check.
3. **The Firefox extension**, signed as described above: menu → Extensions →
   Keeper.

The share sheet places the link inconsistently (`url`, `text`, or
"Title https://…"). `public/share.js` pulls the first http(s) URL out of
whichever field has one.

---

## Bookmarklet

Works everywhere, including browsers with no extension support (notably Safari
and iOS). Visit `/bookmarklet.html` on your deployment for the generated link
and drag it to your bookmarks bar. Click it on any page to save that page.

On mobile, save it as a bookmark and then invoke it by typing its name in the
address bar (this works in Chrome for Android; Firefox for Android does not
reliably run `javascript:` bookmarks, so use one of the routes above there).
The bookmarklet opens the save page, which saves immediately.

---

## Which to use

| | Extension | Bookmarklet | Mobile PWA |
|---|---|---|---|
| Add tags while saving | Yes | Yes (on the save page) | Yes |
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
