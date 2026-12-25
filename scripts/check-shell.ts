import { chromium } from 'playwright';
import { preview } from 'vite';
import { ApiClient } from '@av/client';
import { coveredPoint } from './smoke-api.js';

/** Boot the built shell against the previous Worker or the still-live shell against its replacement. */
export async function checkShell(origin: string, api: string, revision: string, local: boolean): Promise<void> {
  const client = new ApiClient({ baseUrl: api });
  const catalog = await client.catalog(), published = catalog.filter(item => item.available);
  const entry = published.find(item => item.model === 'gfs') ?? published[0];
  if (!entry) return;
  const { model } = entry, build = await client.latest(model);
  const withdrawn = new Set([...(entry.rolledBackFrom ?? []), ...(build.rolledBackFrom ?? [])]);
  // A fresh catalog can already withdraw the build a lagging /latest names.
  const current = withdrawn.has(build.manifest.buildId) ? entry.latestBuildId : build.manifest.buildId;
  const through = Date.now() + 120_000;
  const run = build.retained?.find(item => item.buildId !== current && !withdrawn.has(item.buildId) && Date.parse(item.expiresAt) > through)?.buildId ?? current;
  if (!run || withdrawn.has(run)) throw new Error('Catalog and latest disagree on withdrawn builds');
  const held = await client.run(model, run);
  const { lat, lon } = await coveredPoint(client, held, held.manifest.surfaces[0].layers);
  const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
  let server;
  try {
    if (local) {
      server = await preview({ root: 'apps/preview', preview: { host: '127.0.0.1', port: 0 } });
      origin = new URL(server.resolvedUrls!.local[0]).origin;
    }
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const open = async (path: string) => {
      await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
      if (await page.locator('meta[name="build-deployment"]').getAttribute('content') !== revision) throw new Error('Wrong shell revision');
    };
    const read = (matches: (path: string) => boolean) => page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.origin === api && response.ok() && matches(url.pathname);
    }, { timeout: 45_000 });
    await Promise.all([
      read(path => path === '/v1/catalog'),
      // v1 requests map tiles first, v2 the hours at the centre of the map.
      read(path => path.startsWith(`/tiles/${model}/`) || path.startsWith(`/v1/models/${model}/runs/`) && /\/data\/|\/sample$/.test(path)),
      open(`/?lat=${lat}&lon=${lon}&z=7&model=${model}`)
    ]);
    // The Clock's tape, or the timeline of the shell before it: the still-live shell a deploy checks can be either until the Clock's first deploy is the one being replaced. v2 has a time bar (docs/swap.md).
    await page.locator('.ck-track, .ct-track, [data-shell="ready"] .timebar, [data-shell="ready"] .weekline').first().waitFor();
    const base = `/v1/models/${model}/runs/${run}`;
    await Promise.all([
      read(path => path === base), read(path => path === base + '/sample'),
      held.manifest.surfaces.some(s => s.profiles) && read(path => path === base + '/profile'),
      open(`/launches/@${lat},${lon}?model=${model}&run=${run}`)
    ]);
    await page.locator('.launch-chart-host.av-windgram-host svg').first().waitFor();
  } finally { await Promise.all([browser.close(), server?.close()]); }
}
