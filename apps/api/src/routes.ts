import * as z from '@av/contracts/zod';
import { catalogSchema, clientLatestSchema, healthSchema, frameProvenanceSchema, manifestV5Schema, modelPointerSchema, multiPointSampleResponseSchema, paletteSchema,
  profileResponseSchema, provenanceSchema, sampleResponseV5Schema } from '@av/contracts';
import { transectResponseSchema } from '@av/contracts/transect';
import { XC_POLARS } from '@av/contracts/xc-file';
import { controlledAirspaceSchema, routeEstimateResponseSchema, XC_QUERY_MODES } from '@av/contracts/xc-route';
import { frameLayoutSchema, windFrameSchema } from '@av/contracts/wind-data';
import { windSeriesLayoutSchema } from '@av/contracts/wind-series';

/**
 * The API's documented routes: method GET, a Hono `:param` path, zod parameters and the responses
 * `docs/reference/openapi.json` lists. `pnpm docs:generate` writes the document from this table (`openapi.ts`). The
 * Worker checks parameters against these schemas only for routes registered through `get()` in `index.ts`; the rest
 * check by hand and use the schemas for documentation.
 */
export interface Route {
  limiter: 'Sample' | 'Numeric' | null;
  path: string;
  params: z.ZodMiniObject;
  query: z.ZodMiniObject;
  ok: { status: 200 | 204; description: string; type?: string; schema?: z.ZodMiniType };
  problems: readonly ProblemStatus[];
  /** Answers `If-None-Match` with 304. */
  etag: boolean;
}
type ProblemStatus = 400 | 404 | 409 | 429 | 500 | 503;

const param = z.string().check(z.minLength(1), z.maxLength(128));
const shortQuery = z.string().check(z.maxLength(32));
const textQuery = z.string().check(z.maxLength(128));
const binary = z.string().register(z.globalRegistry, { format: 'binary' });
const manifest = manifestV5Schema.clone().register(z.globalRegistry, { id: 'PublishedManifest' });
// Problem statuses by route group. Every route answers 400 for an unknown query key and 503 when the isolate is full.
const base = [400, 500, 503] as const, model = [400, 404, 500, 503] as const, point = [400, 404, 429, 500, 503] as const, numeric = [400, 404, 409, 429, 500, 503] as const;
const none = z.object({});
const run = z.object({ model: param, buildId: param });
const located = z.object({ lat: z.string(), lon: z.string(), frame: z.optional(z.string()), layers: z.optional(z.string()) });
const ok = (schema: z.ZodMiniType, description = 'Successful response', type = 'application/json') => ({ status: 200 as const, description, type, schema });
const route = (limiter: Route['limiter'], path: string, params: z.ZodMiniObject, query: z.ZodMiniObject, success: Route['ok'], problems: Route['problems'], etag = true): Route =>
  ({ limiter, path, params, query, ok: success, problems, etag });

