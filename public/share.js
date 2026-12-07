// Pulling a link out of whatever the phone hands over.
//
// Android share sheets are inconsistent about where the link goes: some apps
// fill the Web Share Target `url` field, many put it in `text`, often as
// "Article title https://…" or "Read this: https://… via @someone". The
// clipboard is the same story. extractUrl() finds the first http(s) URL in any
// of that and returns it, or '' if there is none.
//
// Plain script attaching `KeeperShare` to globalThis, like tagtools.js.
(function (root) {
  'use strict';

  // Characters that commonly trail a URL in prose but are rarely part of it.
  const TRAILING = /[)\].,;:!?'"’”»>]+$/;

  function extractUrl(...candidates) {
    for (const raw of candidates) {
      if (raw == null) continue;
      const text = String(raw).trim();
      if (!text) continue;
      const match = text.match(/https?:\/\/[^\s<>"'`]+/i);
      if (!match) continue;
      let url = match[0];
      // Keep a closing bracket that balances an opening one inside the URL
      // (Wikipedia-style "Foo_(bar)"); strip it otherwise.
      while (TRAILING.test(url)) {
        const last = url[url.length - 1];
        if (last === ')' && (url.match(/\(/g) || []).length >= (url.match(/\)/g) || []).length) break;
        url = url.slice(0, -1);
      }
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
      } catch { /* not a URL after all; try the next candidate */ }
    }
    return '';
  }

  root.KeeperShare = { extractUrl };
})(typeof globalThis !== 'undefined' ? globalThis : window);
