// Keeper - Cloudflare Workers entry point
// Replaces Express server with Hono router on Workers

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createArticleDb, createTagDb, createInsightsDb, createSettingsDb, NOTE_MAX_LENGTH, PROFILE_KEY, PROFILE_MAX_LENGTH } from './database.js';
import { fetchArticle } from './fetcher.js';
import { createZoteroClient, mapZoteroItem } from './zotero.js';
import { isPublicHttpUrl, safeFetch } from './urlguard.js';
import { textToHtml } from './html.js';

const app = new Hono();

// Security headers
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  // KEEP IN SYNC with public/_headers, which carries the same policy for static
  // assets. Asset requests never reach this Worker, so neither file covers the
  // other. img-src allows https: because saved article bodies embed remote
  // images; connect-src allows the default Ollama origins (a custom Ollama URL
  // set in AI Settings needs adding to both files).
  c.header('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self' http://localhost:11434 http://127.0.0.1:11434",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'"
  ].join('; '));
});

// CORS — restrict to this Worker's own origin and local dev.
// Derived from the incoming request, so no per-deployment configuration is
// needed. Set ALLOWED_ORIGINS in wrangler.toml (comma-separated) to permit
// extra origins, e.g. a custom domain.
app.use('/api/*', cors({
  origin: (origin, c) => {
    if (!origin) return origin; // same-origin or non-browser
    // Browser extensions call the API from their own opaque origin. Allow the
    // extension schemes: CORS is not the security boundary here (bearer token,
    // no cookies, so nothing is CSRF-reachable), and without this the popup's
    // JSON preflight fails and saving from the extension cannot work at all.
    if (/^(chrome-extension|moz-extension|safari-web-extension):\/\//.test(origin)) return origin;
    const allowed = new Set(['http://localhost:8787']);
    try { allowed.add(new URL(c.req.url).origin); } catch { /* ignore */ }
    for (const extra of (c.env.ALLOWED_ORIGINS || '').split(',')) {
      const trimmed = extra.trim();
      if (trimmed) allowed.add(trimmed);
    }
    return allowed.has(origin) ? origin : null;
  }
}));

// Failed-auth throttle.
//
// Per-isolate memory only. Workers isolates are ephemeral and there is at least
// one per colo, so this raises the cost of online token guessing without being
// a guarantee — an attacker who spreads attempts across colos or waits out an
// isolate recycle gets a fresh budget. The real control is a Cloudflare Rate
// Limiting rule on /api/*; see SECURITY.md. This is the part that lives in code.
const AUTH_WINDOW_MS = 60_000;
const AUTH_MAX_FAILURES = 10;
const AUTH_TRACKER_CAP = 10_000;
const failedAuth = new Map();

function throttleState(key, now) {
  const entry = failedAuth.get(key);
  if (!entry || entry.resetAt <= now) return null;
  return entry;
}

function recordAuthFailure(key, now) {
  // Bound memory: an attacker rotating source IPs would otherwise grow this
  // map without limit. Drop expired entries first, then the oldest.
  if (failedAuth.size >= AUTH_TRACKER_CAP) {
    for (const [k, v] of failedAuth) {
      if (v.resetAt <= now) failedAuth.delete(k);
    }
    while (failedAuth.size >= AUTH_TRACKER_CAP) {
      failedAuth.delete(failedAuth.keys().next().value);
    }
  }
  const entry = throttleState(key, now) || { count: 0, resetAt: now + AUTH_WINDOW_MS };
  entry.count += 1;
  failedAuth.set(key, entry);
}

// Auth middleware - checks KEEPER_TOKEN secret
app.use('/api/*', async (c, next) => {
  const token = c.env.KEEPER_TOKEN;

  if (!token) {
    // Fail CLOSED. A missing secret used to mean "no auth required", so a
    // deploy that lost KEEPER_TOKEN served the entire library to anyone with
    // the URL — silently, since the homepage looks identical either way. That
    // is exactly the failure the deploy checklist tells you to curl for, and
    // it should not depend on remembering to curl. Local development opts in
    // explicitly via ALLOW_UNAUTHENTICATED.
    if (c.env.ALLOW_UNAUTHENTICATED === 'true') return next();
    console.error('[auth] KEEPER_TOKEN is not set — refusing all API requests.');
    return json({
      error: 'Server misconfigured: KEEPER_TOKEN is not set. Run `npx wrangler secret put KEEPER_TOKEN`, or set ALLOW_UNAUTHENTICATED = "true" for local development.'
    }, 503);
  }

  const now = Date.now();
  const clientKey = c.req.header('CF-Connecting-IP') || 'unknown';
  const throttled = throttleState(clientKey, now);
  if (throttled && throttled.count >= AUTH_MAX_FAILURES) {
    return new Response(JSON.stringify({ error: 'Too many failed attempts. Try again later.' }), {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Retry-After': String(Math.ceil((throttled.resetAt - now) / 1000))
      }
    });
  }

  // Require the scheme explicitly. `.replace('Bearer ', '')` also accepted a
  // bare token with no prefix, and would strip the substring from anywhere in
  // the header.
  const authHeader = c.req.header('Authorization') || '';
  const providedToken = authHeader.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length)
    : null;

  if (!providedToken || !timingSafeEqual(providedToken, token)) {
    recordAuthFailure(clientKey, now);
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  failedAuth.delete(clientKey);
  return next();
});

