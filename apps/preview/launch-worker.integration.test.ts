import { readFile } from 'node:fs/promises';
import { beforeEach, expect, it, vi } from 'vitest';
import { createSiteSlugIndex } from './src/features/sites/site-slug';
import worker from './launch-worker';

const sites = createSiteSlugIndex([
  { lat: 1, lon: 2, name: 'North <&> "$1"', region: 'PNW', country: 'US' },
  { lat: 1, lon: 3, name: 'North <&> "$1"', region: 'PNW', country: 'US' },
  { lat: 1, lon: 4, name: 'South', country: 'NZ' },
  { lat: 46.23, lon: 7.36, name: 'Sitten', english: 'Sion', region: 'Wallis', regionEnglish: 'Valais', country: 'CH' }
]);
const [north, other, south, sion] = [...sites.bySlug.keys()];
const request = (slug: string, init?: RequestInit) => worker.fetch(new Request(`https://preview.test/launches/${slug}`, init));

beforeEach(async () => {
  const shell = await readFile(new URL('./launches.html', import.meta.url), 'utf8');
  const names = Object.fromEntries([...sites.bySlug].map(([slug, site]) =>
    [slug, [site.english || site.name, [site.regionEnglish || site.region, site.country].filter(Boolean).join(', ')]]));
  vi.stubGlobal('LAUNCH_HEAD', { shell, names, revision: 'release', policy: "frame-ancestors 'none'" });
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

it('excludes coordinates and malformed or missing sites from previews', async () => {
  const response = request('%4045.18%2C8.32?model=auto');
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
    const res = request(slug);
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).toContain('href="/launches"');
    expect(body).toContain('<noscript><a href="/launches">Launches</a></noscript>');
  }
  expect(JSON.parse(await readFile(new URL('./public/_routes.json', import.meta.url), 'utf8'))).toEqual({
    version: 1, include: ['/launches/*'], exclude: ['/launches/']
  });
});
