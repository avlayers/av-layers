import { resolveSiteTimeZone } from '@av/client/timezone';
import { readFile } from 'node:fs/promises';
import { beforeEach, expect, it, vi } from 'vitest';
import { ANALYTICS_ENV, ANALYTICS_INTEGRITY, ANALYTICS_SCRIPT_SRC, analyticsTag } from '../../scripts/analytics';
import { createSiteSlugIndex } from './src/features/sites/site-slug';
import worker from './launch-worker';

const sites = createSiteSlugIndex([
  { lat: 1, lon: 2, name: 'North <&> "$1"', region: 'PNW', country: 'US' },
  { lat: 1, lon: 3, name: 'North <&> "$1"', region: 'PNW', country: 'US' },
  { lat: 1, lon: 4, name: 'South', country: 'NZ' },
  { lat: 46.23, lon: 7.36, name: 'Sitten', english: 'Sion', region: 'Wallis', regionEnglish: 'Valais', country: 'CH' },
  { lat: 34.227, lon: -118.058, name: 'Mt. Wilson', country: 'US' }
]);
const [north, other, south, sion, wilson] = [...sites.bySlug.keys()];
const request = (slug: string, init?: RequestInit) => worker.fetch(new Request(`https://preview.test/launches/${slug}`, init));

beforeEach(async () => {
  const shell = await readFile(new URL('./launches.html', import.meta.url), 'utf8');
  const names = Object.fromEntries([...sites.bySlug].map(([slug, site]) =>
    [slug, [site.english || site.name, [site.regionEnglish || site.region, site.country].filter(Boolean).join(', '), resolveSiteTimeZone(site.lat, site.lon).timeZone]]));
  vi.stubGlobal('LAUNCH_HEAD', { shell, names, moved: { 'us-pnw-old-north': north }, revision: 'release', policy: "frame-ancestors 'none'", analytics: '' });
});

it('serves distinct launch HTML from the first response with stable canonical and social URLs', async () => {
  const response = request(north!.toUpperCase() + '?run=yesterday&t=123');
  const page = await response.text();
  expect(response.status).toBe(200);
  expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
  expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  expect(page).not.toContain('http-equiv="Content-Security-Policy"');
  expect(page).toContain('<title>North &lt;&amp;&gt; &quot;$1&quot; · AV Layers</title>');
  expect(page).toContain(`rel="canonical" href="https://www.windmark.app/launches/${north}"`);
  expect(page).toContain(`property="og:url" content="https://www.windmark.app/launches/${north}"`);
  expect(page).toContain('property="og:title"');
  expect(page).toContain('name="build-deployment"');
  expect(page).not.toContain('yesterday');
  const headers = { 'If-None-Match': response.headers.get('etag')! };
  expect(request(north! + '/', { headers }).status).toBe(304);
  expect(request(other!, { headers }).status).toBe(200);
  expect(await request(south!).text()).toContain('<title>South · AV Layers</title>');
  const sionPage = await request(sion!).text();
  expect(sionPage).toContain('<title>Sion · AV Layers</title>');
  expect(sionPage).toContain('content="Sion · Valais, CH"');
  expect(await request(south!, { method: 'HEAD' }).text()).toBe('');
});

it('sends an old slug to its launch with the query', () => {
  const response = request('US-PNW-Old-North?t=2026-12-22T21:00Z');
  expect(response.status).toBe(301);
  expect(response.headers.get('location')).toBe(`/launches/${north}?t=2026-12-22T21:00Z`);
});

it('previews a shared hour in launch time with a distinct social URL and validator', async () => {
  const base = `https://www.windmark.app/launches/${wilson}`;
  const link = `${wilson}?model=gfs&run=private-run&t=2026-12-22T21%3A00%3A00.000Z&lat=12.345`;
  const response = request(link), page = await response.text();
  expect(page).toContain('property="og:title" content="Mt. Wilson · Tue, 22 Dec 2026, 13:00 GMT-8 · AV Layers"');
  expect(page).toContain(`property="og:url" content="${base}?t=2026-12-22T21%3A00%3A00.000Z"`);
  expect(page).toContain(`rel="canonical" href="${base}"`);
  expect(page).not.toMatch(/private-run|12\.345/);
  const headers = { 'If-None-Match': response.headers.get('etag')! };
  expect(request(wilson!, { headers }).status).toBe(200);
  expect(request(wilson + '?t=2026-12-22T13:00:00-08:00', { headers }).status).toBe(304);
  expect(request(link, { headers, method: 'HEAD' }).status).toBe(304);
  const later = request(wilson + '?t=2026-12-22T22:00:00Z', { headers });
  expect(later.status).toBe(200);
  expect(await later.text()).toContain('14:00 GMT-8');
});