// Constant-time string comparison, so a wrong token cannot be narrowed down by
// timing the response. Compares full length regardless of where it diverges.
function timingSafeEqual(a, b) {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  let diff = aBytes.length ^ bBytes.length;
  const max = Math.max(aBytes.length, bBytes.length);
  for (let i = 0; i < max; i++) {
    diff |= (aBytes[i] || 0) ^ (bBytes[i] || 0);
  }
  return diff === 0;
}

// Helper to get DB instances from env
function getDb(c) {
  const db = c.env.DB;
  return {
    articleDb: createArticleDb(db),
    tagDb: createTagDb(db),
    insightsDb: createInsightsDb(db),
    settingsDb: createSettingsDb(db)
  };
}

// JSON response helper
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

// Safe error response — log details server-side, return generic message to client
function errorResponse(error, context = '') {
  console.error(`[${context}]`, error.message, error.stack);
  return json({ error: 'An internal error occurred.' }, 500);
}

// --- Article routes ---

// List articles
app.get('/api/articles', async (c) => {
  try {
    const { articleDb } = getDb(c);
    const url = new URL(c.req.url);
    const filters = {
      done: url.searchParams.get('done') === 'true' ? true : url.searchParams.get('done') === 'false' ? false : undefined,
      favorite: url.searchParams.get('favorite') === 'true' ? true : undefined,
      tag: url.searchParams.get('tag') || undefined,
      source: url.searchParams.get('source') || undefined,
      readingStatus: url.searchParams.get('readingStatus') || undefined,
      hasNote: url.searchParams.get('hasNote') === 'true' ? true : undefined,
      limit: url.searchParams.get('limit') ? Math.min(Math.max(parseInt(url.searchParams.get('limit')) || 50, 1), 1000) : undefined
    };
    const articles = await articleDb.list(filters);
    return json(articles);
  } catch (error) {
    return errorResponse(error);
  }
});

// Get articles in a date range (for Range Vibe)
// Sidebar counts: My list, Done, Favourites
app.get('/api/articles/counts', async (c) => {
  try {
    const { articleDb } = getDb(c);
    return json(await articleDb.counts());
  } catch (error) {
    return errorResponse(error);
  }
});

app.get('/api/articles/range', async (c) => {
  try {
    const { insightsDb } = getDb(c);
    const url = new URL(c.req.url);
    const start = parseInt(url.searchParams.get('start'), 10);
    const end = parseInt(url.searchParams.get('end'), 10);
    // Number.isFinite, not falsiness — start=0 is a valid epoch timestamp.
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return json({ error: 'start and end timestamps required' }, 400);
    }
    const articles = await insightsDb.getArticlesInRange(start, end);
    return json(articles);
  } catch (error) {
    return errorResponse(error);
  }
});

// Search articles
app.get('/api/articles/search', async (c) => {
  try {
    const { articleDb } = getDb(c);
    const query = new URL(c.req.url).searchParams.get('q');
    if (!query) {
      return json({ error: 'Search query required' }, 400);
    }
    const articles = await articleDb.search(query);
    return json(articles);
  } catch (error) {
    return errorResponse(error);
  }
});

// Get single article
app.get('/api/articles/:id', async (c) => {
  try {
    const { articleDb } = getDb(c);
    const article = await articleDb.findById(parseInt(c.req.param('id')));
    if (!article) {
      return json({ error: 'Article not found' }, 404);
    }
    return json(article);
  } catch (error) {
    return errorResponse(error);
  }
});

// Save new article
app.post('/api/articles', async (c) => {
  try {
    const { articleDb, tagDb } = getDb(c);
    const body = await c.req.json();
    const { url, tags, source } = body;
    const note = typeof body.note === 'string' ? body.note : undefined;
    if (note !== undefined && note.length > NOTE_MAX_LENGTH) {
      return json({ error: `Note is too long (max ${NOTE_MAX_LENGTH} characters)` }, 400);
    }

    // Direct article creation (for vibe entries and other non-URL sources)
    if (source === 'vibe') {
      const articleId = await articleDb.create({
        url: `keeper://vibe/${crypto.randomUUID()}`,
        title: body.title,
        content: body.content || '',
        excerpt: body.excerpt || '',
        author: null,
        siteName: 'Range Vibe',
        wordCount: 0,
        readingTime: 0,
        source: 'vibe'
      });

      if (tags && Array.isArray(tags)) {
        for (const tag of tags) {
          if (tag.trim()) {
            await tagDb.addToArticle(articleId, tag.trim());
          }
        }
      }

      const savedArticle = await articleDb.findById(articleId);
      return json(savedArticle, 201);
    }

    if (!url) {
      return json({ error: 'URL is required' }, 400);
    }

    if (!isPublicHttpUrl(url)) {
      return json({ error: 'Invalid URL. Only public HTTP(S) URLs are allowed.' }, 400);
    }

    const existing = await articleDb.findByUrl(url);
    if (existing) {
      return json({ error: 'Article already exists', id: existing.id }, 409);
    }

    const article = await fetchArticle(url);
    const articleId = await articleDb.create({ ...article, note });

    if (tags && Array.isArray(tags)) {
      for (const tag of tags) {
        if (tag.trim()) {
          await tagDb.addToArticle(articleId, tag.trim());
        }
      }
    }

    const savedArticle = await articleDb.findById(articleId);
    return json(savedArticle, 201);
  } catch (error) {
    return errorResponse(error);
  }
});