const runRoot = '/v1/models/:model/runs/:buildId';
const historyRoot = '/v1/history/:model/runs';
export const ROUTES = {
  health: route(null, '/healthz', none, none, ok(healthSchema), base, false),
  liftFallback: route('Sample', '/v1/events/lift-fallback', none,
    z.object({ model: param, layer: param, scope: z.enum(['frame', 'build', 'device', 'cpu']), raster: z.enum(['coarse', 'full']) }),
    { status: 204, description: 'Fallback report logged' }, [400, 429, 500, 503], false),
  catalog: route(null, '/v1/catalog', none, none, ok(catalogSchema), base),
  latest: route(null, '/v1/models/:model/latest', z.object({ model: param }), z.object({ expand: z.optional(z.enum(['manifest'])) }),
    ok(z.extend(clientLatestSchema, { manifest: z.optional(manifest) })), model),
  runs: route(null, '/v1/models/:model/runs', z.object({ model: param }), none, ok(z.object({ model: z.string(), retained: modelPointerSchema.shape.retained })), model),
  build: route(null, runRoot, run, none, ok(manifest), model),
  provenance: route(null, `${runRoot}/provenance`, run, z.object({ frame: z.optional(param) }), ok(z.union([provenanceSchema, frameProvenanceSchema])), model),
  dataLayout: route('Numeric', `${runRoot}/data-layout`, run, none,
    ok(frameLayoutSchema.clone().register(z.globalRegistry, { id: 'NumericFrameLayout' }), 'Numeric frame layout shared by every frame of the build'), numeric),
  dataFrame: route('Numeric', `${runRoot}/data/:frame`, z.extend(run, { frame: param }), none,
    ok(windFrameSchema.clone().register(z.globalRegistry, { id: 'WindFrameDescriptor' }), 'Numeric wind frame descriptor'), numeric),
  dataPack: route('Numeric', `${runRoot}/data/:frame/pack`, z.extend(run, { frame: param }), z.object({ spans: z.string() }),
    ok(binary, 'The named chunk spans of one frame (`kind:first-last`, comma separated), verified and joined in order', 'application/octet-stream'), numeric),
  dataChunk: route('Numeric', `${runRoot}/data/:frame/:kind/:tile`, z.extend(run, { frame: param, kind: param, tile: param }), none,
    ok(binary, 'Verified numeric wind, fine, overview, lift or scalar field chunk (single tile or start-end span)', 'application/octet-stream'), numeric),
  series: route('Numeric', `${runRoot}/series`, run, none, ok(windSeriesLayoutSchema.clone().register(z.globalRegistry, { id: 'NumericSeriesLayout' })), point, false),
  seriesPack: route('Numeric', `${runRoot}/series/pack`, run, z.object({ runs: z.string(), order: z.optional(z.enum(['frame', 'plane'])) }),
    ok(binary, 'The named chunk runs (`kind:window:first-last`, comma separated), each chunk as its bytes for every frame of its window, verified and joined as asked. `order=plane` returns each planar chunk with one plane across the window', 'application/octet-stream'), point),
  launches: route('Numeric', `${runRoot}/launches/:z/:x/:y`, z.extend(run, { z: param, x: param, y: param }), none,
    ok(binary, 'Every named launch of a z8 tile inside the model, with its forecast for each frame; layout in `@av/contracts/launch-file`. 404 `launches-not-ready` until the run has its launch file, `no-launches` where the tile has none inside the model', 'application/octet-stream'), point),
  xc: route('Numeric', `${runRoot}/xc/:z/:x/:y`, z.extend(run, { z: param, x: param, y: param }), none,
    ok(binary, 'Precomputed 4-polar XC distance tile (`0/0/0` domain overview or `5/{x}/{y}` detail tile) across all daylight frames; layout in `@av/contracts/xc-file`. 404 `xc-not-ready` until the run has its XC file, `no-xc` outside covered tiles', 'application/octet-stream'), point),
  historyRuns: route('Numeric', historyRoot, z.object({ model: param }), z.object({ month: z.optional(z.string()) }), ok(z.object({ model: z.string(), from: z.string(), first: z.optional(z.string()), complete: z.boolean(),
    runs: z.array(z.object({ buildId: z.string(), created: z.string() })) }), 'The model\'s kept runs, oldest first, created in the UTC `month` (YYYY-MM, from 2026-12 to next month), or without it in the 30 UTC days ending today: each production run\'s launch file and manifest outlive the build, without end, and with a month `first` is when the oldest kept run was made. `complete` is false when the list stopped short of the window\'s end. Cached to the end of the UTC hour'), point),
  historyRun: route('Numeric', `${historyRoot}/:buildId`, run, none, ok(manifest, 'A kept run\'s build manifest. 404 `not-kept` when the run is not kept or was withdrawn'), point),
  historyLaunches: route('Numeric', `${historyRoot}/:buildId/launches/:z/:x/:y`, z.extend(run, { z: param, x: param, y: param }), none,
    ok(binary, 'A z8 tile of a kept run\'s launch file, as `…/launches/8/{x}/{y}` serves a live one. 404 `not-kept` when the run is not kept or was withdrawn', 'application/octet-stream'), point),
  sample: route('Sample', `${runRoot}/sample`, run, located, ok(sampleResponseV5Schema), point),
  samples: route('Sample', `${runRoot}/samples`, run, z.object({ points: z.string(), frame: z.optional(z.string()), layers: z.optional(z.string()) }), ok(multiPointSampleResponseSchema), point),
  routePack: route('Sample', `${runRoot}/route-pack`, run, z.object({ block: z.string(), day: z.string(), version: z.optional(z.enum(['1', '2'])) }),
    ok(binary, 'Route layers for one 16 × 16 block of route grid cells over one local day of frames; layout in `@av/contracts/route-pack`', 'application/octet-stream'), point),
  routePacks: route('Sample', `${runRoot}/route-packs`, run, z.object({ blocks: z.string(), day: z.string(), version: z.optional(z.enum(['1', '2'])) }),
    ok(binary, 'The route packs of up to 8 blocks (`x,y;x,y`) for one local day, each as a `u32` little-endian length and its bytes, in the order asked; 512 KiB of values at most; layout in `@av/contracts/route-pack`', 'application/octet-stream'), point),
  routeEstimate: route('Sample', `${runRoot}/route-estimate`, run,
    z.object({
      lat: shortQuery, lon: shortQuery, time: z.optional(textQuery),
      mode: z.optional(z.enum(XC_QUERY_MODES)), controlled: controlledAirspaceSchema,
      polar: z.optional(z.enum(XC_POLARS)),
      speed: z.optional(shortQuery), name: z.optional(textQuery), ground: z.optional(shortQuery)
    }),
    ok(routeEstimateResponseSchema.clone().register(z.globalRegistry, { id: 'RouteEstimateResponse' }), 'Estimated achievable XC distances and suggested multi-mode task turnpoints'), numeric),
  profile: route('Sample', `${runRoot}/profile`, run, located, ok(profileResponseSchema), numeric),
  transect: route('Sample', `${runRoot}/transect`, run, z.object({ points: z.string(), frame: z.optional(param), columns: z.optional(z.string()) }), ok(transectResponseSchema), numeric),
  paletteJson: route(null, '/v1/palettes/:id.json', z.object({ id: param }), none, ok(paletteSchema, 'Palette metadata'), model),
  paletteSvg: route(null, '/v1/palettes/:id.svg', z.object({ id: param }), none, ok(z.string(), 'Palette legend SVG', 'image/svg+xml'), model),
  ridgeManifest: route(null, '/v1/terrain/ridge/:build/manifest', z.object({ build: param }), none,
    ok(binary, 'AVRM 1 built and stored tile bitmaps for ridge-v2 (z10) or ridge-v3 (z11)', 'application/octet-stream'), model),
  ridgeTile: route(null, '/v1/terrain/ridge/:build/:z/:x/:y', z.object({ build: param, z: param, x: param, y: param }), none,
    ok(binary, 'Ridge response tile for ridge-v2 (z10, AVRG 2) or ridge-v3 (z11, AVRG 3)', 'application/octet-stream'), model),
  openApi: route(null, '/openapi.json', none, none, { status: 200, description: 'OpenAPI 3.1 document' }, base),
  docs: route(null, '/docs', none, none, { status: 200, description: 'Interactive API documentation' }, base, false)
} satisfies Record<string, Route>;
