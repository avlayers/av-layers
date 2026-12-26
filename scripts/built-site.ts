/** The built site for the checks of v2, and the browser that opens it. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { preview } from 'vite';

interface Site {
  /** Without a slash at the end. */
  readonly url: string;
  readonly close: () => Promise<void>;
}
const ROOT = fileURLToPath(new URL('../apps/preview', import.meta.url));
/** A launch on the map of v2 that a tap opens. */
export const LAUNCH = '.mark-pin[data-mark^="pin:"]:is([data-form="full"], [data-form="value"])';
/** A site at an address, or without one the site of `pnpm build:site`, served compressed as when deployed. */
export async function openSite(address?: string): Promise<Site> {
  if (address) return { url: address.replace(/\/$/, ''), close: async () => {} };
  if (!existsSync(`${ROOT}/dist/v2/index.html`)) throw new Error('Run pnpm build:site first');
  const server = await preview({ root: ROOT, configFile: false, appType: 'mpa', preview: { host: '127.0.0.1' } });
  return { url: server.resolvedUrls!.local[0]!.replace(/\/$/, ''), close: () => server.close() };
}
/** With 3D, drawn by software. */
export function openBrowser(): Promise<Browser> {
  const args = ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
  return chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));
}
