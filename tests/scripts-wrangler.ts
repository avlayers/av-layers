import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

export const WRANGLER_CONFIG = fileURLToPath(new URL('../apps/api/wrangler.json', import.meta.url));

/** Starts the test Worker `apps/api/test/<entry>` in local workerd over the R2 state persisted at `persistTo`. */
export async function startFixtureWorker(entry: string, persistTo: string) {
  const { unstable_dev } = await import('wrangler');
  return unstable_dev(fileURLToPath(new URL(`../apps/api/test/${entry}`, import.meta.url)), {
    config: WRANGLER_CONFIG, local: true, ip: '127.0.0.1', port: 0, inspectorPort: 0, persist: true, persistTo,
    vars: { AV_LOCAL_DEVELOPMENT: 'true' }, envFiles: [], logLevel: 'error',
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false, enableContainers: false }
  });
}

/** A GET against `origin` that expects 200 within 5 s (or until `signal` aborts) and shows the body otherwise. */
export function okReader(origin: string, signal?: AbortSignal) {
  return async (path: string) => {
    const response = await fetch(origin + path, { signal: AbortSignal.any([AbortSignal.timeout(5_000), ...signal ? [signal] : []]) })
      .catch(error => { throw new Error(`Fixture request failed for ${path}`, { cause: error }); });
    expect(response.status, response.ok ? path : await response.clone().text()).toBe(200);
    return response;
  };
}
