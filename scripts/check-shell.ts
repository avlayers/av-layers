import { pathToFileURL } from 'node:url';
import pRetry from 'p-retry';
import { chromium, type Page } from 'playwright';
import { preview } from 'vite';
import { ApiClient } from '@av/client';
import { coveredPoint, pageApiOrigin, readResponseBytes } from './smoke-api.js';

const BUILD_MARKER_RE = /name="build-deployment" content="([^"]+)"/;
// The Clock's tape, or the timeline of the shell before it: the still-live shell a deploy checks can be either until the Clock's first deploy is the one being replaced. v2 has a time bar (docs/swap.md).
const TIME_BAR_SELECTOR = '.ck-track, .ct-track, [data-shell="ready"] .timebar, [data-shell="ready"] .weekline';
const ENTRY_MODULE_RE = /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']|<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']module["']/i;
const BLOCKED_THIRD_PARTY = 'https://static.cloudflareinsights.com/beacon.min.js/blocked';

export interface EntryLoadTarget {
  readonly path: string;
  readonly ready: string;
}

/**
 * Verifies each page shows a Reload button within 5 s when its entry module returns 404,
 * and shows none when the entry works while a third-party script is blocked.
 */
export async function checkEntryLoadFailure(
  openPageForCheck: () => Promise<Page>,
  origin: string,
  targets: readonly EntryLoadTarget[]
): Promise<void> {
  const base = origin.replace(/\/+$/, '');
  for (const { path, ready } of targets) {
    const url = `${base}${path}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
    const html = await res.text();
    const match = ENTRY_MODULE_RE.exec(html);
    const src = match?.[1] ?? match?.[2];
    if (!src) throw new Error(`Missing module entry script on ${path}`);
    const entryUrl = new URL(src, url).href;

    const failed = await openPageForCheck();
    try {
      await failed.route(entryUrl, route => route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' }));
      await failed.goto(url, { waitUntil: 'domcontentloaded' });
      await failed.getByRole('button', { name: 'Reload' }).waitFor({ state: 'visible', timeout: 5_000 });
    } finally {
      await failed.close();
    }

    const blocked = await openPageForCheck();
    const notes: string[] = [];
    blocked.on('pageerror', err => notes.push(`pageerror: ${err}`));
    blocked.on('console', msg => { if (msg.type() === 'error') notes.push(`console: ${msg.text()}`); });
    try {
      await blocked.route('https://static.cloudflareinsights.com/**', route => route.abort());
      await blocked.route('https://cloudflareinsights.com/**', route => route.abort());
      if (!html.includes('cloudflareinsights.com')) {
        await blocked.addInitScript(`(() => {
          const inject = () => {
            if (!document.head) return false;
            const s = document.createElement('script');
            s.defer = true;
            s.src = ${JSON.stringify(BLOCKED_THIRD_PARTY)};
            document.head.append(s);
            return true;
          };
          if (!inject()) {
            new MutationObserver((_, observer) => {
              if (inject()) observer.disconnect();
            }).observe(document, { childList: true, subtree: true });
          }
        })();`);
      }
      await blocked.goto(url, { waitUntil: 'domcontentloaded' });
      try {
        await blocked.locator(ready).first().waitFor({ timeout: 30_000 });
      } catch (err) {
        throw new Error(`${(err as Error).message}${notes.length ? `\n${notes.join('\n')}` : ''}`);
      }
      if (await blocked.getByRole('button', { name: 'Reload' }).count()) {
        throw new Error(`Unexpected Reload button on ${path} when third-party script was blocked`);
      }
    } finally {
      await blocked.close();
    }
  }
}

export interface CheckShellOptions {
  /** Also open `/v2/` and verify its API reads and time bar. */
  v2?: boolean;
}

async function openPage(page: Page, url: string, revision: string): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  if (await page.locator('meta[name="build-deployment"]').getAttribute('content') !== revision) throw new Error('Wrong shell revision');
}

function waitForApi(page: Page, apiOrigin: string, matches: (path: string) => boolean) {
  return page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === apiOrigin && response.ok() && matches(url.pathname);
  }, { timeout: 45_000 });
}

/**
 * Boot the built shell against the previous Worker or the live shell against the API.
 * Catches a page that fails to start, cannot read the API, or draws no time bar; leaves WebGL canvas pixels unchecked.
 */
export async function checkShell(origin: string, api: string, revision: string, local: boolean, options?: CheckShellOptions): Promise<void> {
  origin = origin.replace(/\/+$/, '');
  const apiOrigin = new URL(api).origin;
  const client = new ApiClient({ baseUrl: apiOrigin });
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
    const checkMap = async (page: Page, basePath: string) => {
      await Promise.all([
        waitForApi(page, apiOrigin, path => path === '/v1/catalog'),
        // The tiles of the layer in the link.
        waitForApi(page, apiOrigin, path => path.startsWith(`/tiles/${model}/`) || path.startsWith(`/v1/models/${model}/runs/`) && path.includes('/data/')),
        openPage(page, `${origin}${basePath}?lat=${lat}&lon=${lon}&z=7&model=${model}&layer=thermal-velocity`, revision)
      ]);
      await page.locator(TIME_BAR_SELECTOR).first().waitFor();
    };
    const page = await browser.newPage({ serviceWorkers: 'block' });
    await checkMap(page, '/');
    const base = `/v1/models/${model}/runs/${run}`;
    await Promise.all([
      waitForApi(page, apiOrigin, path => path === base),
      waitForApi(page, apiOrigin, path => path === base + '/sample'),
      held.manifest.surfaces.some(s => s.profiles) && waitForApi(page, apiOrigin, path => path === base + '/profile'),
      openPage(page, `${origin}/launches/@${lat},${lon}?model=${model}&run=${run}`, revision)
    ]);
    await page.locator('.launch-wg-panel .launch-chart-host svg').first().waitFor();
    if (options?.v2) {
      const v2Page = await browser.newPage({ serviceWorkers: 'block' });
      try { await checkMap(v2Page, '/v2/'); }
      finally { await v2Page.close(); }
    }
    if (local) {
      const mapQuery = `?lat=${lat}&lon=${lon}&z=7&model=${model}&layer=thermal-velocity`;
      const launchPath = `/launches/@${lat},${lon}?model=${model}&run=${run}`;
      await checkEntryLoadFailure(() => browser.newPage({ serviceWorkers: 'block' }), origin, [
        { path: `/${mapQuery}`, ready: TIME_BAR_SELECTOR },
        { path: launchPath, ready: '.launch-chart-host.av-windgram-host svg' },
        ...(options?.v2 ? [{ path: `/v2/${mapQuery}`, ready: TIME_BAR_SELECTOR }] : [])
      ]);
    }
  } finally { await Promise.all([browser.close(), server?.close()]); }
}

/** Read the live page's `build-deployment` marker and the API origin its CSP was built with. */
export async function readLivePage(origin: string, fetchImpl: typeof fetch = fetch): Promise<{ marker: string; apiOrigin: string | null }> {
  const response = await fetchImpl(origin, { cache: 'no-store', headers: { accept: 'text/html' }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Live site ${origin} returned status ${response.status}`);
  }
  const html = new TextDecoder().decode(await readResponseBytes(response));
  const marker = BUILD_MARKER_RE.exec(html)?.[1];
  if (!marker) throw new Error(`Missing build-deployment marker at ${origin}`);
  return { marker, apiOrigin: pageApiOrigin(response.headers.get('content-security-policy')) };
}

