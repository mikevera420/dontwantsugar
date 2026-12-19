import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { __test } from '../api/book.js';

const BASE = __test.HEALTHIE_BASE;
const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function run({ url = '/book', method = 'GET', headers = {} } = {}) {
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  const res = {
    headers: {}, statusCode: 200, ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    end() { this.ended = true; return this; },
  };
  try {
    handler({ url, method, headers: { 'user-agent': BROWSER, ...headers }, query: {} }, res);
  } finally { console.log = orig; }
  return { res, logs };
}

delete process.env.BOOK_CLICKS_KEY;

test('B02 bare /book: 302 baseline, headers, one log line with src -', () => {
  const { res, logs } = run();
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers.location, BASE);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-robots-tag'], 'noindex');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(logs.length, 1);
  assert.match(logs[0], /site=sugar path=\/book src=- /);
  assert.match(logs[0], /bot=0/);
});

test('registered placements keep baseline Location and record their src', () => {
  for (const s of ['sugar-result', 'sugar-approach', 'sugar-ready']) {
    const { res, logs } = run({ url: '/book?src=' + s });
    assert.equal(res.headers.location, BASE);
    assert.match(logs[0], new RegExp(' src=' + s + ' '));
  }
});

test('B03 src=test recorded as test, baseline Location', () => {
  const { res, logs } = run({ url: '/book?src=test&utm_source=bill-readback' });
  assert.equal(res.headers.location, BASE);
  assert.match(logs[0], / src=test utm_source=- /);
});

test('B04 duplicate production src -> -', () => {
  const { logs } = run({ url: '/book?src=sugar-ready&src=sugar-result' });
  assert.match(logs[0], / src=- /);
});

test('B05 duplicate src containing test -> test, UTMs dropped', () => {
  const { res, logs } = run({ url: '/book?src=sugar-ready&src=test&utm_source=x' });
  assert.equal(res.headers.location, BASE);
  assert.match(logs[0], / src=test utm_source=- /);
});

test('B06 unknown, over-cap, control-char src -> - and nothing unsafe logged', () => {
  for (const s of ['linkedin', 'a'.repeat(41), 'a%0Ab', 'me%40example.com']) {
    const { logs } = run({ url: '/book?src=' + s });
    assert.match(logs[0], / src=- /);
    assert.doesNotMatch(logs[0], /@|%0A/);
  }
});

test('B07/B08 unregistered or repeated UTMs and overrides never reach Location', () => {
  const { res, logs } = run({ url: '/book?src=sugar-ready&utm_source=linkedin&utm_term=a&utm_term=b&offering_id=1&redirect=https://example.com' });
  assert.equal(res.headers.location, BASE);
  assert.match(logs[0], /utm_source=- utm_medium=- utm_campaign=- utm_content=- utm_term=- /);
});

test('B09 same-origin referer stores path only', () => {
  const { logs } = run({ headers: { referer: 'https://idontwantsugar.com/sugar-craving-assessment?x=1#y' } });
  assert.match(logs[0], / ref=\/sugar-craving-assessment /);
  const home = run({ headers: { referer: 'https://www.idontwantsugar.com/' } });
  assert.match(home.logs[0], / ref=\/ /);
});

test('B10 no referer, invalid, credentials, unapproved host -> -', () => {
  for (const ref of [undefined, 'not a url', 'https://u:p@idontwantsugar.com/', 'https://example.com/x', 'https://idontwantsugar.com/unknown']) {
    const { logs } = run({ headers: ref ? { referer: ref } : {} });
    assert.match(logs[0], / ref=- /);
  }
});

test('B12 crawlers and curl stored as bot 1', () => {
  for (const ua of ['Slackbot-LinkExpanding 1.0', 'LinkedInBot/1.0', 'facebookexternalhit/1.1', 'curl/8.5.0']) {
    const { res, logs } = run({ url: '/book?src=test', headers: { 'user-agent': ua } });
    assert.equal(res.statusCode, 302);
    assert.match(logs[0], / bot=1 /);
  }
});

test('B13 prefetch signal or missing agent -> bot 1', () => {
  assert.match(run({ headers: { 'sec-purpose': 'prefetch' } }).logs[0], / bot=1 /);
  assert.match(run({ headers: { purpose: 'prefetch' } }).logs[0], / bot=1 /);
  const logs = [];
  const orig = console.log; console.log = (...a) => logs.push(a.join(' '));
  const res = { h: {}, setHeader(k, v) { this.h[k] = v; }, status(c) { this.s = c; return this; }, end() {} };
  handler({ url: '/book', method: 'GET', headers: {} }, res);
  console.log = orig;
  assert.match(logs[0], / bot=1 /);
});

test('B14 HEAD 302 no event; POST 405 Allow GET, HEAD no event', () => {
  const h = run({ method: 'HEAD', url: '/book?src=test' });
  assert.equal(h.res.statusCode, 302);
  assert.equal(h.res.headers.location, BASE);
  assert.equal(h.logs.length, 0);
  const p = run({ method: 'POST' });
  assert.equal(p.res.statusCode, 405);
  assert.equal(p.res.headers.allow, 'GET, HEAD');
  assert.equal(p.logs.length, 0);
});

test('B15 raw /api/book and /book/ redirect to /book without recording', () => {
  for (const u of ['/api/book?src=sugar-ready&email=a%40b.com', '/book/?src=sugar-ready']) {
    const { res, logs } = run({ url: u });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.location, '/book?src=sugar-ready');
    assert.equal(logs.length, 0);
  }
  const bare = run({ url: '/api/book' });
  assert.equal(bare.res.headers.location, '/book');
});
