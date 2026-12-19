// /book: counts $1 call clicks without touching Healthie, then 302s to the booking page.
// Logs one line per hit. Nothing personal: no IP, no user agent, no cookies, no query beyond the tags below.
// The /book path is rewritten to this function in vercel.json.
// Each counted click is also written to the book-clicks Worker (D1). The redirect never waits on that write.
// Spec: codex-absorbed/p4-niche-01-sugar-path-audit/BOOK-SPEC.md (sugar).

import { waitUntil } from '@vercel/functions';

const STORE_URL = 'https://book-clicks.vera-tracking.workers.dev/click';

const SITE = 'sugar';
const SITE_HOST = 'idontwantsugar.com';
const HEALTHIE_BASE =
  'https://secure.gethealthie.com/appointments/embed_appt?dietitian_id=3464974&require_offering=true&offering_id=248613&hide_package_images=false&primary_color=000000';

// Placement registry. "test" is reserved for read-backs and is never counted.
const SRC_CODES = new Set(['sugar-result', 'sugar-approach', 'sugar-ready', 'test']);
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
// Campaign registry starts empty: no utm value is approved for sugar yet, so none is stored or forwarded.
const UTM_CODES = { utm_source: [], utm_medium: [], utm_campaign: [], utm_content: [], utm_term: [] };
const UTM_SHAPE = /^[A-Za-z0-9._-]{1,40}$/;
// Same-origin pages a click can come from (sitemap paths). Anything else is stored as '-'.
const SELF_PATHS = new Set(['/', '/sugar-craving-assessment', '/stop-sugar-cravings-without-willpower']);
// External referrer hosts start empty.
const EXTERNAL_HOSTS = new Set([]);
const BOT_PATTERN = /bot|crawl|spider|preview|facebookexternalhit|slurp|embedly|whatsapp|telegram|headless|monitor|curl|python|wget|http-client|axios|node-fetch|go-http/i;
const PREFETCH_HEADERS = ['purpose', 'sec-purpose', 'x-purpose', 'x-moz'];

function values(params, key) {
  return params.getAll(key);
}

// src: exactly one registered code, else '-'. Any decoded 'test' wins, and test drops all UTMs.
function resolveSrc(params) {
  const vals = values(params, 'src');
  if (vals.some((v) => v === 'test')) return 'test';
  if (vals.length !== 1) return '-';
  return SRC_CODES.has(vals[0]) ? vals[0] : '-';
}

function resolveUtm(params, key) {
  const vals = values(params, key);
  if (vals.length !== 1) return '-';
  const v = vals[0];
  if (!UTM_SHAPE.test(v)) return '-';
  return UTM_CODES[key].includes(v) ? v : '-';
}

// Our own known pages: path only. Approved external hosts: host only. Never a query string.
function refLabel(referer) {
  if (!referer) return '-';
  try {
    const u = new URL(String(referer));
    if (u.username || u.password) return '-';
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '-';
    const host = u.hostname.replace(/^www\./, '');
    if (host === SITE_HOST) {
      const path = u.pathname.replace(/\/+$/, '') || '/';
      return SELF_PATHS.has(path) ? path : '-';
    }
    return EXTERNAL_HOSTS.has(host) ? host : '-';
  } catch (err) {
    return '-';
  }
}

function isBot(headers) {
  const ua = String(headers['user-agent'] || '');
  if (!ua) return 1;
  if (BOT_PATTERN.test(ua)) return 1;
  for (const h of PREFETCH_HEADERS) {
    if (/prefetch|preview|prerender/i.test(String(headers[h] || ''))) return 1;
  }
  return 0;
}

function setCommonHeaders(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

export default function handler(req, res) {
  setCommonHeaders(res);

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).end();
  }

  const rawUrl = String(req.url || '/book');
  const qIndex = rawUrl.indexOf('?');
  const pathname = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
  const params = new URLSearchParams(qIndex === -1 ? '' : rawUrl.slice(qIndex + 1));

  // Only the public /book path counts. A direct /api/book call, or /book/, goes to /book first and is not recorded.
  if (pathname !== '/book') {
    const keep = new URLSearchParams();
    for (const key of ['src', ...UTM_KEYS]) {
      for (const v of params.getAll(key)) {
        if (/^[A-Za-z0-9._-]{1,40}$/.test(v)) keep.append(key, v);
      }
    }
    const qs = keep.toString();
    res.setHeader('Location', '/book' + (qs ? '?' + qs : ''));
    return res.status(302).end();
  }

  const src = resolveSrc(params);
  const tags = {};
  for (const key of UTM_KEYS) tags[key] = src === 'test' ? '-' : resolveUtm(params, key);
  const ref = refLabel(req.headers.referer);
  const bot = isBot(req.headers);
  const isHead = req.method === 'HEAD';

  if (!isHead) {
    const ts = new Date().toISOString();
    console.log(
      'book_click site=' + SITE +
      ' path=/book' +
      ' src=' + src +
      ' utm_source=' + tags.utm_source +
      ' utm_medium=' + tags.utm_medium +
      ' utm_campaign=' + tags.utm_campaign +
      ' utm_content=' + tags.utm_content +
      ' utm_term=' + tags.utm_term +
      ' ref=' + ref +
      ' bot=' + bot +
      ' ts=' + ts
    );

    const storeKey = process.env.BOOK_CLICKS_KEY;
    if (storeKey) {
      const row = {
        site: SITE, path: '/book', src: src,
        utm_source: tags.utm_source, utm_medium: tags.utm_medium, utm_campaign: tags.utm_campaign,
        utm_content: tags.utm_content, utm_term: tags.utm_term,
        ref: ref, bot: bot, ts: ts,
      };
      const write = fetch(STORE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-book-key': storeKey },
        body: JSON.stringify(row),
        signal: AbortSignal.timeout(1200),
      })
        .then((r) => { if (!r.ok) console.warn('book_store status=' + r.status); })
        .catch(() => { console.warn('book_store failed'); });
      try { waitUntil(write); } catch (err) { /* no waitUntil: the write is best effort */ }
    }
  }

  let target = HEALTHIE_BASE;
  for (const key of UTM_KEYS) {
    if (tags[key] !== '-') target += '&' + key + '=' + encodeURIComponent(tags[key]);
  }

  res.setHeader('Location', target);
  return res.status(302).end();
}

export const __test = { resolveSrc, resolveUtm, refLabel, isBot, HEALTHIE_BASE };
