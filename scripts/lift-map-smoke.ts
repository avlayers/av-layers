import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createServer as createVite } from 'vite';
import type { LiftMapCheck } from '../apps/preview/lift-map-check';

/**
 * Renders a synthetic lift mosaic with the real LiftMapLayer in Chromium and compares the
 * pixels with the CPU colouriser (±3 per channel, premultiplied by the blend onto clear).
 */
export async function liftMapSmoke(options: { channel?: string; headed?: boolean } = {}): Promise<{ ok: boolean; checks: LiftMapCheck[]; errors: string[] }> {
  const root = join(import.meta.dirname, '..', 'apps/preview');
  const vite = await createVite({ configFile: false, root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><script type="module" src="/lift-map-check.ts"></script></body></html>';
  const server = createServer((request, response) => {
    if (request.url === '/' || request.url === '/index.html') { void vite.transformIndexHtml('/', html).then(page => { response.setHeader('content-type', 'text/html'); response.end(page); }); return; }
    vite.middlewares(request, response);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing listener');
  const browser = await chromium.launch({ headless: !options.headed, ...(options.channel ? { channel: options.channel } : {}) });
  const errors: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: 512, height: 512 } });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${address.port}/`);
    await page.waitForFunction(() => 'liftMapCheck' in window, undefined, { timeout: 60_000 });
    const checks = await page.evaluate(() => (window as unknown as { liftMapCheck: () => Promise<LiftMapCheck[]> }).liftMapCheck());
    const ok = !errors.length && checks.every(check => check.drawn === 1 && check.compared > 5000 && check.mismatched === 0);
    return { ok, checks, errors };
  } finally {
    await browser.close();
    server.close();
    await vite.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await liftMapSmoke({ headed: process.argv.includes('--headed') });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}