// Update article
app.patch('/api/articles/:id', async (c) => {
  try {
    const { articleDb } = getDb(c);
    const { title, favorite } = await c.req.json();
    const id = parseInt(c.req.param('id'));
    await articleDb.update(id, { title, favorite });
    const article = await articleDb.findById(id);
    return json(article);
  } catch (error) {
    return errorResponse(error);
  }
});

// Delete article
// Your take on an article: { note } sets it, an empty string or null clears it.
app.put('/api/articles/:id/note', async (c) => {
  try {
    const { articleDb } = getDb(c);
    const id = parseInt(c.req.param('id'));
    const body = await c.req.json().catch(() => ({}));
    if (body.note !== null && typeof body.note !== 'string') {
      return json({ error: 'note must be a string or null' }, 400);
    }
    if (typeof body.note === 'string' && body.note.length > NOTE_MAX_LENGTH) {
      return json({ error: `Note is too long (max ${NOTE_MAX_LENGTH} characters)` }, 400);
    }
    const existing = await articleDb.findById(id);
    if (!existing) return json({ error: 'Article not found' }, 404);
    await articleDb.updateNote(id, body.note);
    return json(await articleDb.findById(id));
  } catch (error) {
    return errorResponse(error);
  }
});

app.delete('/api/articles/:id', async (c) => {
  try {
    const { articleDb } = getDb(c);
    await articleDb.delete(parseInt(c.req.param('id')));
    return new Response(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
});

// --- Tag routes ---

// Collapse whitespace and cap length. Matches normalizeTag() in
// public/tagtools.js; returns '' for anything that is not a usable name.
const MAX_TAG_LENGTH = 64;
function cleanTagName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_LENGTH);
}

app.get('/api/tags', async (c) => {
  try {
    const { tagDb } = getDb(c);
    const tags = await tagDb.list();
    return json(tags);
  } catch (error) {
    return errorResponse(error);
  }
});