it('distinguishes the repeated autumn hour and keeps ambiguous or malformed times out of previews', async () => {
  for (const [utc, offset] of [['08', '-7'], ['09', '-8']]) {
    const page = await request(`${wilson}?t=2026-11-01T${utc}:30Z`).text();
    expect(page).toContain(`01:30 GMT${offset}`);
  }
  const untimed = await request(wilson!).text();
  for (const t of ['123', '2026-02-30T12:00Z', '2026-12-22T24:00Z', '2026-12-22', '2026-12-22T21:00', '2026-12-22T21:00Z%22', '2026-12-22T21:00Z&t=2026-12-22T22:00Z']) {
    expect(await request(`${wilson}?t=${t}`).text()).toBe(untimed);
  }
});

it('excludes coordinates and malformed or missing sites from previews', async () => {
  const response = request('%4045.18%2C8.32?model=auto&t=2026-12-22T21:00Z');
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const html = await response.text();
  expect(html).toContain('noindex');
  for (const body of [html, await request('@45.18,8.32').text(), await readFile(new URL('./launches.html', import.meta.url), 'utf8')]) {
    expect(body).toContain(`<meta http-equiv="Content-Security-Policy" content="script-src 'self'"`);
    expect(body).toContain('<meta name="referrer" content="strict-origin"');
  }
  expect(html).not.toMatch(/45\.18|8\.32|og:|canonical/);
  for (const slug of ['missing', '%zz', 'a%2Fb', '@99,100', 'constructor']) {
    const res = request(slug + '?t=2026-12-22T21:00Z');
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).not.toContain('og:');
    expect(body).toContain('href="/launches"');
    expect(body).toContain('<noscript><a href="/launches">Launches</a></noscript>');
  }
  expect(JSON.parse(await readFile(new URL('./public/_routes.json', import.meta.url), 'utf8'))).toEqual({
    version: 1, include: ['/launches/*'], exclude: ['/launches/']
  });
});

it('adds the Cloudflare Web Analytics script only to named public launch pages when enabled', async () => {
  const shell = await readFile(new URL('./launches.html', import.meta.url), 'utf8');
  const names = Object.fromEntries([...sites.bySlug].map(([slug, site]) =>
    [slug, [site.english || site.name, [site.regionEnglish || site.region, site.country].filter(Boolean).join(', '), resolveSiteTimeZone(site.lat, site.lon).timeZone]]));
  const analytics = analyticsTag({ [ANALYTICS_ENV]: '1' });
  vi.stubGlobal('LAUNCH_HEAD', { shell, names, moved: { 'us-pnw-old-north': north }, revision: 'release', policy: "frame-ancestors 'none'", analytics });

  const named = await request(south!).text();
  expect(named).toContain(`src="${ANALYTICS_SCRIPT_SRC}"`);
  expect(named).toContain(`integrity="${ANALYTICS_INTEGRITY}"`);
  expect(named).toContain('"spa":false');

  for (const excluded of ['@45.18,8.32', '%4045.18%2C8.32', 'missing']) {
    expect(await request(excluded).text()).not.toContain('cloudflareinsights');
  }
});

it('preloads the launch page chunk, style, and catalog on named and coordinate pages, not on /launches or 404', async () => {
  const shell = await readFile(new URL('./launches.html', import.meta.url), 'utf8');
  const names = Object.fromEntries([...sites.bySlug].map(([slug, site]) =>
    [slug, [site.english || site.name, [site.regionEnglish || site.region, site.country].filter(Boolean).join(', '), resolveSiteTimeZone(site.lat, site.lon).timeZone]]));
  const preload = {
    scripts: ['/assets/l-page.js'],
    styles: ['/assets/s-page.css'],
    catalog: 'https://api.windmark.app/v1/catalog'
  };
  vi.stubGlobal('LAUNCH_HEAD', { shell, names, moved: { 'us-pnw-old-north': north }, revision: 'release', policy: "frame-ancestors 'none'", analytics: '', preload });

  const expectedLinks = [
    '<link rel="modulepreload" href="/assets/l-page.js" crossorigin>',
    '<link rel="preload" as="style" href="/assets/s-page.css" crossorigin>',
    '<link rel="preload" as="fetch" href="https://api.windmark.app/v1/catalog" crossorigin>'
  ];

  for (const slug of [south!, '@45.18,8.32', '%4045.18%2C8.32']) {
    const res = request(slug);
    expect(res.status).toBe(200);
    const body = await res.text();
    for (const link of expectedLinks) expect(body).toContain(link);
  }

  const missing = request('missing');
  expect(missing.status).toBe(404);
  const directory = worker.fetch(new Request('https://preview.test/launches'));
  expect(directory.status).toBe(404);
  for (const body of [shell, await missing.text(), await directory.text()]) {
    expect(body).not.toContain('rel="modulepreload"');
    expect(body).not.toContain('rel="preload"');
    expect(body).not.toContain('/v1/catalog');
  }
});
