import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnv, type Plugin } from 'vite';
import { createTilesWorker, resolveCatalog, type TilesEnv } from '../apps/tiles/src/index.ts';

/** Mounts the imagery Worker at `/tiles/` of an app's dev server, which then shows satellite without configuration. `root` holds the app's `.env` files. @public (Vite config) */
export function localTiles(root: string, mode: string): Plugin {
  const rawEnv = { ...loadEnv(mode, root, ''), ...process.env };
  const workerEnv: TilesEnv = {
    AV_LOCAL_DEVELOPMENT: 'true',
    AV_REGIONAL_ORTHO: rawEnv.AV_REGIONAL_ORTHO,
    AV_SEASONAL_PRESET: rawEnv.AV_SEASONAL_PRESET,
    SATELLITE_CONFIG: rawEnv.SATELLITE_CONFIG,
    LINZ_API_KEY: rawEnv.LINZ_API_KEY,
    MAPTILER_API_KEY: rawEnv.MAPTILER_API_KEY,
    MAPBOX_ACCESS_TOKEN: rawEnv.MAPBOX_ACCESS_TOKEN,
    CDSE_WMTS_INSTANCE_ID: rawEnv.CDSE_WMTS_INSTANCE_ID,
    SATELLITE_TILE_URL: rawEnv.SATELLITE_TILE_URL,
    SATELLITE_API_KEY: rawEnv.SATELLITE_API_KEY,
    SATELLITE_MAX_ZOOM: rawEnv.SATELLITE_MAX_ZOOM,
    SATELLITE_TILE_SIZE: rawEnv.SATELLITE_TILE_SIZE,
    SATELLITE_ATTRIBUTION: rawEnv.SATELLITE_ATTRIBUTION,
    SATELLITE_SEASONAL_URL: rawEnv.SATELLITE_SEASONAL_URL,
    SATELLITE_SEASONAL_KEY: rawEnv.SATELLITE_SEASONAL_KEY,
    SATELLITE_SEASONAL_ATTRIBUTION: rawEnv.SATELLITE_SEASONAL_ATTRIBUTION,
    SATELLITE_SEASONAL_MAX_ZOOM: rawEnv.SATELLITE_SEASONAL_MAX_ZOOM
  };
  const resolved = resolveCatalog(workerEnv);
  const catalog = resolved.ok ? resolved.catalog : null;
  const worker = createTilesWorker({ cache: null });
  const handle = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url || !req.url.startsWith('/tiles/')) { next(); return; }
    const target = new URL(req.url.slice('/tiles'.length) || '/', `http://${req.headers.host ?? 'localhost:5173'}`);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(', '));
    }
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    void worker.fetch(new Request(target.href, { method: req.method ?? 'GET', headers, signal: abort.signal }), workerEnv)
      .then(async reply => {
        if (res.writableEnded || res.destroyed) return;
        res.statusCode = reply.status;
        reply.headers.forEach((value, key) => res.setHeader(key, value));
        res.end(Buffer.from(await reply.arrayBuffer()));
      }, () => {
        if (!res.headersSent && !res.writableEnded && !res.destroyed) { res.statusCode = 502; res.end(); }
      });
  };
  return {
    name: 'local-tiles-proxy',
    config(_userConfig, { command }) {
      if (command !== 'serve' || rawEnv.VITE_OFFLINE_FIXTURE === 'true') return;
      if (!rawEnv.VITE_SATELLITE_TILES && catalog) {
        return {
          define: {
            'import.meta.env.VITE_SATELLITE_TILES': JSON.stringify('/tiles/v1/satellite/{mode}/{z}/{x}/{y}'),
            'import.meta.env.VITE_SATELLITE_CREDIT': JSON.stringify(rawEnv.VITE_SATELLITE_CREDIT ?? catalog.attribution)
          }
        };
      }
      return undefined;
    },
    configureServer(server) { server.middlewares.use(handle); }
  };
}