// Merge one tag into another across the whole library (or rename it, if the
// target does not exist). Used by "Tidy tags" to fold misspellings and case
// variants into the spelling you keep.
app.post('/api/tags/merge', async (c) => {
  try {
    const { tagDb } = getDb(c);
    const body = await c.req.json();
    const from = typeof body.from === 'string' ? body.from : '';
    const to = cleanTagName(body.to);
    if (!from || !to) {
      return json({ error: 'Both "from" and "to" tag names are required' }, 400);
    }
    if (from === to) {
      return json({ error: 'Tag names are identical' }, 400);
    }
    const result = await tagDb.merge(from, to);
    if (!result) {
      return json({ error: 'Tag not found' }, 404);
    }
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
});

app.post('/api/articles/:id/tags', async (c) => {
  try {
    const { tagDb } = getDb(c);
    const body = await c.req.json();
    const tag = cleanTagName(body.tag);
    if (!tag) {
      return json({ error: 'Tag name required' }, 400);
    }
    const articleId = parseInt(c.req.param('id'));
    await tagDb.addToArticle(articleId, tag);
    const tags = await tagDb.getForArticle(articleId);
    return json(tags);
  } catch (error) {
    return errorResponse(error);
  }
});

// Rename a tag on an article
app.patch('/api/articles/:id/tags/:tag', async (c) => {
  try {
    const { tagDb } = getDb(c);
    const articleId = parseInt(c.req.param('id'));
    const oldTag = decodeURIComponent(c.req.param('tag'));
    const newName = cleanTagName((await c.req.json()).newName);
    if (!newName) {
      return json({ error: 'New tag name required' }, 400);
    }
    await tagDb.removeFromArticle(articleId, oldTag);
    await tagDb.addToArticle(articleId, newName);
    const tags = await tagDb.getForArticle(articleId);
    return json(tags);
  } catch (error) {
    return errorResponse(error);
  }
});

app.delete('/api/articles/:id/tags/:tag', async (c) => {
  try {
    const { tagDb } = getDb(c);
    const articleId = parseInt(c.req.param('id'));
    const tagName = decodeURIComponent(c.req.param('tag'));
    await tagDb.removeFromArticle(articleId, tagName);
    const tags = await tagDb.getForArticle(articleId);
    return json(tags);
  } catch (error) {
    return errorResponse(error);
  }
});

// --- Insights routes ---

app.get('/api/articles/:id/insights', async (c) => {
  try {
    const { insightsDb } = getDb(c);
    const insights = await insightsDb.get(parseInt(c.req.param('id')));
    return json(insights || {});
  } catch (error) {
    return errorResponse(error);
  }
});

app.put('/api/articles/:id/insights', async (c) => {
  try {
    const { insightsDb } = getDb(c);
    const data = await c.req.json();
    const result = await insightsDb.upsert(parseInt(c.req.param('id')), data);
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
});

// --- Reading status ---

app.patch('/api/articles/:id/reading-status', async (c) => {
  try {
    const { articleDb } = getDb(c);
    const { status } = await c.req.json();
    const validStatuses = ['unread', 'reading', 'read', 'reviewed'];
    if (!validStatuses.includes(status)) {
      return json({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` }, 400);
    }
    const id = parseInt(c.req.param('id'));
    await articleDb.updateReadingStatus(id, status);
    const article = await articleDb.findById(id);
    return json(article);
  } catch (error) {
    return errorResponse(error);
  }
});

// --- Fetch full-text for academic papers ---

app.post('/api/articles/:id/fetch-fulltext', async (c) => {
  try {
    const { articleDb, settingsDb } = getDb(c);
    const id = parseInt(c.req.param('id'));
    const article = await articleDb.findById(id);

    if (!article) return json({ error: 'Article not found' }, 404);

    let content = null;
    let method = null;
    const attempts = [];

    const browserHeaders = {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.5'
    };

    // Strategy 1: Unpaywall (open access via DOI) — try ALL OA locations
    const doi = article.doi ? article.doi.replace(/^https?:\/\/doi\.org\//, '').trim() : null;
    // Percent-encode each path segment but keep the '/' separator — a DOI is
    // "10.prefix/suffix" and both doi.org and Semantic Scholar need that slash
    // literal, so encodeURIComponent() on the whole string breaks the lookup.
    const doiEncoded = doi ? doi.split('/').map(seg => encodeURIComponent(seg)).join('/') : null;
    if (doi) {
      try {
        const unpEmail = c.env.UNPAYWALL_EMAIL || 'keeper-app@users.noreply.github.com';
        const unpUrl = `https://api.unpaywall.org/v2/${doiEncoded}?email=${encodeURIComponent(unpEmail)}`;
        attempts.push(`unpaywall: querying ${unpUrl}`);
        const uRes = await safeFetch(unpUrl);
        if (uRes.ok) {
          const uData = await uRes.json();
          // Try all OA locations, prioritizing non-publisher repositories
          const publisherDomains = ['tandfonline.com', 'springer.com', 'wiley.com', 'elsevier.com', 'sagepub.com', 'nature.com', 'science.org', 'oup.com', 'cambridge.org'];
          const locations = (uData.oa_locations || []).sort((a, b) => {
            const aUrl = a.url_for_pdf || a.url_for_landing_page || a.url || '';
            const bUrl = b.url_for_pdf || b.url_for_landing_page || b.url || '';
            const aIsPublisher = publisherDomains.some(d => aUrl.includes(d));
            const bIsPublisher = publisherDomains.some(d => bUrl.includes(d));
            // Non-publisher repositories first (university archives, preprint servers, etc.)
            if (!aIsPublisher && bIsPublisher) return -1;
            if (aIsPublisher && !bIsPublisher) return 1;
            return 0;
          });

          attempts.push(`unpaywall: found ${locations.length} OA location(s): ${locations.map(l => `${l.host_type}@${new URL(l.url || l.url_for_pdf || l.url_for_landing_page || 'http://x').hostname}`).join(', ')}`);

          for (const loc of locations) {
            if (content) break;

            const locHost = new URL(loc.url || loc.url_for_pdf || loc.url_for_landing_page || 'http://x').hostname;

            // Try HTML landing page first (cleaner than PDF)
            const htmlUrl = loc.url_for_landing_page || loc.url;
            if (!content && htmlUrl) {
              try {
                attempts.push(`unpaywall_html: trying ${htmlUrl} (${loc.host_type} @ ${locHost})`);
                const extracted = await fetchArticle(htmlUrl);
                if (extracted.content && extracted.wordCount > 100) {
                  content = extracted.content;
                  method = `unpaywall_html (${loc.host_type})`;
                } else {
                  attempts.push(`unpaywall_html: ${extracted.wordCount} words from ${locHost}`);
                }
              } catch (e) { attempts.push(`unpaywall_html: ${e.message} from ${locHost}`); }
            }

            // Try PDF URL
            if (!content && loc.url_for_pdf) {
              try {
                attempts.push(`unpaywall_pdf: trying ${loc.url_for_pdf} (${loc.host_type} @ ${locHost})`);
                const pdfRes = await safeFetch(loc.url_for_pdf, { headers: browserHeaders });
                if (pdfRes.ok) {
                  attempts.push(`unpaywall_pdf: PDF accessible at ${locHost} — use Upload PDF to extract`);
                } else {
                  attempts.push(`unpaywall_pdf: ${pdfRes.status} from ${locHost}`);
                }
              } catch (e) { attempts.push(`unpaywall_pdf: ${e.message}`); }
            }

            if (!htmlUrl && !loc.url_for_pdf) {
              attempts.push(`unpaywall: location at ${locHost} has no usable URLs`);
            }
          }

          if (!content && locations.length === 0) {
            attempts.push('unpaywall: no OA locations found for this DOI');
          }
        } else {
          const body = await uRes.text().catch(() => '');
          attempts.push(`unpaywall: API returned ${uRes.status} — ${body.substring(0, 200)}`);
        }
      } catch (e) { attempts.push(`unpaywall: ${e.message}`); }
    } else {
      attempts.push('unpaywall: skipped (no DOI)');
    }

    // Strategy 1b: Direct DOI resolution (fetch the publisher page via doi.org redirect)
    if (!content && doi) {
      try {
        const doiUrl = `https://doi.org/${doiEncoded}`;
        attempts.push(`doi_direct: fetching ${doiUrl}`);
        const extracted = await fetchArticle(doiUrl);
        if (extracted.content && extracted.wordCount > 100) {
          content = extracted.content;
          method = 'doi_direct';
        } else {
          attempts.push(`doi_direct: page fetched but too short (${extracted.wordCount} words)`);
        }
      } catch (e) { attempts.push(`doi_direct: ${e.message}`); }
    }

    // Strategy 1c: Semantic Scholar open access PDF
    if (!content && doi) {
      try {
        const s2Res = await safeFetch(
          `https://api.semanticscholar.org/graph/v1/paper/DOI:${doiEncoded}?fields=isOpenAccess,openAccessPdf`,
          { headers: { 'User-Agent': 'Keeper/1.0' } }
        );
        if (s2Res.ok) {
          const s2Data = await s2Res.json();
          if (s2Data.openAccessPdf?.url) {
            attempts.push(`semantic_scholar: found PDF at ${s2Data.openAccessPdf.url}`);
            const pdfRes = await safeFetch(s2Data.openAccessPdf.url, { headers: browserHeaders });
            if (pdfRes.ok) {
              attempts.push(`semantic_scholar: PDF accessible — use Upload PDF to extract`);
            } else {
              attempts.push(`semantic_scholar: PDF fetch failed (${pdfRes.status})`);
            }
          } else {
            attempts.push(`semantic_scholar: no OA PDF available`);
          }
        } else {
          attempts.push(`semantic_scholar: API returned ${s2Res.status}`);
        }
      } catch (e) { attempts.push(`semantic_scholar: ${e.message}`); }
    }

    // Strategy 2: Zotero PDF attachment
    if (!content && article.zotero_key) {
      const apiKey = await settingsDb.get('zotero_api_key');
      const userId = await settingsDb.get('zotero_user_id');

      if (apiKey && userId) {
        const client = createZoteroClient(apiKey, userId);

        // First re-try the fulltext API
        try {
          const fullText = await client.fetchFullText(article.zotero_key);
          if (fullText && fullText.length > 200) {
            content = `<div class="extracted-text">${fullText.replace(/\n\n/g, '</p><p>').replace(/\n/g, '<br>')}</div>`;
            method = 'zotero_fulltext';
          } else {
            attempts.push(`zotero_fulltext: ${fullText ? `too short (${fullText.length} chars)` : 'not available'}`);
          }
        } catch (e) { attempts.push(`zotero_fulltext: ${e.message}`); }

        // If fulltext API failed, try downloading PDF attachment
        if (!content) {
          try {
            const children = await client.fetchChildren(article.zotero_key);
            const pdfAttachment = children.find(
              child => child.data?.contentType === 'application/pdf'
            );
            if (pdfAttachment) {
              attempts.push(`zotero_pdf: found attachment ${pdfAttachment.key}, downloading...`);
              const pdfResult = await client.fetchPdfFile(pdfAttachment.key);
              if (pdfResult.error) {
                const hint = pdfResult.error.includes('404') ? ' — PDF not synced to Zotero cloud (only local files can\'t be accessed via API)' : '';
                attempts.push(`zotero_pdf: download failed (${pdfResult.error}${hint})`);
              } else if (pdfResult.buffer) {
                attempts.push(`zotero_pdf: downloaded ${pdfResult.buffer.byteLength} bytes — use Upload PDF for local files`);
              } else {
                attempts.push('zotero_pdf: file download returned empty');
              }
            } else {
              const childTypes = children.map(c => c.data?.contentType || c.data?.itemType || 'unknown');
              attempts.push(`zotero_pdf: no PDF attachment found. Children: [${childTypes.join(', ')}]`);
            }
          } catch (e) { attempts.push(`zotero_pdf: ${e.message}`); }
        }
      } else {
        attempts.push('zotero: no API credentials configured');
      }
    } else if (!content) {
      attempts.push('zotero: skipped (no zotero_key)');
    }

    if (!content) {
      return json({ error: 'Could not retrieve full text.', attempts }, 404);
    }

    // Update article with extracted content. updateContent() owns the FTS
    // remove -> write -> insert ordering that an external-content table needs.
    const wordCount = content.replace(/<[^>]*>/g, '').trim().split(/\s+/).length;
    const readingTime = Math.ceil(wordCount / 200);
    await articleDb.updateContent(id, { content, wordCount, readingTime });

    return json({ success: true, method, wordCount, readingTime });
  } catch (error) {
    return errorResponse(error);
  }
});

// --- Upload PDF for text extraction ---

app.post('/api/articles/:id/upload-pdf', async (c) => {
  try {
    const { articleDb } = getDb(c);
    const id = parseInt(c.req.param('id'));
    const article = await articleDb.findById(id);

    if (!article) return json({ error: 'Article not found' }, 404);

    const { text } = await c.req.json();
    if (typeof text !== 'string' || text.length < 100) {
      return json({ error: 'Extracted text too short' }, 400);
    }

    const wordCount = text.trim().split(/\s+/).length;
    const readingTime = Math.ceil(wordCount / 200);

    // Build the stored HTML here rather than trusting a `content` field from
    // the client. The route previously validated `text` but persisted `content`,
    // so the two could describe different things — and the stored markup was
    // whatever the caller sent.
    const content = textToHtml(text);

    await articleDb.updateContent(id, { content, wordCount, readingTime });

    return json({ success: true, method: 'manual_upload', wordCount, readingTime });
  } catch (error) {
    return errorResponse(error);
  }
});

// --- Zotero routes ---

// Get Zotero settings (returns configured status, not the key itself)
// --- Research profile ---
// Free text, stored in the settings table. An empty string clears it.

app.get('/api/profile', async (c) => {
  try {
    const { settingsDb } = getDb(c);
    const profile = await settingsDb.get(PROFILE_KEY);
    const updatedAt = await settingsDb.get(`${PROFILE_KEY}_updated_at`);
    return json({ profile: profile || '', updated_at: updatedAt ? Number(updatedAt) : null });
  } catch (error) {
    return errorResponse(error);
  }
});

app.put('/api/profile', async (c) => {
  try {
    const { settingsDb } = getDb(c);
    const body = await c.req.json().catch(() => ({}));
    if (typeof body.profile !== 'string') {
      return json({ error: 'profile must be a string' }, 400);
    }
    const profile = body.profile.replace(/\r\n/g, '\n').trim();
    if (profile.length > PROFILE_MAX_LENGTH) {
      return json({ error: `Profile is too long (max ${PROFILE_MAX_LENGTH} characters)` }, 400);
    }
    if (profile) {
      const now = Date.now();
      await settingsDb.set(PROFILE_KEY, profile);
      await settingsDb.set(`${PROFILE_KEY}_updated_at`, String(now));
      return json({ profile, updated_at: now });
    }
    await settingsDb.delete(PROFILE_KEY);
    await settingsDb.delete(`${PROFILE_KEY}_updated_at`);
    return json({ profile: '', updated_at: null });
  } catch (error) {
    return errorResponse(error);
  }
});

app.get('/api/zotero/settings', async (c) => {
  try {
    const { settingsDb } = getDb(c);
    const settings = await settingsDb.getMultiple(['zotero_api_key', 'zotero_user_id']);
    return json({
      configured: !!(settings.zotero_api_key && settings.zotero_user_id),
      userId: settings.zotero_user_id || null
    });
  } catch (error) {
    return errorResponse(error);
  }
});

// Save Zotero settings
app.post('/api/zotero/settings', async (c) => {
  try {
    const { settingsDb } = getDb(c);
    const { apiKey, userId } = await c.req.json();
    if (!apiKey || !userId) {
      return json({ error: 'apiKey and userId are required' }, 400);
    }
    // Reject a malformed ID here rather than letting it reach an API path.
    if (!/^\d+$/.test(String(userId).trim())) {
      return json({ error: 'userId must be numeric (find it at zotero.org/settings/keys)' }, 400);
    }
    await settingsDb.set('zotero_api_key', apiKey);
    await settingsDb.set('zotero_user_id', String(userId).trim());
    return json({ configured: true, userId });
  } catch (error) {
    return errorResponse(error);
  }
});

// Delete Zotero settings
app.delete('/api/zotero/settings', async (c) => {
  try {
    const { settingsDb } = getDb(c);
    await settingsDb.delete('zotero_api_key');
    await settingsDb.delete('zotero_user_id');
    return json({ configured: false });
  } catch (error) {
    return errorResponse(error);
  }
});

// Test Zotero connection
app.post('/api/zotero/test', async (c) => {
  try {
    const { settingsDb } = getDb(c);
    const apiKey = await settingsDb.get('zotero_api_key');
    const userId = await settingsDb.get('zotero_user_id');
    if (!apiKey || !userId) {
      return json({ error: 'Zotero not configured' }, 400);
    }
    const client = createZoteroClient(apiKey, userId);
    await client.testConnection();
    return json({ connected: true });
  } catch (error) {
    return json({ connected: false, error: error.message }, 500);
  }
});

// List Zotero collections
app.get('/api/zotero/collections', async (c) => {
  try {
    const { settingsDb } = getDb(c);
    const apiKey = await settingsDb.get('zotero_api_key');
    const userId = await settingsDb.get('zotero_user_id');
    if (!apiKey || !userId) {
      return json({ error: 'Zotero not configured' }, 400);
    }
    const client = createZoteroClient(apiKey, userId);
    const collections = await client.fetchCollections();
    return json(collections);
  } catch (error) {
    return zoteroError(error);
  }
});

class NotConfiguredError extends Error {}

// Helper: get Zotero client from settings
async function getZoteroClient(settingsDb) {
  const apiKey = await settingsDb.get('zotero_api_key');
  const userId = await settingsDb.get('zotero_user_id');
  if (!apiKey || !userId) throw new NotConfiguredError('Zotero not configured');
  return createZoteroClient(apiKey, userId);
}

// Zotero routes share this: a missing config or a rejected key/collection id is
// the caller's problem (400), not an internal failure (500).
function zoteroError(error) {
  if (error instanceof NotConfiguredError) return json({ error: error.message }, 400);
  if (error instanceof RangeError) return json({ error: error.message }, 400);
  return errorResponse(error, 'zotero');
}

// Helper: import Zotero items into Keeper
async function importZoteroItems(items, client, articleDb, tagDb) {
  const imported = [];
  const skipped = [];
  const failed = [];

  for (const item of items) {
    try {
      const mapped = mapZoteroItem(item);

      // Skip if already imported (by zotero_key)
      const existing = await articleDb.findByZoteroKey(mapped.zoteroKey);
      if (existing) {
        skipped.push({ title: mapped.title, reason: 'already imported' });
        continue;
      }

      // Also check by URL to avoid duplicates with web-saved articles
      if (mapped.url) {
        const byUrl = await articleDb.findByUrl(mapped.url);
        if (byUrl) {
          skipped.push({ title: mapped.title, reason: 'URL already exists' });
          continue;
        }
      }

      // Try to fetch full-text content
      const fullText = await client.fetchFullText(mapped.zoteroKey);
      if (fullText) {
        mapped.content = fullText;
        mapped.wordCount = fullText.split(/\s+/).length;
        mapped.readingTime = Math.ceil(mapped.wordCount / 200);
      }

      const tags = mapped.tags;
      delete mapped.tags;

      const articleId = await articleDb.create(mapped);

      for (const tag of tags) {
        if (tag.trim()) {
          await tagDb.addToArticle(articleId, tag.trim());
        }
      }

      imported.push({ id: articleId, title: mapped.title, zoteroKey: mapped.zoteroKey });
    } catch (error) {
      failed.push({ title: item.data?.title || 'Unknown', error: error.message });
    }
  }

  return { imported, skipped, failed };
}

// Preview Zotero items (fetch without importing)
app.post('/api/zotero/preview/daterange', async (c) => {
  try {
    const { settingsDb } = getDb(c);
    const { startDate, endDate } = await c.req.json();
    if (!startDate || !endDate) {
      return json({ error: 'startDate and endDate are required (ISO format)' }, 400);
    }
    const client = await getZoteroClient(settingsDb);
    const items = await client.fetchItemsByDateRange(startDate, endDate);
    return json(items.map(item => ({
      key: item.key,
      title: item.data.title,
      itemType: item.data.itemType,
      creators: item.data.creators,
      date: item.data.date,
      dateAdded: item.data.dateAdded,
      publicationTitle: item.data.publicationTitle || item.data.proceedingsTitle || null,
      DOI: item.data.DOI || null,
      tags: (item.data.tags || []).map(t => t.tag)
    })));
  } catch (error) {
    return zoteroError(error);
  }
});

app.post('/api/zotero/preview/collection', async (c) => {
  try {
    const { settingsDb } = getDb(c);
    const { collectionKey } = await c.req.json();
    if (!collectionKey) {
      return json({ error: 'collectionKey is required' }, 400);
    }
    const client = await getZoteroClient(settingsDb);
    const items = await client.fetchItemsByCollection(collectionKey);
    return json(items.map(item => ({
      key: item.key,
      title: item.data.title,
      itemType: item.data.itemType,
      creators: item.data.creators,
      date: item.data.date,
      dateAdded: item.data.dateAdded,
      publicationTitle: item.data.publicationTitle || item.data.proceedingsTitle || null,
      DOI: item.data.DOI || null,
      tags: (item.data.tags || []).map(t => t.tag)
    })));
  } catch (error) {
    return zoteroError(error);
  }
});

app.post('/api/zotero/preview/search', async (c) => {
  try {
    const { settingsDb } = getDb(c);
    const { query } = await c.req.json();
    if (!query) {
      return json({ error: 'query is required' }, 400);
    }
    const client = await getZoteroClient(settingsDb);
    const items = await client.searchItems(query);
    return json(items.map(item => ({
      key: item.key,
      title: item.data.title,
      itemType: item.data.itemType,
      creators: item.data.creators,
      date: item.data.date,
      dateAdded: item.data.dateAdded,
      publicationTitle: item.data.publicationTitle || item.data.proceedingsTitle || null,
      DOI: item.data.DOI || null,
      tags: (item.data.tags || []).map(t => t.tag)
    })));
  } catch (error) {
    return zoteroError(error);
  }
});

// Import Zotero items by date range
app.post('/api/zotero/import/daterange', async (c) => {
  try {
    const { settingsDb, articleDb, tagDb } = getDb(c);
    const { startDate, endDate } = await c.req.json();
    if (!startDate || !endDate) {
      return json({ error: 'startDate and endDate are required (ISO format)' }, 400);
    }
    const client = await getZoteroClient(settingsDb);
    const items = await client.fetchItemsByDateRange(startDate, endDate);
    const result = await importZoteroItems(items, client, articleDb, tagDb);
    return json(result);
  } catch (error) {
    return zoteroError(error);
  }
});

// Import Zotero items from a collection
app.post('/api/zotero/import/collection', async (c) => {
  try {
    const { settingsDb, articleDb, tagDb } = getDb(c);
    const { collectionKey } = await c.req.json();
    if (!collectionKey) {
      return json({ error: 'collectionKey is required' }, 400);
    }
    const client = await getZoteroClient(settingsDb);
    const items = await client.fetchItemsByCollection(collectionKey);
    const result = await importZoteroItems(items, client, articleDb, tagDb);
    return json(result);
  } catch (error) {
    return zoteroError(error);
  }
});

// Import Zotero items by search query
app.post('/api/zotero/import/search', async (c) => {
  try {
    const { settingsDb, articleDb, tagDb } = getDb(c);
    const { query } = await c.req.json();
    if (!query) {
      return json({ error: 'query is required' }, 400);
    }
    const client = await getZoteroClient(settingsDb);
    const items = await client.searchItems(query);
    const result = await importZoteroItems(items, client, articleDb, tagDb);
    return json(result);
  } catch (error) {
    return zoteroError(error);
  }
});

// Import specific Zotero items by keys (from preview selection)
app.post('/api/zotero/import/selected', async (c) => {
  try {
    const { settingsDb, articleDb, tagDb } = getDb(c);
    const { keys } = await c.req.json();
    if (!keys || !Array.isArray(keys) || keys.length === 0) {
      return json({ error: 'keys array is required' }, 400);
    }
    const client = await getZoteroClient(settingsDb);
    // Re-fetch full items from Zotero by key
    const fullItems = await client.fetchItemsByKeys(keys);
    const result = await importZoteroItems(fullItems, client, articleDb, tagDb);
    return json(result);
  } catch (error) {
    return zoteroError(error);
  }
});

// --- Import routes ---

// Import from Pocket CSV
app.post('/api/import/pocket-csv', async (c) => {
  try {
    const { articleDb, tagDb } = getDb(c);
    const { csv } = await c.req.json();
    if (!csv) {
      return json({ error: 'CSV content required' }, 400);
    }

    const lines = csv.split('\n');
    const imported = [];
    const failed = [];
    const skipped = [];

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      try {
        const matches = line.match(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g);
        if (!matches || matches.length < 2) continue;

        const fields = matches.map(field => {
          field = field.replace(/^,/, '');
          if (field.startsWith('"') && field.endsWith('"')) {
            field = field.slice(1, -1).replace(/""/g, '"');
          }
          return field;
        });

        const title = fields[0] || 'Untitled';
        const url = fields[1];
        const tagsStr = fields[3] || '';
        const tags = tagsStr ? tagsStr.split('|').map(t => t.trim()).filter(t => t) : [];

        if (!url || url === 'url') continue;

        // Validate here, not just inside fetchArticle: an unvalidated URL still
        // reaches the DB via the fallback path below, and from there the
        // reader's "Open original" link. A crafted export could carry
        // javascript: or an internal address.
        if (!isPublicHttpUrl(url)) {
          failed.push({ line: i, error: 'Rejected non-public URL' });
          continue;
        }

        if (await articleDb.findByUrl(url)) {
          skipped.push(url);
          continue;
        }

        try {
          const article = await fetchArticle(url);
          const articleId = await articleDb.create(article);
          for (const tag of tags) {
            if (tag) await tagDb.addToArticle(articleId, tag);
          }
          imported.push(url);
        } catch (fetchError) {
          const articleId = await articleDb.create({
            url,
            title,
            content: '',
            excerpt: '',
            author: null,
            siteName: new URL(url).hostname,
            wordCount: 0,
            readingTime: 0
          });
          for (const tag of tags) {
            if (tag) await tagDb.addToArticle(articleId, tag);
          }
          imported.push(url);
        }
      } catch (error) {
        failed.push({ line: i, error: error.message });
      }
    }

    return json({
      imported: imported.length,
      skipped: skipped.length,
      failed: failed.length,
      failures: failed
    });
  } catch (error) {
    return errorResponse(error);
  }
});

// Import from Pocket HTML (using simple regex parser instead of JSDOM)
app.post('/api/import/pocket', async (c) => {
  try {
    const { articleDb, tagDb } = getDb(c);
    const { html } = await c.req.json();
    if (!html) {
      return json({ error: 'HTML content required' }, 400);
    }

    const imported = [];
    const failed = [];

    // Parse <a> tags from Pocket HTML export (predictable format)
    const linkRegex = /<a\s+[^>]*href="([^"]*)"[^>]*(?:tags="([^"]*)")?[^>]*>(.*?)<\/a>/gi;
    let match;

    while ((match = linkRegex.exec(html)) !== null) {
      try {
        const url = match[1];
        const tagsAttr = match[2] || '';
        const title = match[3] || 'Untitled';
        const tags = tagsAttr ? tagsAttr.split(',').map(t => t.trim()) : [];

        if (!isPublicHttpUrl(url)) {
          failed.push({ url, error: 'Rejected non-public URL' });
          continue;
        }

        if (await articleDb.findByUrl(url)) continue;

        try {
          const article = await fetchArticle(url);
          const articleId = await articleDb.create(article);
          for (const tag of tags) {
            if (tag) await tagDb.addToArticle(articleId, tag);
          }
          imported.push(url);
        } catch (fetchError) {
          const articleId = await articleDb.create({
            url,
            title,
            content: '',
            excerpt: '',
            author: null,
            siteName: new URL(url).hostname,
            wordCount: 0,
            readingTime: 0
          });
          for (const tag of tags) {
            if (tag) await tagDb.addToArticle(articleId, tag);
          }
          imported.push(url);
        }
      } catch (error) {
        failed.push({ url: match[1], error: error.message });
      }
    }

    return json({ imported: imported.length, failed: failed.length, failures: failed });
  } catch (error) {
    return errorResponse(error);
  }
});

export default app;
