// Zotero Web API v3 client
// Runs server-side in Cloudflare Workers
// Docs: https://www.zotero.org/support/dev/web_api/v3/basics

const ZOTERO_API_BASE = 'https://api.zotero.org';

// Item types we care about (skip attachments, notes, annotations)
const IMPORTABLE_TYPES = new Set([
  'journalArticle', 'conferencePaper', 'preprint', 'book', 'bookSection',
  'report', 'thesis', 'webpage', 'blogPost', 'magazineArticle',
  'newspaperArticle', 'document', 'manuscript', 'presentation',
  'encyclopediaArticle', 'dictionaryEntry', 'forumPost'
]);

// Zotero object keys are 8 uppercase alphanumerics; user IDs are numeric.
// These values land in API paths, so an unvalidated one ("../../users/X/items")
// is normalized by fetch() into a different endpoint, called with our API key.
const KEY_RE = /^[A-Z0-9]{8}$/;
const USER_ID_RE = /^\d+$/;

function assertItemKey(key, label = 'item key') {
  if (typeof key !== 'string' || !KEY_RE.test(key)) {
    throw new RangeError(`Invalid Zotero ${label}`);
  }
  return key;
}

function assertUserId(id) {
  if (typeof id !== 'string' || !USER_ID_RE.test(id)) {
    throw new RangeError('Invalid Zotero user ID');
  }
  return id;
}

