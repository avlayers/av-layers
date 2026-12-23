import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { ApiError, isGoneRun, type ApiClient } from '@av/client';
import { PRODUCTS } from '@av/contracts/models';
import { catalogAnswer, columnForecast, pointForecast } from './forecast.ts';
import { LedgerUnavailableError } from './gate.ts';
import { resolveName, SiteIndexUnavailable } from './resolve.ts';
import { INSTRUCTIONS } from './instructions.ts';
import { UpstreamLimitError, UpstreamUnreachableError } from './upstream.ts';

/** What tool calls share: the app's origin, the clock, and the spend gate. */
interface ToolDeps {
  readonly appOrigin: string;
  readonly now: () => number;
  /** Runs `work` with a fresh metered client when the budget allows and charges what it spent; returns the refusal text otherwise. */
  readonly gate: <T>(work: (api: ApiClient) => Promise<T>) => Promise<{ value: T } | { refused: string }>;
}

const MODEL = z.enum(['auto', ...PRODUCTS.map(product => product.modelId)])
  .describe('auto (default) picks the model the app would for each day; name one only when asked');
const LAT = z.number().min(-90).max(90).describe('Latitude, decimal degrees, of the launch or place itself');
const LON = z.number().min(-180).max(180).describe('Longitude, decimal degrees, of the launch or place itself');
const RUN = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/).describe('A run id from an earlier answer (a day\'s run, or a key of runs) to read that exact run; give its model too');
const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false, destructiveHint: false } as const;

/** Output schemas: loose, so new facts can land without breaking clients. */
const POINT_OUT = z.looseObject({ now_utc: z.string(), place: z.looseObject({ time_zone: z.string(), today: z.string() }), runs: z.record(z.string(), z.looseObject({ model: z.string() })), not_assessed: z.array(z.string()), days: z.array(z.looseObject({ date: z.string(), weekday: z.string(), kind: z.string() })) });
const COLUMN_OUT = z.looseObject({ now_utc: z.string(), available: z.boolean() });
const CATALOG_OUT = z.looseObject({ now_utc: z.string(), models: z.array(z.looseObject({ model: z.string() })), auto_pick_now: z.string().optional() });
/** A run belongs to one model: `run` needs `model`. */
const pinned = (args: { model?: string; run?: string }) => args.run === undefined || (args.model !== undefined && args.model !== 'auto');
const PINNED = { message: 'run needs model: name the model the run belongs to', path: ['run'] };

/** Compact forecast answers. An empty candidates list explicitly means no match. */
function result(value: object) {
  const text = JSON.stringify(value, (key, field: unknown) => field === null || (key !== 'candidates' && Array.isArray(field) && !field.length) ? undefined : field);
  return { content: [{ type: 'text' as const, text }], structuredContent: JSON.parse(text) as Record<string, unknown> };
}
const failure = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });

/** An error as the assistant can act on it; every one is logged. A latest run gone means publishing stalls: busy. */
function explain(error: unknown, pinnedRun: boolean): string {
  console.error('MCP tool failed', String(error));
  if (error instanceof SiteIndexUnavailable) return 'The site catalogue is unavailable. Try again or ask the pilot for coordinates';
  if (error instanceof UpstreamLimitError) return error.message;
  if (pinnedRun && isGoneRun(error)) return 'That run is no longer kept. Call again without run to read the latest one';
  if (isGoneRun(error) || error instanceof UpstreamUnreachableError || error instanceof LedgerUnavailableError || (error instanceof ApiError && (error.status === 408 || error.status === 429 || error.status >= 500))) {
    return 'The forecast service is busy or unreachable. Try again in a minute';
  }
  return 'The forecast could not be read for this request';
}