/**
 * Open the live public site (`/` with `/launches`, and `/v2/` map) with one retry before failing.
 * Catches a page that fails to start, cannot read the API, or draws no time bar; leaves WebGL canvas pixels unchecked.
 */
export async function checkLiveSite(
  origin: string,
  api: string,
  deps?: { fetchImpl?: typeof fetch; runShell?: typeof checkShell; minTimeoutMs?: number }
): Promise<string> {
  const normalizedOrigin = origin.replace(/\/+$/, '');
  const normalizedApi = api.replace(/\/+$/, '');
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const runShell = deps?.runShell ?? checkShell;
  return pRetry(async () => {
    const { marker, apiOrigin } = await readLivePage(normalizedOrigin, fetchImpl);
    await runShell(normalizedOrigin, apiOrigin ?? normalizedApi, marker, false, { v2: true });
    return marker;
  }, { retries: 1, minTimeout: deps?.minTimeoutMs ?? 5_000 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const origin = process.env.SITE_ORIGIN?.trim(), api = process.env.API_BASE_URL?.trim();
  if (!origin || !api) {
    console.error('SITE_ORIGIN and API_BASE_URL are required');
    process.exit(2);
  }
  await checkLiveSite(origin, api).then(
    marker => { console.log(JSON.stringify({ ok: true, origin, api, marker })); process.exit(0); },
    error => { console.error(error); process.exit(1); }
  );
}
