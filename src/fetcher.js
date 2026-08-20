// Article content extraction for Cloudflare Workers
// Uses linkedom (lightweight DOM) instead of jsdom (Node.js only)

import { parseHTML } from 'linkedom';
import { Readability } from '@mozilla/readability';

// Validate URL to prevent SSRF
function isAllowedUrl(urlStr) {
  let parsed;
  try { parsed = new URL(urlStr); } catch { return false; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;
  const host = parsed.hostname;
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return false;
  if (/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|169\.254\.)/.test(host)) return false;
  if (host.endsWith('.local') || host.endsWith('.internal')) return false;
  return true;
}

export async function fetchArticle(url) {
  if (!isAllowedUrl(url)) {
    return buildFallback(url);
  }

  let response;
  try {
    response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5'
      },
      redirect: 'follow'
    });
  } catch (fetchErr) {
    // Network error - save with metadata only
    return buildFallback(url);
  }

  if (!response.ok) {
    // 403, 451, etc. - save with whatever metadata we can extract from the URL
    return buildFallback(url);
  }

  const html = await response.text();
  const { document } = parseHTML(html);

  // Set documentURI for Readability (it uses this to resolve relative URLs)
  Object.defineProperty(document, 'documentURI', { value: url });

  const reader = new Readability(document);
  const article = reader.parse();

  if (!article) {
    // Page loaded but Readability couldn't parse - extract what we can from <title> / meta
    const title = document.querySelector('title')?.textContent
      || document.querySelector('meta[property="og:title"]')?.getAttribute('content')
      || 'Untitled';
    const excerpt = document.querySelector('meta[property="og:description"]')?.getAttribute('content')
      || document.querySelector('meta[name="description"]')?.getAttribute('content')
      || '';
    const siteName = document.querySelector('meta[property="og:site_name"]')?.getAttribute('content')
      || new URL(url).hostname;
    return { url, title, content: '', excerpt, author: null, siteName, wordCount: 0, readingTime: 0 };
  }

  const wordCount = article.textContent.trim().split(/\s+/).length;
  const readingTime = Math.ceil(wordCount / 200);

  return {
    url,
    title: article.title || 'Untitled',
    content: article.content,
    excerpt: article.excerpt || article.textContent.substring(0, 300) + '...',
    author: article.byline || null,
    siteName: article.siteName || new URL(url).hostname,
    wordCount,
    readingTime
  };
}

function buildFallback(url) {
  const hostname = new URL(url).hostname;
  // Try to extract a readable title from the URL path
  const pathParts = new URL(url).pathname.split('/').filter(Boolean);
  const slug = pathParts[pathParts.length - 1] || '';
  const title = slug
    ? slug.replace(/[-_]/g, ' ').replace(/\.html?$/, '').replace(/\b\w/g, c => c.toUpperCase())
    : hostname;

  return {
    url,
    title,
    content: `<p>Content could not be fetched (site blocked access). <a href="${url}" target="_blank">Open original article</a></p>`,
    excerpt: `Saved from ${hostname} - content unavailable (blocked by site)`,
    author: null,
    siteName: hostname,
    wordCount: 0,
    readingTime: 0
  };
}
