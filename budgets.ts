/**
 * Every build size cap, in bytes: gzip for browser bundles, the raw script for Cloudflare Workers. How a cap moves:
 * [bundle caps](docs/preview-performance.md#bundle-caps).
 */
interface Groups { entry: number; firstForecast: number; lazy: number }
interface Browser { js: Groups; css: Groups; mapWorker?: number; features: Record<string, { js: number; css?: number }> }

export const budgets = {
  /** v1, the map app (apps/preview). The first forecast counts MapLibre GL and the deck.gl/luma.gl wind renderer. */
  map: {
    js: { entry: 74_000, firstForecast: 802_700, lazy: 276_300 },
    css: { entry: 14_500, firstForecast: 18_500, lazy: 19_900 },
    mapWorker: 152_000,
    features: {
      Glide: { js: 16_800, css: 2_900 },
      '3D view': { js: 250_200, css: 2_800 },
      'Airspace inspector': { js: 6_000, css: 1_200 },
      'Wave transect': { js: 6_500 },
      Ridge: { js: 5_100 },
      'XC reach': { js: 9_600 },
      'FAI rings': { js: 4_500 },
      Guide: { js: 21_500, css: 3_500 },
      Sheets: { js: 8_100, css: 3_500 }
    }
  },
  /** v1's standalone launch pages, which stay free of MapLibre. */
  launches: {
    js: { entry: 66_200, firstForecast: 66_200, lazy: 163_400 },
    css: { entry: 5_800, firstForecast: 5_800, lazy: 13_000 },
    features: {
      'Launch downloads': { js: 21_400 }
    }
  },
  /**
   * v1's service worker script. Its precache list names every hashed chunk, so the bytes move with chunk names, up to
   * 17 either way, and the production API address is longer than a fixture build's.
   */
  serviceWorker: 12_330,
  /** v2 (apps/web), slightly above the current size: enough for a fix, too little for another library. */
  web: {
    js: { entry: 100_480, firstForecast: 529_890, lazy: 172_550 },
    css: { entry: 18_300, firstForecast: 18_300, lazy: 0 },
    mapWorker: 150_000,
    features: {
      'XC reach': { js: 12_100 },
      '3D view': { js: 250_600, css: 1_800 },
      'Offline areas': { js: 26_200 }
    }
  },
  /** Cloudflare Workers: the raw size of each app's `dist/index.js` ([serving budgets](docs/serving-budgets.md)). */
  workers: { api: 1_020_000, mcp: 960_000, tiles: 32_000 }
} as const satisfies { map: Browser; launches: Browser; serviceWorker: number; web: Browser; workers: Record<string, number> };