export function createZoteroClient(apiKey, rawUserId) {
  const userId = assertUserId(String(rawUserId));
  const headers = {
    'Zotero-API-Key': apiKey,
    'Accept': 'application/json'
  };

  // Generic paginated fetch — Zotero returns max 100 items per request
  async function fetchPaginated(path, params = {}) {
    const items = [];
    let start = 0;
    const limit = 100;

    while (true) {
      const url = new URL(`${ZOTERO_API_BASE}/users/${userId}${path}`);
      url.searchParams.set('limit', limit.toString());
      url.searchParams.set('start', start.toString());
      for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, v);
      }

      const res = await fetch(url.toString(), { headers });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Zotero API error ${res.status}: ${text}`);
      }

      const batch = await res.json();
      items.push(...batch);

      const totalResults = parseInt(res.headers.get('Total-Results') || '0');
      start += limit;
      if (start >= totalResults || batch.length === 0) break;
    }

    return items;
  }

  // Filter to importable item types
  function filterImportable(items) {
    return items.filter(item => IMPORTABLE_TYPES.has(item.data?.itemType));
  }

  return {
    // Test connection — fetch user info
    async testConnection() {
      const res = await fetch(`${ZOTERO_API_BASE}/users/${userId}/collections?limit=1`, { headers });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Zotero API error ${res.status}: ${text}`);
      }
      return true;
    },

    // List top-level collections
    async fetchCollections() {
      const items = await fetchPaginated('/collections/top');
      return items.map(c => ({
        key: c.key,
        name: c.data.name,
        numItems: c.meta.numItems || 0,
        parentCollection: c.data.parentCollection || null
      }));
    },

    // List subcollections of a collection
    async fetchSubcollections(collectionKey) {
      const items = await fetchPaginated(`/collections/${assertItemKey(collectionKey, 'collection key')}/collections`);
      return items.map(c => ({
        key: c.key,
        name: c.data.name,
        numItems: c.meta.numItems || 0,
        parentCollection: c.data.parentCollection || null
      }));
    },

    // Fetch items added within a date range
    // Zotero API doesn't support dateAdded range directly, so we fetch
    // sorted by dateAdded desc and stop once we've gone past the start date
    async fetchItemsByDateRange(startDate, endDate) {
      const start = new Date(startDate).getTime();
      const end = new Date(endDate).getTime() + 86400000; // include end day

      const matched = [];
      let offset = 0;
      const limit = 100;

      while (true) {
        const url = new URL(`${ZOTERO_API_BASE}/users/${userId}/items/top`);
        url.searchParams.set('sort', 'dateAdded');
        url.searchParams.set('direction', 'desc');
        url.searchParams.set('limit', limit.toString());
        url.searchParams.set('start', offset.toString());

        const res = await fetch(url.toString(), { headers });
        if (!res.ok) {
          const text = await res.text();
          throw new Error(`Zotero API error ${res.status}: ${text}`);
        }

        const batch = await res.json();
        if (batch.length === 0) break;

        let pastRange = false;
        for (const item of batch) {
          const added = new Date(item.data.dateAdded).getTime();
          if (added < start) {
            // Sorted desc, so everything after this is older — we're done
            pastRange = true;
            break;
          }
          if (added < end) {
            matched.push(item);
          }
        }

        if (pastRange) break;

        const totalResults = parseInt(res.headers.get('Total-Results') || '0');
        offset += limit;
        if (offset >= totalResults) break;
      }

      return filterImportable(matched);
    },

    // Fetch items from a specific collection
    async fetchItemsByCollection(collectionKey) {
      const items = await fetchPaginated(`/collections/${assertItemKey(collectionKey, 'collection key')}/items/top`);
      return filterImportable(items);
    },

    // Search items by query
    async searchItems(query) {
      const items = await fetchPaginated('/items/top', {
        q: query,
        qmode: 'everything'
      });
      return filterImportable(items);
    },

    // Fetch a single item by key
    async fetchItem(itemKey) {
      const res = await fetch(
        `${ZOTERO_API_BASE}/users/${userId}/items/${assertItemKey(itemKey)}`,
        { headers }
      );
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Zotero API error ${res.status}: ${text}`);
      }
      return await res.json();
    },

    // Fetch multiple items by keys
    async fetchItemsByKeys(keys) {
      // Zotero supports itemKey parameter with up to 50 keys comma-separated
      const items = [];
      for (let i = 0; i < keys.length; i += 50) {
        const batch = keys.slice(i, i + 50).map(k => assertItemKey(k));
        const url = new URL(`${ZOTERO_API_BASE}/users/${userId}/items`);
        url.searchParams.set('itemKey', batch.join(','));
        url.searchParams.set('limit', '50');

        const res = await fetch(url.toString(), { headers });
        if (!res.ok) {
          const text = await res.text();
          throw new Error(`Zotero API error ${res.status}: ${text}`);
        }
        const data = await res.json();
        items.push(...data);
      }
      return items;
    },

    // Fetch full-text content for an item (if indexed)
    async fetchFullText(itemKey) {
      try {
        const res = await fetch(
          `${ZOTERO_API_BASE}/users/${userId}/items/${assertItemKey(itemKey)}/fulltext`,
          { headers }
        );
        if (!res.ok) return null;
        const data = await res.json();
        return data.content || null;
      } catch {
        return null;
      }
    },

    // Fetch child items (attachments) for an item
    async fetchChildren(itemKey) {
      const res = await fetch(
        `${ZOTERO_API_BASE}/users/${userId}/items/${assertItemKey(itemKey)}/children`,
        { headers }
      );
      if (!res.ok) return [];
      return await res.json();
    },

    // Download PDF attachment binary
    async fetchPdfFile(attachmentKey) {
      const res = await fetch(
        `${ZOTERO_API_BASE}/users/${userId}/items/${assertItemKey(attachmentKey, 'attachment key')}/file`,
        { headers, redirect: 'follow' }
      );
      if (!res.ok) {
        return { error: `HTTP ${res.status}`, buffer: null };
      }
      const buffer = await res.arrayBuffer();
      return { error: null, buffer };
    }
  };
}

// Map a Zotero API item to Keeper's article shape
export function mapZoteroItem(item) {
  const d = item.data;

  // Build URL: prefer URL field, fall back to DOI link, then to a synthetic
  // one. `articles.url` is NOT NULL UNIQUE and the dedup check skips empty
  // strings, so an item with neither URL nor DOI used to import once and then
  // collide for every subsequent such item. Mirrors the vibe-entry convention.
  let url = d.url || '';
  if (!url && d.DOI) {
    url = `https://doi.org/${d.DOI}`;
  }
  if (!url) {
    url = `keeper://zotero/${item.key}`;
  }

  // Format authors for display
  const authorDisplay = (d.creators || [])
    .filter(c => c.creatorType === 'author' || !c.creatorType)
    .map(c => `${c.firstName || ''} ${c.lastName || ''}`.trim())
    .filter(Boolean)
    .join(', ');

  return {
    url,
    title: d.title || 'Untitled',
    content: null, // populated later from fulltext if available
    excerpt: (d.abstractNote || '').substring(0, 300),
    abstract: d.abstractNote || null,
    author: authorDisplay || null,
    authors: JSON.stringify(d.creators || []),
    siteName: d.publicationTitle || d.proceedingsTitle || d.websiteTitle || d.bookTitle || null,
    publication: d.publicationTitle || d.proceedingsTitle || d.bookTitle || null,
    doi: d.DOI || null,
    itemType: d.itemType,
    zoteroKey: item.key,
    source: 'zotero',
    wordCount: 0,
    readingTime: 0,
    tags: (d.tags || []).map(t => t.tag)
  };
}
