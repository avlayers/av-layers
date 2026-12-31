/** The built site for the checks of v2, the browser that opens it, and the days of the places that they look at. */
import { HOUR_MS } from '@av/contracts/time';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContextOptions, type CDPSession } from 'playwright';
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
/** Bytes per second in a Mbit/s. */
const MEGABIT = 125_000;
/** Simulated device viewport, network and CPU profile shared by browser speed and route replay scripts. */
export interface DeviceProfile {
  readonly screen: BrowserContextOptions;
  /** Mbit/s down (up is one fifth), and RTT ms. */
  readonly speed: number;
  readonly latency: number;
  /** CPU throttling divisor. */
  readonly slowdown: number;
}
export const BROWSER_DEVICES = {
  phone: {
    screen: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
    speed: 5,
    latency: 100,
    slowdown: 4
  },
  desktop: {
    screen: { viewport: { width: 1440, height: 900 } },
    speed: 50,
    latency: 30,
    slowdown: 1
  }
} as const satisfies Record<string, DeviceProfile>;
/** Apply network and CPU emulation on an active CDP session. */
export async function emulateDevice(tools: CDPSession, { speed, latency, slowdown }: DeviceProfile): Promise<void> {
  await tools.send('Network.enable');
  await tools.send('Network.emulateNetworkConditions', {
    offline: false,
    latency,
    downloadThroughput: speed * MEGABIT,
    uploadThroughput: (speed * MEGABIT) / 5
  });
  await tools.send('Emulation.setCPUThrottlingRate', { rate: slowdown });
}
/** The browser of Playwright, or else the installed one. */
export const openBrowser = (args: string[] = []): Promise<Browser> =>
  chromium.launch({ args }).catch(() => chromium.launch({ args, channel: 'chrome' }));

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
