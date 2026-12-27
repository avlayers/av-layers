/** The built site for the checks of v2, the browser that opens it, and the days of the places that they look at. */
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
/** 3D without a graphics card. */
export const SOFTWARE_3D = ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
/** The browser of Playwright, or else the installed one. */
export const openBrowser = (args: string[] = []): Promise<Browser> =>
  chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));

const HOUR_MS = 3_600_000;
/** Hours the sun of a place is ahead of UTC. */
const aheadAt = (lon: number): number => Math.round(lon / 15);
/** An hour of a day at a place, in the time of the sun, ms. `day` 0 is today. */
export function sunTime(lon: number, day: number, hour: number): number {
  const ahead = aheadAt(lon);
  const today = Math.floor((Date.now() / HOUR_MS + ahead) / 24);
  return ((today + day) * 24 + hour - ahead) * HOUR_MS;
}
/** `Saturday` */
export const todayAt = (lon: number): string =>
  new Date(Date.now() + aheadAt(lon) * HOUR_MS).toLocaleDateString('en', { weekday: 'long', timeZone: 'UTC' });
