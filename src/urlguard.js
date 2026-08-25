// Shared SSRF guard.
//
// Single source of truth for "is this URL safe for the Worker to fetch". This
// used to be two near-identical copies (validateUrl in index.js, isAllowedUrl in
// fetcher.js) that drifted apart.
//
// Note on encodings: the WHATWG URL parser already normalizes the legacy IPv4
// forms — http://2130706433/, http://0177.0.0.1/, http://127.1/ all come back
// with hostname "127.0.0.1" — so checking the parsed hostname is sufficient and
// we do not need to re-implement inet_aton. IPv6 arrives bracketed and
// lowercased, with IPv4-mapped addresses folded to hex (::ffff:7f00:1).

const BLOCKED_HOST_SUFFIXES = ['.local', '.internal', '.localhost', '.home.arpa'];

function isBlockedIPv4(host) {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const n = parts.map(Number);
  if (n.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return false;
  const [a, b] = n;

  if (a === 0) return true;                                  // 0.0.0.0/8 "this network"
  if (a === 10) return true;                                 // private
  if (a === 127) return true;                                // entire loopback /8, not just .1
  if (a === 169 && b === 254) return true;                   // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;          // private
  if (a === 192 && b === 168) return true;                   // private
  if (a === 192 && b === 0) return true;                     // 192.0.0.0/24 protocol assignments
  if (a === 100 && b >= 64 && b <= 127) return true;         // 100.64/10 CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true;       // 198.18/15 benchmarking
  if (a >= 224) return true;                                 // multicast + reserved
  return false;
}

function isBlockedIPv6(host) {
  // host still carries its brackets here
  const addr = host.slice(1, -1).toLowerCase();
  if (addr === '::1' || addr === '::') return true;          // loopback, unspecified
  if (/^f[cd][0-9a-f]{2}:/.test(addr)) return true;          // fc00::/7 unique local
  if (/^fe[89ab][0-9a-f]:/.test(addr)) return true;          // fe80::/10 link-local

  // IPv4-mapped (::ffff:7f00:1) and IPv4-compatible — re-check as IPv4.
  const mapped = addr.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const hi = parseInt(mapped[1], 16);
    const lo = parseInt(mapped[2], 16);
    const dotted = [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff].join('.');
    return isBlockedIPv4(dotted);
  }
  const mappedDotted = addr.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedDotted) return isBlockedIPv4(mappedDotted[1]);

  return false;
}

// True if the URL is a public http(s) URL the Worker may fetch.
export function isPublicHttpUrl(urlStr) {
  let parsed;
  try { parsed = new URL(urlStr); } catch { return false; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;

  const host = parsed.hostname.toLowerCase();
  if (!host) return false;
  if (host === 'localhost') return false;
  if (BLOCKED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix))) return false;
  if (host.startsWith('[')) return isBlockedIPv6(host) ? false : true;
  if (isBlockedIPv4(host)) return false;

  return true;
}

// fetch() that re-validates every redirect hop.
//
// `redirect: 'follow'` checks nothing after the first URL, so a public host that
// 302s to 169.254.169.254 walks straight past isPublicHttpUrl(). Following hops
// manually is the only way to keep the guard applied end to end.
export async function safeFetch(url, options = {}, maxRedirects = 5) {
  let current = url;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isPublicHttpUrl(current)) {
      throw new Error(`Blocked non-public URL: ${new URL(current).hostname}`);
    }

    const res = await fetch(current, { ...options, redirect: 'manual' });

    const isRedirect = res.status >= 300 && res.status < 400 && res.headers.get('location');
    if (!isRedirect) return res;

    // Resolve relative Location headers against the URL we just requested.
    current = new URL(res.headers.get('location'), current).toString();
  }

  throw new Error(`Too many redirects (>${maxRedirects})`);
}
