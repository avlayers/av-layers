import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { PRODUCTS } from '@av/contracts/models';
import { catalogAnswer, columnForecast, pointForecast } from './forecast.ts';
import { INSTRUCTIONS } from './instructions.ts';
import type { ApiClient } from '@av/client';

/** What tool calls share: the app's origin, the clock, and the spend gate. */
interface ToolDeps {
  readonly appOrigin: string;
  readonly now: () => number;
  /** Runs `work` with a fresh metered client when the budget allows and charges what it spent; returns the refusal text otherwise. */
  readonly gate: <T>(work: (api: ApiClient) => Promise<T>) => Promise<{ value: T } | { refused: string }>;
}

const MODEL = z.enum(['auto', ...PRODUCTS.map(product => product.modelId)] as [string, ...string[]])
  .describe('auto (default) picks the model the app would for each day; name one only when asked');
const LAT = z.number().min(-90).max(90).describe('Latitude, degrees');
const LON = z.number().min(-180).max(180).describe('Longitude, degrees');
const RUN = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/).describe('A run id from an earlier answer\'s basis.run, to read that exact run; give that basis.model as model too');
const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false, destructiveHint: false } as const;

/** One forecast day or the column: loose so new facts can land without breaking clients. */
const POINT_OUT = z.object({ now_utc: z.string(), place: z.looseObject({ time_zone: z.string(), today: z.string() }), not_assessed: z.array(z.string()), days: z.array(z.looseObject({ date: z.string(), weekday: z.string(), kind: z.string() })) });
const COLUMN_OUT = z.looseObject({ now_utc: z.string(), available: z.boolean() });
const CATALOG_OUT = z.looseObject({ now_utc: z.string(), models: z.array(z.looseObject({ model: z.string() })), auto_pick_now: z.string().optional() });
/** A run belongs to one model: `run` needs `model`. */
const pinned = (args: { model?: string; run?: string }) => args.run === undefined || (args.model !== undefined && args.model !== 'auto');
const PINNED = { message: 'run needs model: name the model the run belongs to', path: ['run'] };

/** Empty fields (null, []) are left out: a 7-day answer stays small enough to compare several places. */
function result(value: object) {
  const text = JSON.stringify(value, (_key, field: unknown) => field === null || (Array.isArray(field) && !field.length) ? undefined : field);
  return { content: [{ type: 'text' as const, text }], structuredContent: JSON.parse(text) as Record<string, unknown> };
}
const failure = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });
const message = (error: unknown) => error instanceof Error && error.name !== 'Error' ? `${error.name}: ${error.message}` : error instanceof Error ? error.message : 'The forecast could not be read';

/** The MCP server for one request. Every tool is read-only, so retries and parallel calls are harmless. */
export function createServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: 'av-layers', title: 'AV Layers forecast', version: '1.0.0' }, { instructions: INSTRUCTIONS });
  const run = async (work: (api: ApiClient) => Promise<object>) => {
    try {
      const outcome = await deps.gate(work);
      return 'refused' in outcome ? failure(outcome.refused) : result(outcome.value);
    } catch (error) {
      return failure(message(error));
    }
  };

  server.registerTool('catalog', {
    title: 'Models and fields',
    description: 'Lists the forecast models (coverage, grid, run times, hourly and total horizon, latest run), what each field and verdict means, and, given a place, which models cover it and which one Auto uses there now. Call it once when you need to explain a model or a field.',
    inputSchema: z.object({ lat: LAT.optional(), lon: LON.optional() }),
    outputSchema: CATALOG_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run(api => catalogAnswer(api, args.lat !== undefined && args.lon !== undefined ? { lat: args.lat, lon: args.lon } : null, { now: deps.now, signal: ctx.mcpReq.signal })));

  server.registerTool('point', {
    title: 'Forecast at a place',
    description: 'The flying forecast at one place for 1-7 local days: per day a star rating, the model run it came from and app links; per hour stars, the checked verdict (clear, warning or unknown), hazards, wind and gust at the surface and 750 m above model ground, top of lift, cloudbase, climb, rain and cloud. Days past the hourly maps are a 3-hourly outlook. Use it for "can I fly at X", "which day this week" and "when is the window".',
    inputSchema: z.object({
      lat: LAT, lon: LON,
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('First local day at the place, YYYY-MM-DD; today there by default'),
      days: z.number().int().min(1).max(7).optional().describe('How many days, 1-7; default 3'),
      model: MODEL.optional(), run: RUN.optional()
    }).refine(pinned, PINNED),
    outputSchema: POINT_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run(api => pointForecast(api, args, { appOrigin: deps.appOrigin, now: deps.now, signal: ctx.mcpReq.signal })));

  server.registerTool('column', {
    title: 'Sounding at a place',
    description: 'The air column above one place at one hour: temperature, dew point and wind by height, model ground height, top of lift and climb. Use it for inversions, wind shear with height, cloudbase detail or an expert who asks for the sounding.',
    inputSchema: z.object({ lat: LAT, lon: LON, time: z.string().datetime({ offset: true }).describe('The hour, ISO 8601 with offset'), model: MODEL.optional(), run: RUN.optional() }).refine(pinned, PINNED),
    outputSchema: COLUMN_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run(api => columnForecast(api, args, { appOrigin: deps.appOrigin, now: deps.now, signal: ctx.mcpReq.signal })));

  return server;
}
