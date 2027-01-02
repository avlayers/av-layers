import * as z from '@av/contracts/zod';
import {
  CLIENT_ERROR_APPS,
  CLIENT_ERROR_BROWSERS,
  CLIENT_ERROR_KINDS,
  CLIENT_ERROR_MAX_MESSAGE,
  CLIENT_ERROR_MAX_REVISION,
  CLIENT_ERROR_MAX_STACK,
  CLIENT_ERROR_PATH
} from '@av/contracts/client-error';
import { launchSitesSchema } from '@av/contracts/launch-file';
import { XC_POLARS } from '@av/contracts/xc-file';
import { controlledAirspaceSchema, XC_QUERY_MODES } from '@av/contracts/xc-route';

export const clientErrorSchema = z.strictObject({
  kind: z.enum(CLIENT_ERROR_KINDS),
  app: z.enum(CLIENT_ERROR_APPS),
  revision: z.string().check(z.minLength(1), z.maxLength(CLIENT_ERROR_MAX_REVISION), z.regex(/^[A-Za-z0-9._-]+$/)),
  browser: z.enum(CLIENT_ERROR_BROWSERS),
  message: z.optional(z.string().check(z.maxLength(CLIENT_ERROR_MAX_MESSAGE))),
  stack: z.optional(z.string().check(z.maxLength(CLIENT_ERROR_MAX_STACK)))
});

/**
 * Paths, rate limits and request parameters. The OpenAPI generator pairs each key with responses.ts.
 * Routes registered through `get()` in index.ts validate with these schemas. Others check by hand.
 */
export interface Route {
  limiter: 'Sample' | 'Numeric' | 'ClientError' | null;
  path: string;
  params: z.ZodMiniObject;
  query: z.ZodMiniObject;
  method?: 'GET' | 'POST';
  body?: z.ZodMiniType;
}

const param = z.string().check(z.minLength(1), z.maxLength(128));
const shortQuery = z.string().check(z.maxLength(32));
const textQuery = z.string().check(z.maxLength(128));
const none = z.object({});
const run = z.object({ model: param, buildId: param });
const located = z.object({ lat: z.string(), lon: z.string(), frame: z.optional(z.string()), layers: z.optional(z.string()) });
const route = (limiter: Route['limiter'], path: string, params: z.ZodMiniObject, query: z.ZodMiniObject,
  extra?: Pick<Route, 'method' | 'body'>): Route => ({ limiter, path, params, query, ...extra });

const runRoot = '/v1/models/:model/runs/:buildId';
const historyRoot = '/v1/history/:model/runs';
export const ROUTES = {
  health: route(null, '/healthz', none, none),
  liftFallback: route('Sample', '/v1/events/lift-fallback', none,
    z.object({ model: param, layer: param, scope: z.enum(['frame', 'build', 'device', 'cpu']), raster: z.enum(['coarse', 'full']) })),
  clientError: route('ClientError', CLIENT_ERROR_PATH, none, none, { method: 'POST', body: clientErrorSchema }),
  catalog: route(null, '/v1/catalog', none, none),
  latest: route(null, '/v1/models/:model/latest', z.object({ model: param }), z.object({ expand: z.optional(z.enum(['manifest'])) })),
  runs: route(null, '/v1/models/:model/runs', z.object({ model: param }), none),
  build: route(null, runRoot, run, none),
  provenance: route(null, `${runRoot}/provenance`, run, z.object({ frame: z.optional(param) })),
  dataLayout: route('Numeric', `${runRoot}/data-layout`, run, none),
  dataFrame: route('Numeric', `${runRoot}/data/:frame`, z.extend(run, { frame: param }), none),
  dataPack: route('Numeric', `${runRoot}/data/:frame/pack`, z.extend(run, { frame: param }), z.object({ spans: z.string() })),
  dataChunk: route('Numeric', `${runRoot}/data/:frame/:kind/:tile`, z.extend(run, { frame: param, kind: param, tile: param }), none),
  series: route('Numeric', `${runRoot}/series`, run, none),
  seriesPack: route('Numeric', `${runRoot}/series/pack`, run, z.object({ runs: z.string(), order: z.optional(z.enum(['frame', 'plane'])) })),
  launchHours: route('Numeric', `${runRoot}/launch-hours/:sites/:frame/:x/:y`, z.extend(run, { sites: launchSitesSchema, frame: param, x: param, y: param }), none),
  launches: route('Numeric', `${runRoot}/launches/:z/:x/:y`, z.extend(run, { z: param, x: param, y: param }), none),
  xc: route('Numeric', `${runRoot}/xc/:z/:x/:y`, z.extend(run, { z: param, x: param, y: param }), none),
  historyRuns: route('Numeric', historyRoot, z.object({ model: param }), z.object({ month: z.optional(z.string()) })),
  historyRun: route('Numeric', `${historyRoot}/:buildId`, run, none),
  historyLaunches: route('Numeric', `${historyRoot}/:buildId/launches/:z/:x/:y`, z.extend(run, { z: param, x: param, y: param }), none),
  sample: route('Sample', `${runRoot}/sample`, run, located),
  samples: route('Sample', `${runRoot}/samples`, run, z.object({ points: z.string(), frame: z.optional(z.string()), layers: z.optional(z.string()) })),
  routePack: route('Sample', `${runRoot}/route-pack`, run, z.object({ block: z.string(), day: z.string(), version: z.optional(z.enum(['1', '2'])) })),
  routePacks: route('Sample', `${runRoot}/route-packs`, run, z.object({ blocks: z.string(), day: z.string(), version: z.optional(z.enum(['1', '2'])) })),
  routeEstimate: route('Sample', `${runRoot}/route-estimate`, run,
    z.object({
      lat: shortQuery, lon: shortQuery, time: z.optional(textQuery),
      mode: z.optional(z.enum(XC_QUERY_MODES)), controlled: controlledAirspaceSchema,
      polar: z.optional(z.enum(XC_POLARS)),
      speed: z.optional(shortQuery), name: z.optional(textQuery), ground: z.optional(shortQuery)
    })),
  profile: route('Sample', `${runRoot}/profile`, run, z.extend(located, { terrain: z.optional(z.literal('model')) })),
  transect: route('Sample', `${runRoot}/transect`, run, z.object({ points: z.string(), frame: z.optional(param), columns: z.optional(z.string()) })),
  paletteJson: route(null, '/v1/palettes/:id.json', z.object({ id: param }), none),
  paletteSvg: route(null, '/v1/palettes/:id.svg', z.object({ id: param }), none),
  ridgeManifest: route(null, '/v1/terrain/ridge/:build/manifest', z.object({ build: param }), none),
  ridgeTile: route(null, '/v1/terrain/ridge/:build/:z/:x/:y', z.object({ build: param, z: param, x: param, y: param }), none),
  openApi: route(null, '/openapi.json', none, none),
  docs: route(null, '/docs', none, none)
} satisfies Record<string, Route>;
