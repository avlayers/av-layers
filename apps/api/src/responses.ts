/** Response schemas and descriptions for the OpenAPI generator. The Worker serves the generated document. */
import { ROUTE_PACK_SIDE, ROUTE_PACKS_MAX, ROUTE_PACKS_MAX_BYTES } from '@av/contracts/route-pack';
import { LAUNCH_ZOOM } from '@av/contracts/launch-file';
import { XC_DETAIL_ZOOM } from '@av/contracts/xc-file';
import { HISTORY_FIRST_MONTH, HISTORY_LIST_DAYS } from '@av/contracts/history';
import { XC_POLARS } from '@av/contracts/layers';
import * as z from '@av/contracts/zod';
import { catalogSchema, clientLatestSchema, healthSchema, frameProvenanceSchema, manifestV5Schema, modelPointerSchema, multiPointSampleResponseSchema, paletteSchema,
  launchHoursResponseSchema, profileResponseSchema, provenanceSchema, sampleResponseV5Schema } from '@av/contracts';
import { transectResponseSchema } from '@av/contracts/transect';
import { routeEstimateResponseSchema } from '@av/contracts/xc-route';
import { frameLayoutSchema, windFrameSchema } from '@av/contracts/wind-data';
import { windSeriesLayoutSchema } from '@av/contracts/wind-series';
import type { ROUTES } from './routes';

interface Responses {
  ok: { status: 200 | 204; description: string; type?: string; schema?: z.ZodMiniType };
  problems: readonly ProblemStatus[];
  /** Answers `If-None-Match` with 304. */
  etag: boolean;
}
type ProblemStatus = 400 | 404 | 409 | 413 | 429 | 500 | 503;

const binary = z.string().register(z.globalRegistry, { format: 'binary' });
const manifest = manifestV5Schema.clone().register(z.globalRegistry, { id: 'PublishedManifest' });
// Problem statuses by route group. Every route answers 400 for an unknown query key and 503 when the isolate is full.
const base = [400, 500, 503] as const, model = [400, 404, 500, 503] as const, point = [400, 404, 429, 500, 503] as const, numeric = [400, 404, 409, 429, 500, 503] as const;
const ok = (schema: z.ZodMiniType, description = 'Successful response', type = 'application/json') => ({ status: 200 as const, description, type, schema });
const responses = (ok: Responses['ok'], problems: Responses['problems'], etag = true): Responses => ({ ok, problems, etag });