/** The MCP server for one request. Every tool is read-only, so retries and parallel calls are harmless. */
export function createServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: 'av-layers', title: 'AV Layers forecast', version: '1.0.0' }, { instructions: INSTRUCTIONS, capabilities: { tools: { listChanged: false } } });
  const run = async (work: (api: ApiClient) => Promise<object>, pinnedRun = false) => {
    try {
      const outcome = await deps.gate(work);
      return 'refused' in outcome ? failure(outcome.refused) : result(outcome.value);
    } catch (error) {
      return failure(explain(error, pinnedRun));
    }
  };

  server.registerTool('catalog', {
    title: 'Models and fields',
    description: 'Lists the forecast models (coverage, grid, run times, hourly and total horizon, latest run), the glossary of every field and verdict the tools return, and, given a place, which models cover it and which one Auto uses there now. Call it once when you need to explain a model or a field.',
    inputSchema: z.object({ lat: LAT.optional(), lon: LON.optional() }).refine(args => (args.lat === undefined) === (args.lon === undefined), 'give lat and lon together'),
    outputSchema: CATALOG_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run(api => catalogAnswer(api, args.lat !== undefined && args.lon !== undefined ? { lat: args.lat, lon: args.lon } : null, { now: deps.now, signal: ctx.mcpReq.signal })));

  server.registerTool('resolve', {
    title: 'Launches and towns',
    description: 'Find named launches and towns near flying sites. Ask the pilot to choose when ambiguous, truncated or similar in spelling. Never substitute a town for a launch. Include attribution.',
    inputSchema: z.strictObject({
      name: z.string().trim().max(128).regex(/\p{L}/u, 'Give a place name'),
      country: z.string().regex(/^[A-Za-z]{2}$/).optional().describe('ISO 3166-1 two-letter country code')
    }),
    outputSchema: z.looseObject({
      candidates: z.array(z.looseObject({ kind: z.enum(['launch', 'town']), name: z.string(), lat: LAT, lon: LON, country: z.string().optional(), region: z.string().optional() })),
      truncated: z.boolean(), similar: z.boolean(), attribution: z.string()
    }),
    annotations: READ_ONLY
  }, (args, ctx) => run(() => resolveName(deps.appOrigin, args, ctx.mcpReq.signal)));

  server.registerTool('point', {
    title: 'Forecast at a place',
    description: 'The flying forecast at one place for 1-7 local days: per day its stars, a summary (stars by hour, clear, unchecked, warning and low-cloud hours, each hazard\'s and advisory\'s hours, strongest wind and gust, highest top of lift, best climb), the run it came from and a link for mapped hours; per hour (unless detail is day) stars, the checked verdict, hazards, 10 m and 750 m wind, top of lift (and whether cloudbase caps it), climb, rain, cloud bands, Cu or OD, cloud capping, CAPE and convergence. Report every hazard, storm-risk and unknown hour; clear means no hazard fired, not flyable; never say safe. Use it for "can I fly at X", "which day this week" and "when is the window". To compare several places, call it with detail day for each, then with hours for the one that matters.',
    inputSchema: z.object({
      lat: LAT, lon: LON,
      date: z.iso.date().refine(date => date < '9000', 'not a forecast date').optional().describe('First local day at the place, YYYY-MM-DD; today there by default'),
      days: z.number().int().min(1).max(7).optional().describe('How many days, 1-7; default 3'),
      detail: z.enum(['hours', 'day']).optional().describe('hours (default) lists each daytime hour; day gives the summaries only'),
      model: MODEL.optional(), run: RUN.optional()
    }).refine(pinned, PINNED),
    outputSchema: POINT_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run(api => pointForecast(api, args, { appOrigin: deps.appOrigin, now: deps.now, signal: ctx.mcpReq.signal }), !!args.run));

  server.registerTool('column', {
    title: 'Sounding at a place',
    description: 'The air column above one place at one hour: temperature, dew point and wind by height, and the model ground height. Use it for inversions, wind shear with height, cloudbase detail or an expert who asks for the sounding; top of lift and climb come from point.',
    inputSchema: z.object({
      lat: LAT, lon: LON,
      time: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/)
        .refine(time => !Number.isNaN(Date.parse(`${time.slice(0, 10)}T00:00:00Z`)) && new Date(`${time.slice(0, 10)}T00:00:00Z`).toISOString().startsWith(time.slice(0, 10)), 'not a calendar date')
        .refine(time => !/[+-]\d{2}:\d{2}$/.test(time) || !Number.isNaN(Date.parse(time)), 'not a valid offset')
        .describe('The hour: an hour\'s valid_utc from point, or local time at the place such as 2026-06-14T13:00. To explain a point hour, pass that day\'s run and its model too'),
      model: MODEL.optional(), run: RUN.optional()
    }).refine(pinned, PINNED),
    outputSchema: COLUMN_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run(api => columnForecast(api, args, { appOrigin: deps.appOrigin, now: deps.now, signal: ctx.mcpReq.signal }), !!args.run));

  return server;
}
