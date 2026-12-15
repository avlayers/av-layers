import { readFile } from 'node:fs/promises';
import { beforeEach, expect, it, vi } from 'vitest';
import { createSiteSlugIndex } from './src/features/sites/site-slug';
import worker from './launch-worker';

const sites = createSiteSlugIndex([
  { lat: 1, lon: 2, name: 'North <&> "$1"', region: 'PNW', country: 'US' },
  { lat: 1, lon: 3, name: 'North <&> "$1"', region: 'PNW', country: 'US' },
  { lat: 1, lon: 4, name: 'South', country: 'NZ' }
]);
const [north, other, south] = [...sites.bySlug.keys()];
const request = (slug: string, init?: RequestInit) => worker.fetch(new Request(`https://preview.test/launches/${slug}`, init));

beforeEach(async () => {
  const shell = await readFile(new URL('./launches.html', import.meta.url), 'utf8');
  const names = Object.fromEntries([...sites.bySlug].map(([slug, site]) => [slug, [site.name, site.country]]));
  vi.stubGlobal('LAUNCH_HEAD', { shell, names, revision: 'release', policy: "frame-ancestors 'none'" });
});

it('serves distinct launch HTML from the first response with stable canonical and social URLs', async () => {
  const response = request(north!.toUpperCase() + '?run=yesterday&t=123');
  const page = await response.text();
  expect(response.status).toBe(200);
  expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
  expect(response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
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
  expect(await request(south!, { method: 'HEAD' }).text()).toBe('');
});

it('excludes coordinates and malformed or missing sites from previews', async () => {
  const response = request('%4045.18%2C8.32?model=auto');
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const html = await response.text();
  expect(html).toContain('noindex');
  expect(html).not.toMatch(/45\.18|8\.32|og:|canonical/);
  for (const slug of ['missing', '%zz', 'a%2Fb', '@99,100', 'constructor']) {
    const res = request(slug);
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('href="/launches"');
  }
  expect(JSON.parse(await readFile(new URL('./public/_routes.json', import.meta.url), 'utf8'))).toEqual({
    version: 1, include: ['/launches/*'], exclude: ['/launches/']
  });
});