export const RESPONSES = {
  health: responses(ok(healthSchema), base, false),
  liftFallback: responses({ status: 204, description: 'Fallback report logged' }, [400, 429, 500, 503], false),
  clientError: responses({ status: 204, description: 'Client error report recorded' }, [400, 413, 429, 500, 503], false),
  catalog: responses(ok(catalogSchema), base),
  latest: responses(ok(z.extend(clientLatestSchema, { manifest: z.optional(manifest) })), model),
  runs: responses(ok(z.object({ model: z.string(), retained: modelPointerSchema.shape.retained })), model),
  build: responses(ok(manifest), model),
  provenance: responses(ok(z.union([provenanceSchema, frameProvenanceSchema])), model),
  dataLayout: responses(ok(frameLayoutSchema.clone().register(z.globalRegistry, { id: 'NumericFrameLayout' }), 'Numeric frame layout shared by every frame of the build'), numeric),
  dataFrame: responses(ok(windFrameSchema.clone().register(z.globalRegistry, { id: 'WindFrameDescriptor' }), 'Numeric wind frame descriptor'), numeric),
  dataPack: responses(ok(binary, 'The named chunk spans of one frame (`kind:first-last`, comma separated), verified and joined in order', 'application/octet-stream'), numeric),
  dataChunk: responses(ok(binary, 'Verified numeric wind, fine, overview, lift or scalar field chunk (single tile or start-end span)', 'application/octet-stream'), numeric),
  series: responses(ok(windSeriesLayoutSchema.clone().register(z.globalRegistry, { id: 'NumericSeriesLayout' })), point, false),
  seriesPack: responses(ok(binary, 'The named chunk runs (`kind:window:first-last`, comma separated), each chunk as its bytes for every frame of its window, verified and joined as asked. `order=plane` returns each planar chunk with one plane across the window', 'application/octet-stream'), point),
  launchHours: responses(ok(launchHoursResponseSchema, `One map frame of exact launch profiles and samples for a z${LAUNCH_ZOOM} tile. 404 until available or where a tile exceeds one profile page. Read individual points for missing rows.`), point),
  launches: responses(ok(binary, `Every named launch of a z${LAUNCH_ZOOM} tile inside the model, with its forecast for each frame; layout in \`@av/contracts/launch-file\`. 404 \`launches-not-ready\` until the run has its launch file, \`no-launches\` where the tile has none inside the model`, 'application/octet-stream'), point),
  xc: responses(ok(binary, `Precomputed ${XC_POLARS.length}-polar XC distance tile (\`0/0/0\` domain overview or \`${XC_DETAIL_ZOOM}/{x}/{y}\` detail tile) across all daylight frames; layout in \`@av/contracts/xc-file\`. 404 \`xc-not-ready\` until the run has its XC file, \`no-xc\` outside covered tiles`, 'application/octet-stream'), point),
  historyRuns: responses(ok(z.object({ model: z.string(), from: z.string(), first: z.optional(z.string()), complete: z.boolean(),
    runs: z.array(z.object({ buildId: z.string(), created: z.string() })) }), `The model's kept runs, oldest first, created in the UTC \`month\` (YYYY-MM, from ${HISTORY_FIRST_MONTH} to next month), or without it in the ${HISTORY_LIST_DAYS} UTC days ending today: each production run's launch file and manifest outlive the build, without end, and with a month \`first\` is when the oldest kept run was made. \`complete\` is false when the list stopped short of the window's end. Cached to the end of the UTC hour`), point),
  historyRun: responses(ok(manifest, 'A kept run\'s build manifest. 404 `not-kept` when the run is not kept or was withdrawn'), point),
  historyLaunches: responses(ok(binary, `A z${LAUNCH_ZOOM} tile of a kept run's launch file, as \`…/launches/${LAUNCH_ZOOM}/{x}/{y}\` serves a live one. 404 \`not-kept\` when the run is not kept or was withdrawn`, 'application/octet-stream'), point),
  sample: responses(ok(sampleResponseV5Schema), point),
  samples: responses(ok(multiPointSampleResponseSchema), point),
  routePack: responses(ok(binary, `Route layers for one ${ROUTE_PACK_SIDE} × ${ROUTE_PACK_SIDE} block of route grid cells over one local day of frames; layout in \`@av/contracts/route-pack\``, 'application/octet-stream'), point),
  routePacks: responses(ok(binary, `The route packs of up to ${ROUTE_PACKS_MAX} blocks (\`x,y;x,y\`) for one local day, each as a \`u32\` little-endian length and its bytes, in the order asked; ${ROUTE_PACKS_MAX_BYTES / 1024} KiB of values at most; layout in \`@av/contracts/route-pack\``, 'application/octet-stream'), point),
  routeEstimate: responses(ok(routeEstimateResponseSchema.clone().register(z.globalRegistry, { id: 'RouteEstimateResponse' }), 'Estimated achievable XC distances and suggested multi-mode task turnpoints'), numeric),
  profile: responses(ok(profileResponseSchema), numeric),
  transect: responses(ok(transectResponseSchema), numeric),
  paletteJson: responses(ok(paletteSchema, 'Palette metadata'), model),
  paletteSvg: responses(ok(z.string(), 'Palette legend SVG', 'image/svg+xml'), model),
  ridgeManifest: responses(ok(binary, 'AVRM 1 built and stored tile bitmaps for ridge-v2 (z10) or ridge-v3 (z11)', 'application/octet-stream'), model),
  ridgeTile: responses(ok(binary, 'Ridge response tile for ridge-v2 (z10, AVRG 2) or ridge-v3 (z11, AVRG 3)', 'application/octet-stream'), model),
  openApi: responses({ status: 200, description: 'OpenAPI 3.1 document' }, base),
  docs: responses({ status: 200, description: 'Interactive API documentation' }, base, false)
} satisfies Record<keyof typeof ROUTES, Responses>;
