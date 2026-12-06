import * as z from 'zod';
import { catalogSchema, clientLatestSchema, frameProvenanceSchema, manifestV5Schema, modelPointerSchema, multiPointSampleResponseSchema, paletteSchema,
  profileResponseSchema, provenanceSchema, sampleResponseV5Schema } from '@av/contracts';
import { frameLayoutSchema, windFrameSchema } from '@av/contracts/wind-data';
import { windSeriesLayoutSchema } from '@av/contracts/wind-series';

/**
 * The API's documented routes: method GET, a Hono `:param` path, the zod parameters the Worker checks and the responses
 * `docs/reference/openapi.json` lists. `pnpm docs:generate` writes the document from this table (`openapi.ts`).
 */
export interface Route {
  path: string;
  params: z.ZodObject;
  query: z.ZodObject;
  ok: { status: 200 | 204; description: string; type?: string; schema?: z.ZodType };
  problems: readonly ProblemStatus[];
}
type ProblemStatus = 400 | 404 | 409 | 429 | 503;

const param = z.string().min(1).max(128);
const binary = z.string().meta({ format: 'binary' });
const manifest = manifestV5Schema.meta({ id: 'PublishedManifest' });
const problems = [400, 404, 409, 429, 503] as const;
const none = z.object({});
const run = z.object({ model: param, buildId: param });
const point = z.object({ lat: z.string(), lon: z.string(), frame: z.string().optional(), layers: z.string().optional() });
const ok = (schema: z.ZodType, description = 'Successful response', type = 'application/json') => ({ status: 200 as const, description, type, schema });
const route = (path: string, params: z.ZodObject, query: z.ZodObject, success: Route['ok']): Route => ({ path, params, query, ok: success, problems });

const healthSchema = z.object({ ok: z.boolean(), deploymentId: z.string().optional(), capabilities: z.array(z.string()).optional(),
  readers: z.record(z.string(), z.string()).optional() });

export const ROUTES = {
  health: route('/healthz', none, none, ok(healthSchema)),
  liftFallback: route('/v1/events/lift-fallback', none,
    z.object({ model: param, layer: param, scope: z.enum(['frame', 'build', 'device']), raster: z.enum(['coarse', 'full']) }),
    { status: 204, description: 'Fallback report logged' }),
  catalog: route('/v1/catalog', none, none, ok(catalogSchema)),
  latest: route('/v1/models/:model/latest', z.object({ model: param }), z.object({ expand: z.enum(['manifest']).optional() }),
    ok(clientLatestSchema.extend({ manifest: manifest.optional() }))),
  runs: route('/v1/models/:model/runs', z.object({ model: param }), none, ok(z.object({ model: z.string(), retained: modelPointerSchema.shape.retained }))),
  build: route('/v1/models/:model/runs/:buildId', run, none, ok(manifest)),
  provenance: route('/v1/models/:model/runs/:buildId/provenance', run, z.object({ frame: param.optional() }), ok(z.union([provenanceSchema, frameProvenanceSchema]))),
  tileJson: route('/v1/models/:model/runs/:buildId/layers/:layer/:frame/tilejson.json', run.extend({ layer: param, frame: param }), none,
    ok(z.object({ tilejson: z.literal('3.0.0'), name: z.string(), tiles: z.array(z.string()), minzoom: z.number(), maxzoom: z.number(), bounds: z.array(z.number()) }))),
  dataLayout: route('/v1/models/:model/runs/:buildId/data-layout', run, none,
    ok(frameLayoutSchema.meta({ id: 'NumericFrameLayout' }), 'Numeric frame layout shared by every frame of the build')),
  dataFrame: route('/v1/models/:model/runs/:buildId/data/:frame', run.extend({ frame: param }), none,
    ok(windFrameSchema.meta({ id: 'WindFrameDescriptor' }), 'Numeric wind frame descriptor')),
  dataPack: route('/v1/models/:model/runs/:buildId/data/:frame/pack', run.extend({ frame: param }), z.object({ spans: z.string() }),
    ok(binary, 'The named chunk spans of one frame (`kind:first-last`, comma separated), verified and joined in order', 'application/octet-stream')),
  dataChunk: route('/v1/models/:model/runs/:buildId/data/:frame/:kind/:tile', run.extend({ frame: param, kind: param, tile: param }), none,
    ok(binary, 'Verified numeric wind, fine, overview, lift or scalar field chunk (single tile or start-end span)', 'application/octet-stream')),
  series: route('/v1/models/:model/runs/:buildId/series', run, none, ok(windSeriesLayoutSchema.meta({ id: 'NumericSeriesLayout' }))),
  seriesPack: route('/v1/models/:model/runs/:buildId/series/pack', run, z.object({ runs: z.string() }),
    ok(binary, 'The named chunk runs (`kind:window:first-last`, comma separated), each chunk as its bytes for every frame of its window in order, verified and joined as asked', 'application/octet-stream')),
  sample: route('/v1/models/:model/runs/:buildId/sample', run, point, ok(sampleResponseV5Schema)),
  samples: route('/v1/models/:model/runs/:buildId/samples', run, z.object({ points: z.string(), frame: z.string().optional(), layers: z.string().optional() }), ok(multiPointSampleResponseSchema)),
  routePack: route('/v1/models/:model/runs/:buildId/route-pack', run, z.object({ block: z.string(), day: z.string() }),
    ok(z.string(), 'Route layers for one 16 × 16 block of route grid cells over one local day of frames; layout in `@av/contracts/route-pack`', 'application/octet-stream')),
  routePacks: route('/v1/models/:model/runs/:buildId/route-packs', run, z.object({ blocks: z.string(), day: z.string() }),
    ok(z.string(), 'The route packs of up to 8 blocks (`x,y;x,y`) for one local day, each as a `u32` little-endian length and its bytes, in the order asked; 512 KiB of values at most; layout in `@av/contracts/route-pack`', 'application/octet-stream')),
  profile: route('/v1/models/:model/runs/:buildId/profile', run, point, ok(profileResponseSchema)),
  paletteJson: route('/v1/palettes/:id.json', z.object({ id: param }), none, ok(paletteSchema, 'Palette metadata')),
  paletteSvg: route('/v1/palettes/:id.svg', z.object({ id: param }), none, ok(z.string(), 'Palette legend SVG', 'image/svg+xml')),
  tile: route('/tiles/:model/:buildId/:layer/:frame/:z/:x/:y.webp', z.object({ model: param, buildId: param, layer: param, frame: param, z: param, x: param, y: param }), none,
    ok(binary, 'Rendered lossless WebP tile', 'image/webp')),
  openApi: { path: '/openapi.json', params: none, query: none, ok: { status: 200, description: 'OpenAPI 3.1 document' }, problems: [] },
  docs: { path: '/docs', params: none, query: none, ok: { status: 200, description: 'Interactive API documentation' }, problems: [] }
} satisfies Record<string, Route>;
