import { CALM_KMH, STRONG_KMH, GUST_OFF_KMH } from '@av/client/launch-fit';
import { MIN_LAUNCH_ALT_M, MAX_LAUNCH_ALT_M } from '@av/contracts/route-limits';
import { MIN_SOLVER_SPEED_KMH, MAX_SOLVER_SPEED_KMH } from '@av/contracts/xc-polars';
import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { ApiError, isGoneRun } from '@av/client';
import { MIN_SPEED_KMH, MAX_SPEED_KMH, MAX_TURNPOINTS } from '@av/client/route/model';
import { XC_POLARS } from '@av/contracts/layers';
import { XC_QUERY_MODES } from '@av/contracts/xc-route';
import { MODEL_IDS } from '@av/contracts/models';
import { MELLOW } from './hours.ts';
import { catalogAnswer, pointForecast } from './forecast.ts';
import { columnForecast, MAX_SPAN_HOURS } from './column.ts';
import { AREA_PARTS, AreaBusyError, areaForecast, slot } from './area.ts';
import { CompareDateError, compareForecast } from './compare.ts';
import { findLaunches, MIN_RADIUS_KM } from './find.ts';
import { PAST_DAYS } from './history.ts';
import { LedgerUnavailableError } from './gate.ts';
import { pointPlaces } from './places.ts';
import { resolveName, resolveNear } from './resolve.ts';
import { SiteIndexUnavailable } from './site-catalogue.ts';
import { INSTRUCTIONS } from './instructions.ts';
import { TIMESTAMP } from './plan.ts';
import { task } from './task.ts';
import { reach, suggest } from './xc.ts';
import { AskError, type Options } from './runs.ts';
import { ROUTE_UNITS, SEARCH_UNITS, type LaunchClient, UpstreamLimitError, UpstreamUnreachableError } from './upstream.ts';

/** What tool calls share: the app's origin, the clock, and the spend gate. */
interface ToolDeps {
  readonly appOrigin: string;
  readonly now: () => number;
  readonly airspaceTag?: string;
  /** Runs `work` with a fresh metered client when the budget allows and charges what it spent; returns the refusal text otherwise. */
  readonly gate: <T>(work: (api: LaunchClient) => Promise<T>, units?: number, tool?: string) => Promise<{ value: T } | { refused: string }>;
}

const MODEL = z.enum(['auto', ...MODEL_IDS])
  .describe('auto (default) picks the model the app would for each day; name one only when asked');
const LAT = z.number().min(-90).max(90).describe('Latitude, decimal degrees, of the launch or place itself');
const LON = z.number().min(-180).max(180).describe('Longitude, decimal degrees, of the launch or place itself');
const RUN = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/).describe('A run id from an earlier answer (a day\'s run, a key of runs, or catalog\'s runs) to read that exact run; give its model too');
const DATE = z.iso.date().refine(date => date < '9000', 'not a forecast date').describe('First local day at the place, YYYY-MM-DD; today there by default');
const COUNTRY = z.string().regex(/^[A-Za-z]{2}$/, 'two letters, ISO 3166-1, such as CH');
/** A tool's arguments, or those of one of its objects. An unknown one is refused by name: dropped, the answer would read as if it had been applied. */
const strictArgs = <T extends z.ZodRawShape>(shape: T, owner = 'this tool') => z.strictObject(shape, {
  error: issue => issue.code === 'unrecognized_keys' ? `Unknown argument ${issue.keys.join(', ')}: ${owner} takes ${Object.keys(shape).join(', ')}` : undefined
});
const DEGREES = z.number().min(0).max(360), CLOCK = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'HH:MM, such as 09:00', abort: true });
/** The winds a launch takes, and what makes the pair one. */
const SECTOR = {
  wind_from_deg: DEGREES.optional().describe('Wind direction from here, clockwise to wind_to_deg. West: 225 to 315. North: 315 to 45'),
  wind_to_deg: DEGREES.optional().describe('The clockwise end of that sector')
};
type Sector = { readonly wind_from_deg?: number | undefined; readonly wind_to_deg?: number | undefined };
const BOTH_ENDS = [(given: Sector) => (given.wind_from_deg === undefined) === (given.wind_to_deg === undefined), 'give wind_from_deg and wind_to_deg together'] as const;
const A_SECTOR = [(given: Sector) => given.wind_from_deg === undefined || given.wind_from_deg % 360 !== given.wind_to_deg! % 360, 'wind_from_deg and wind_to_deg are the same direction: give a sector'] as const;
/** How point and find decide which hours count: one rule, one shape. */
const RULES = {
  goal: z.enum(['soaring', 'xc', 'mellow', 'wind']).optional().describe(`soaring (default): hours with thermal stars and lift above launch. xc: the same launch hours, days and launches ranked by how long and how strong the lift stays afterwards (which day, or from where, to go far). mellow: calm air for students, tandems and sled rides, with wind under ${MELLOW.wind} km/h, gusts under ${MELLOW.gust} km/h and climb under ${MELLOW.climb} m/s. wind: enough steady wind on the face of a ridge, dune or coast, thermals not needed; needs limits.min_wind_kmh and a known facing`),
  limits: strictArgs({
    min_wind_kmh: z.number().min(CALM_KMH).max(STRONG_KMH - 1).optional().describe('Mean 10 m wind, at least: what a ridge or coast site needs, often 15 for a paraglider. Ask the pilot'),
    max_wind_kmh: z.number().min(0).max(100).optional().describe(`Mean 10 m wind, at most. The launch check still keeps out wind from ${STRONG_KMH} km/h`),
    max_gust_kmh: z.number().min(0).max(150).optional().describe(`Gust, at most. The launch check still keeps out gusts from ${GUST_OFF_KMH} km/h`),
    max_climb_mps: z.number().min(0).max(10).optional().describe('Peak climb in the core, at most, for someone who wants gentle air'),
    min_lift_above_launch_m: z.number().min(0).max(5000).optional().describe('Top of lift this far above launch, at least'),
    ...SECTOR
  }, 'limits').refine(given => Object.keys(given).length > 0, 'give at least one limit or leave limits out')
    .refine(...BOTH_ENDS).refine(...A_SECTOR)
    .refine(given => (given.min_wind_kmh ?? 0) <= (given.max_wind_kmh ?? Infinity), 'min_wind_kmh is above max_wind_kmh')
    .optional().describe('The pilot\'s own numbers. With goal mellow, a number here replaces mellow\'s. An hour whose value was not read never passes'),
  between: strictArgs({ from: CLOCK, to: CLOCK }, 'between').refine(({ from, to }) => from < to, 'from must be before to on the same day').optional()
    .describe('Only hours that start in this local span count, such as {"from":"17:00","to":"21:00"} for after work. Hazards of the rest of the day are still listed. Days past the hourly map have a point every three hours: ask a wider span there')
};
const ALTITUDE = z.number().min(-450).max(8900);
/** What one call for several places may list: whole days, or hours of one day. */
const PLACE_DAYS = 14, PLACE_HOURS = 24;
const PLACES = z.array(strictArgs({
  lat: LAT, lon: LON, label: z.string().trim().min(1).max(60).optional().describe('Your name for it, given back in the answer'),
  launch_altitude_msl_m: ALTITUDE.optional().describe('As for one place'), ...SECTOR
}, 'a place').refine(...BOTH_ENDS).refine(...A_SECTOR)).min(2).max(6)
  .refine(places => { const labels = places.flatMap(({ label }) => label ?? []); return new Set(labels).size === labels.length; }, 'give each place its own label');
const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
/** What a goal needs of the limits: without it no hour could count, and the answer would not say why. */
const GOAL_FITS = [({ goal, limits }: { readonly goal?: string | undefined; readonly limits?: { readonly min_wind_kmh?: number | undefined; readonly max_wind_kmh?: number | undefined } | undefined }) =>
  goal === 'wind' ? limits?.min_wind_kmh !== undefined : goal !== 'mellow' || limits?.max_wind_kmh !== undefined || (limits?.min_wind_kmh ?? 0) < MELLOW.wind,
{ message: `goal wind needs limits.min_wind_kmh, such as {"min_wind_kmh":15}: ask the pilot what the site needs. Goal mellow keeps wind under ${MELLOW.wind}: with a higher min_wind_kmh give max_wind_kmh too`, path: ['limits'] as string[] }] as const;
const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false, destructiveHint: false } as const;

/** Output schemas: loose, so new facts can land without breaking clients. */
const DAYS = z.array(z.looseObject({ date: z.string(), weekday: z.string(), kind: z.string() }));
const POINT_OUT = z.looseObject({ now_utc: z.string(), place: z.looseObject({ time_zone: z.string(), today: z.string() }).optional(), runs: z.record(z.string(), z.looseObject({ model: z.string() })), not_assessed: z.array(z.string()), days: DAYS.optional(),
  places: z.array(z.looseObject({ label: z.string().optional(), lat: z.number(), lon: z.number(), unread: z.string().optional(), days: DAYS.optional() })).optional() });
const FIND_OUT = z.looseObject({ now_utc: z.string(), place: z.looseObject({ time_zone: z.string(), today: z.string() }), launches_in_radius: z.number(), attribution: z.string(), days: z.array(z.looseObject({ date: z.string(), kind: z.string() })).optional() });
const AREA_OUT = z.looseObject({ now_utc: z.string(), kind: z.enum(['ok', 'past', 'not_covered', 'not_mapped']), date: z.string(), storms: z.looseObject({ storm_bolts: z.enum(['none', 'some', 'not_known', 'no_hours_left']) }).optional() });
const ROW = z.array(z.number().nullable()).nullable(), NONE = z.literal(0);
const COLUMN_HOUR = { profile_status: z.string().optional(), wind: z.array(ROW).optional(), inversions: z.union([z.array(z.array(z.number())), NONE]).optional(),
  freezing_msl_m: z.array(z.number()).optional(), no_freezing_crossing: z.boolean().optional(), thermal_top_msl_m: z.number().optional() };
const COLUMN_OUT = z.looseObject({ now_utc: z.string(), available: z.boolean(), kind: z.string().optional(), ...COLUMN_HOUR,
  inversion_breaks: z.union([z.array(z.tuple([z.number(), z.number(), z.string(), z.string().nullable(), z.string()])), NONE]).optional(),
  hours: z.array(z.looseObject({ local_time: z.string(), ...COLUMN_HOUR })).optional() });
const HOUR = z.number().int().min(0).max(23);
const VERDICT = z.enum(['agree_window', 'agree_no_window', 'split', 'one_core', 'not_judged']), MOVED = z.enum(['steady', 'better', 'worse', 'shifting', 'not_compared']);
const COMPARE_OUT = z.looseObject({ now_utc: z.string(), place: z.looseObject({ time_zone: z.string(), today: z.string() }), not_assessed: z.array(z.string()),
  days: z.array(z.looseObject({ date: z.string(), kind: z.string(), meaning: z.string().optional(), agreement: z.looseObject({ verdict: VERDICT, reason: z.string().optional() }).optional(), trend: z.looseObject({ verdict: MOVED, reason: z.string().optional() }).optional() })) });
const CATALOG_OUT = z.looseObject({ now_utc: z.string(), models: z.array(z.looseObject({ model: z.string() })).optional(), auto_pick_now: z.string().nullable().optional() });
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
function explain(error: unknown, pinnedRun: boolean, tool: string): string {
  console.error('MCP tool failed', { tool, error: String(error) });
  if (error instanceof SiteIndexUnavailable) return 'The site catalogue is unavailable. Try again; point needs only coordinates';
  if (error instanceof UpstreamLimitError || error instanceof AreaBusyError || error instanceof AskError) return error.message;
  if (error instanceof CompareDateError) return error.message;
  if (pinnedRun && isGoneRun(error)) return 'That run is no longer kept. Call again without run to read the latest one';
  if (isGoneRun(error) || error instanceof UpstreamUnreachableError || error instanceof LedgerUnavailableError || (error instanceof ApiError && (error.status === 408 || error.status === 429 || error.status >= 500))) {
    return 'The forecast service is busy or unreachable. Try again in a minute';
  }
  return 'The forecast could not be read for this request';
}

/** The MCP server for one request. Every tool is read-only, so retries and parallel calls are harmless. */
export function createServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: 'av-layers', title: 'AV Layers forecast', version: '1.0.0' }, { instructions: INSTRUCTIONS, capabilities: { tools: { listChanged: false } } });
  const run = async (tool: string, work: (api: LaunchClient) => Promise<object>, pinnedRun = false, units?: number) => {
    try {
      const outcome = await deps.gate(work, units, tool);
      return 'refused' in outcome ? failure(outcome.refused) : result(outcome.value);
    } catch (error) {
      return failure(explain(error, pinnedRun, tool));
    }
  };

  // Route and lined-reach calls may hold up to MAX_PACK_BYTES (16 MiB) of packs, so two leases cap them at two per isolate.
  const PLANNING_MS = 20_000, PLANNING_WAIT_MS = PLANNING_MS - 2_000, ROUTE_LEASES = 2;
  const planning = (tool: string, signal: AbortSignal, pinnedRun: boolean, work: (api: LaunchClient, options: Options) => Promise<object>, units?: number, leases = 1) =>
    run(tool, api => {
      const options = { appOrigin: deps.appOrigin, now: deps.now, signal: AbortSignal.any([signal, AbortSignal.timeout(PLANNING_MS)]) };
      return slot(options.signal, () => work(api, options), { leases, waitMs: PLANNING_WAIT_MS });
    }, pinnedRun, units);

  server.registerTool('catalog', {
    title: 'Models, runs and words',
    description: 'Lists the forecast models (coverage, grid, run times, hourly and total horizon, latest run) and, given a place, which cover it and which one Auto uses there now. words explains just the fields and verdicts asked; model lists that model\'s runs still readable, for point\'s and column\'s run.',
    inputSchema: strictArgs({
      lat: LAT.optional(), lon: LON.optional(),
      words: z.array(z.string().trim().min(1).max(64)).min(1).max(12).optional().describe('Field or verdict names as the answers give them, such as cross_hours, storm-risk or cross'),
      model: z.enum(MODEL_IDS).optional().describe('A model whose kept runs to list')
    }).refine(args => (args.lat === undefined) === (args.lon === undefined), 'give lat and lon together')
      .refine(args => args.lat === undefined || !args.words, 'lat and lon go with the models, not with words: make two calls')
      .refine(args => !args.words || args.model === undefined, 'words and model: make two calls'),
    outputSchema: CATALOG_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run('catalog', api => catalogAnswer(api, { place: args.lat !== undefined && args.lon !== undefined ? { lat: args.lat, lon: args.lon } : null, words: args.words, model: args.model }, { now: deps.now, signal: ctx.mcpReq.signal })));

  server.registerTool('resolve', {
    title: 'Launches and towns',
    description: 'Which place: named launches and towns (by name), or the launches near a point (lat, lon, radius_km), each launch with catalogue restriction when known, height (altitude_msl_m) and wind_directions. No weather: point and find give it. Ask the pilot to choose when ambiguous, truncated or similar in spelling. Never substitute a town for a launch. Include attribution.',
    inputSchema: strictArgs({
      name: z.string().trim().max(128).regex(/\p{L}/u, 'Give a place name').optional(),
      lat: LAT.optional(), lon: LON.optional(),
      radius_km: z.number().min(1).max(50).optional().describe('With lat and lon: how far to look for launches, 1-50 km; default 10'),
      country: COUNTRY.optional().describe('ISO 3166-1 two-letter country code')
    }).refine(args => (args.name === undefined) === (args.lat !== undefined && args.lon !== undefined) && (args.lat === undefined) === (args.lon === undefined), 'give name, or lat and lon')
      .refine(args => args.radius_km === undefined || args.lat !== undefined, 'radius_km goes with lat and lon'),
    outputSchema: z.looseObject({
      candidates: z.array(z.looseObject({ kind: z.enum(['launch', 'town']), name: z.string(), lat: LAT, lon: LON, country: z.string().optional(), region: z.string().optional() })),
      truncated: z.boolean(), attribution: z.string()
    }),
    annotations: READ_ONLY
  }, (args, ctx) => run('resolve', () => args.name !== undefined
    ? resolveName(deps.appOrigin, { name: args.name, country: args.country }, ctx.mcpReq.signal)
    : resolveNear(deps.appOrigin, { lat: args.lat!, lon: args.lon!, radius_km: args.radius_km, country: args.country }, ctx.mcpReq.signal)));

  server.registerTool('point', {
    title: 'Forecast at a place',
    description: 'The flying forecast at one place (lat and lon) or at 2 to 6 places at once (places), for 1-7 coming local days, or past days back to the first kept run: per day its stars, the flying windows (hours with every check clear that meet the goal and the pilot\'s limits, and suit the launch\'s facing when it is a catalogued launch) or what kept the day out, a summary (stars by hour, clear, unchecked, warning and low-cloud hours, each hazard\'s and advisory\'s hours, strongest wind and gust, highest top of lift, best climb), sunrise and sunset, the rain of the night before, the run it came from and a link for mapped hours; per hour (one day, detail hours or include_night) stars, temperature, the checked verdict, hazards, 10 m and 750 m wind, top of lift (and whether cloudbase caps it), climb, rain, cloud bands, Cu or OD, cloud capping, CAPE and convergence. Report every hazard, storm-risk and unknown hour; clear means no hazard fired, not flyable; never say safe. Use it for "can I fly at X", "which day at X", "when is the window" and "is it within my limits". Several days come as summaries, to choose the day: before you advise on one, ask for that day alone (date, days 1) and read its hours. To choose among launches or for "where", use find; for a few places the pilot names (six launches this morning, a launch and its landing field), give them all in places: each keeps its own forecast, unranked. Past days (a date before today, as far back as runs are kept, or issued_days_before) are kept at named launches, from the kept run\'s launch file, read at the nearest named launch within 3 km (read_at_launch says which and how far: say so, it is that launch\'s day), a long stretch in several calls (a refusal says how many days fit one): say "the forecast gave", never "it was"; the fields in not_kept_fields are unknown for them, not absent; a past day of kind unread may be asked again, unless unread_reason is runs_untried; hours for up to 7 past days a call; give find\'s past run and model to read the day it ranked.',
    inputSchema: strictArgs({
      lat: LAT.optional().describe('Latitude, decimal degrees, of the launch or place itself. Give lat and lon, or places'), lon: LON.optional(),
      places: PLACES.optional().describe(`2 to 6 places instead of lat and lon, at most ${PLACE_DAYS} place-days. The wind a launch takes goes in its own wind_from_deg and wind_to_deg`),
      date: DATE.optional(),
      days: z.number().int().min(1).max(PAST_DAYS).optional().describe(`How many days, 1-7 ahead or up to ${PAST_DAYS} past (a refusal says how many fit); default 3, 2 with include_night from today on (1 if only one issue date is kept), 1 with places; a past date alone reads 3 days, fewer when yesterday comes first`),
      issued_days_before: z.number().int().min(1).max(6).optional().describe('Read each day as the run made this many days before gave it (made by 08:00 then), at a named launch; past or coming days'),
      detail: z.enum(['hours', 'day']).optional().describe('hours lists each daytime hour (default for one day); day gives the summaries only (default for more, and for places). Places with hours: one day and between, such as 13:00 to 14:00'),
      include_night: z.boolean().optional().describe('true lists every hour the run has for each date, for a camp, a dawn start or a pick-up after dark. A night runs into the next date: give the evening\'s date and days 2. The summary still covers the day only: night_warning_hours and night_unchecked_hours name the hours of the night with a warning or not checked; an hour not listed is not in that day\'s run: a model that reaches further (catalog) may have it'),
      ...RULES,
      launch_altitude_msl_m: ALTITUDE.optional().describe('Height of the launch, summit or field, when it is not in the catalogue or differs: lift and cloudbase are compared with it'),
      model: MODEL.optional(), run: RUN.optional()
    }).refine(pinned, PINNED).refine(...GOAL_FITS).refine(given => !(given.include_night && given.detail === 'day'), { message: 'include_night lists hours: leave out detail', path: ['include_night'] })
      .refine(given => given.places ? given.lat === undefined && given.lon === undefined && given.launch_altitude_msl_m === undefined : given.lat !== undefined && given.lon !== undefined,
        { message: 'give lat and lon for one place, or places for 2 to 6, such as "places":[{"lat":46.4,"lon":8.1,"label":"Fiesch"},{"lat":46.5,"lon":8.0}], each with its own launch_altitude_msl_m', path: ['lat'] })
      .refine(given => !given.places || given.limits?.wind_from_deg === undefined, { message: 'places face different ways: give each its own wind_from_deg and wind_to_deg', path: ['limits'] })
      .refine(given => !given.places || !given.include_night, { message: 'include_night takes one place', path: ['include_night'] })
      .refine(given => !given.places || given.places.length * (given.days ?? 1) <= PLACE_DAYS, { message: `at most ${PLACE_DAYS} place-days a call: fewer days, or two calls`, path: ['days'] })
      .refine(given => !given.places || given.detail !== 'hours' || (given.days ?? 1) === 1 && !!given.between && given.places.length * Math.ceil((minutes(given.between.to) - minutes(given.between.from)) / 60) <= PLACE_HOURS,
        { message: `places with detail hours: one day, and between a span of at most ${PLACE_HOURS} hours over all places together (6 places: 4 hours each)`, path: ['detail'] }),
    outputSchema: POINT_OUT,
    annotations: READ_ONLY
  }, ({ places, lat, lon, include_night, launch_altitude_msl_m, ...args }, ctx) => run('point', async api => {
    const options = { appOrigin: deps.appOrigin, now: deps.now, signal: ctx.mcpReq.signal };
    return places ? pointPlaces(api, { ...args, places }, options) : pointForecast(api, { ...args, lat: lat!, lon: lon!, include_night, launch_altitude_msl_m }, options);
  }, !!args.run));

  server.registerTool('find', {
    title: 'Where to fly',
    description: 'Ranks the named launches around a place for 1-7 coming local days, or past days back to the first kept run: for each day the best five with their flying window (hours when every check was clear, the wind suits the launch\'s facing and, for soaring, lift reaches above launch), wind and gusts, climb, top of lift above launch, what ends the window, cautions, and a map link; and how many other launches were kept out and by what. Use it for "where should I fly this weekend", "is anything flyable near X" and "which day is best around here", with the pilot\'s own limits and hours when they give them; radius_km is a straight line, not a drive. Then read the pick with point (the pick\'s lat and lon, its model and run, its date, days 1) before advising. Pass on every hazard, caution, advisory and unchecked hour; never say "safe". A coming day of kind not_ready or unread has no ranking: use point. Past days (a date before today, as far back as runs are kept: kept_since) answer "how was it last week" and "the best day of the last two weeks" with what the forecast gave that morning (basis forecast_not_observed): say "the forecast gave", never "it was". Without radius_km a long stretch narrows the circle (radius_reason); with one, what does not fit is refused with the days and the radius that do. Ask a longer stretch in parts, each with the narrowest radius_km any part answered, and compare days only where model is the same. Over 3 days each day lists its best_launch and top_launches counts the days each launch had a window (the best 20 of places_with_a_window, launches within 3 km counted once). A past day of kind no_run had no kept run of this model with an afternoon left, not_kept none that holds its launches (kept_since says from when runs are kept); unread with unread_reason budget: ask fewer days or a smaller radius_km; runs_untried: no run tried held the day, and asking again reads no more; otherwise asking again may read it. issued_days_before reads what the run made that many days before gave, for past or coming days. For a past day hour by hour, read the pick with point (the pick\'s lat and lon, its model and run, its date, days 1); never answer a past day with today\'s forecast.',
    inputSchema: strictArgs({
      lat: LAT.describe('Latitude, decimal degrees, of where the pilot starts from'), lon: LON.describe('Longitude, decimal degrees, of where the pilot starts from'),
      radius_km: z.number().min(MIN_RADIUS_KM).max(300).optional().describe('Straight-line distance to look within; default 200 (past days: the widest circle up to 200 whose days fit one call; radius_km in the answer says which). An hour\'s drive is roughly 50-70 km'),
      date: DATE.optional(), days: z.number().int().min(1).max(PAST_DAYS).optional().describe(`How many days, 1-7 ahead or up to ${PAST_DAYS} past, as many as the circle fits in one call; default 3 (a past date alone: fewer when yesterday comes first). For a weekend: date its Saturday, days 2. For the last two weeks: date 14 days ago, days 14`),
      issued_days_before: z.number().int().min(1).max(6).optional().describe('Read the forecast as issued this many days before each day (made by 08:00 then), to see how far ahead it held; past or coming days'),
      ...RULES,
      country: COUNTRY.optional().describe('Only launches in this country, ISO 3166-1 two-letter code')
    }).refine(...GOAL_FITS),
    outputSchema: FIND_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run('find', api => findLaunches(api, args, { appOrigin: deps.appOrigin, now: deps.now, signal: ctx.mcpReq.signal })));

  server.registerTool('area', {
    title: 'Storms, rain and lines around a place',
    description: 'For stronger lift north or south use parts ["lift"]. The sky around a place on one day, from the forecast map, with no launches: storm bolts and rain by distance and direction from the place, and Convergence lines on fine grids, today and coming days only. Use for "storms near me this afternoon", "where is it raining", "any convergence lines tomorrow"; for tonight at a camp pass include_night. Not for the weather at one place (point) or choosing launches (find). Report every storm hour and every not_known or not_evaluated part; when storm_bolts is none say "no storm bolts in the model", never "no storms" or "storm-free", and never call a storm approaching.',
    inputSchema: strictArgs({
      lat: LAT, lon: LON,
      radius_km: z.number().min(10).max(150).optional().describe('Straight-line radius, 10-150 km; default 50'),
      date: z.iso.date().refine(date => date < '9000', 'not a forecast date').optional().describe('Local day at the place, YYYY-MM-DD; today there by default'),
      include_night: z.boolean().optional().describe('Read on to the next sunrise (storms and rain only)'),
      detail: z.enum(['summary', 'hours']).optional().describe('summary (default) or hours, which adds each hour\'s rows'),
      parts: z.array(z.enum(AREA_PARTS)).min(1).max(AREA_PARTS.length).optional().describe('Defaults to storms, rain and convergence. Request lift for hourly compass sectors of median thermal velocity w* in daylight. Use read_share for coverage'),
      model: MODEL.optional(), run: RUN.optional()
    }).refine(pinned, PINNED),
    outputSchema: AREA_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run('area', api => areaForecast(api, args, { appOrigin: deps.appOrigin, now: deps.now, signal: ctx.mcpReq.signal }), !!args.run));
  server.registerTool('compare', {
    title: 'How sure is it',
    description: 'Every model at one place for 1-3 local days from today: whether independent model families agree on a flying window (by the same hour rule as point), what splits them, and how the forecast moved over the last runs. Each day has meaning, one sentence to pass on; agreement.verdict agree_window or agree_no_window is the only agreement, and trend.verdict steady the only "it held". Use it when the pilot asks how sure, whether the models agree, or what changed since a run, or the day is marginal; for one or two places from find or point, not every candidate. Give the same goal, limits and hours as the point call it follows. Never say sure: models can share an error.',
    inputSchema: strictArgs({
      lat: LAT, lon: LON,
      date: DATE.optional().describe('First local day at the place, YYYY-MM-DD, today to two days ahead; today there by default'),
      days: z.number().int().min(1).max(3).optional().describe('How many days, 1-3; default 1'),
      ...RULES,
      // Wind days judge ridge lift no model splits on yet: compare weighs thermal and calm-air days only.
      goal: z.enum(['soaring', 'xc', 'mellow'], { error: 'compare does not judge goal wind: agreement for a ridge, dune or coast wind day is not assessed; say so, and use point for that day' }).optional().describe('soaring (default), xc or mellow, as point; compare does not judge goal wind'),
      launch_altitude_msl_m: ALTITUDE.optional().describe('Height of the launch, summit or field, when it is not in the catalogue or differs: wind, lift and cloudbase are judged at it'),
      since_run: RUN.optional().describe('A run id from an earlier answer: what changed since then, against the newest run of that day\'s model')
    }).refine(...GOAL_FITS),
    outputSchema: COMPARE_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run('compare', api => compareForecast(api, args, { appOrigin: deps.appOrigin, now: deps.now, signal: ctx.mcpReq.signal })));

  server.registerTool('column', {
    title: 'Air above a place',
    description: 'The air above one place through a day (date) or at one hour (time): wind and free-air temperature at heights above the model\'s ground and at a launch, summit or camp elevation (launch_msl_m); inversions and, through a day, when each strong one goes; every freezing-level crossing; wind shear between two heights (give shear_agl_m). Use it for inversions, freezing level, shear, summit or launch-height wind, and an expert\'s sounding (levels with time). Not for launch wind, gusts aloft, stars or flying windows (point), icing, or a tow verdict. A day defaults to sunrise to sunset; night or evening hours: set from_local_hour and to_local_hour, at most 18 hours; overnight takes two calls. To explain a point day or hour, pass its run and model.',
    inputSchema: strictArgs({
      lat: LAT, lon: LON,
      time: TIMESTAMP.optional().describe('One hour: an hour\'s valid_utc from point, or local time at the place such as 2026-06-14T13:00. Include an offset for a repeated hour. Give time or date'),
      date: DATE.optional().describe('A local day at the place, YYYY-MM-DD, for its hours from one run. Give time or date'),
      from_local_hour: HOUR.optional().describe('First local hour of the day, 0-23; default the sunrise hour'),
      to_local_hour: HOUR.optional().describe('Last local hour of the day, 0-23; default the sunset hour'),
      heights_agl_m: z.array(z.number().min(50).max(6000)).min(1).max(6).optional().describe('Up to 6 heights above the model\'s ground (not the launch) for wind and temperature; default 500, 1000, 1500, 2000'),
      launch_msl_m: z.number().min(MIN_LAUNCH_ALT_M).max(MAX_LAUNCH_ALT_M).optional().describe('Real elevation above sea level of a launch, summit or camp: adds its free-air wind and temperature'),
      shear_agl_m: z.tuple([z.number().min(10).max(3000), z.number().min(10).max(3000)]).refine(([low, high]) => low < high, 'low below high')
        .optional().describe('[low, high] above the model\'s ground for wind shear; 10 is the model\'s 10 m wind'),
      levels: z.boolean().optional().describe('true returns the raw levels; with time only'),
      model: MODEL.optional(), run: RUN.optional()
    }).refine(pinned, PINNED)
      .refine(args => args.time !== undefined || args.date !== undefined, { message: 'give time for one hour or date for a day', path: ['date'] })
      .refine(args => args.time === undefined || args.date === undefined, { message: 'give time or date, not both', path: ['date'] })
      .refine(args => !args.levels || args.time !== undefined, { message: 'levels need time: call once per hour with time', path: ['levels'] })
      .refine(args => args.time === undefined || (args.from_local_hour === undefined && args.to_local_hour === undefined), { message: 'hours go with date', path: ['from_local_hour'] })
      .refine(args => args.from_local_hour === undefined || args.to_local_hour === undefined || (args.to_local_hour >= args.from_local_hour && args.to_local_hour - args.from_local_hour < MAX_SPAN_HOURS),
        { message: `to_local_hour must be at or after from_local_hour, at most ${MAX_SPAN_HOURS} hours: split longer spans`, path: ['to_local_hour'] }),
    outputSchema: COLUMN_OUT,
    annotations: READ_ONLY
  }, (args, ctx) => run('column', api => columnForecast(api, args, { appOrigin: deps.appOrigin, now: deps.now, signal: ctx.mcpReq.signal }), !!args.run));

  const forecast = {
    model: MODEL.optional(), run: RUN.optional(),
    units: strictArgs({ system: z.enum(['metric', 'imperial']).optional(), wind: z.enum(['km/h', 'mph']).optional(), climb: z.enum(['m/s', 'ft/min']).optional() }, 'units')
      .optional().describe('Display preferences for shared links. Tool fields keep their labelled units'),
    start: TIMESTAMP.optional().describe('Departure, ISO with offset or local at the origin. Include offset for a repeated hour')
  };
  const launch = { ...forecast, lat: LAT, lon: LON, date: DATE.optional(), wing: z.enum(XC_POLARS).optional().describe('Wing preset, default pg-sport') };
  const pace = {
    speed_kmh: z.number().min(MIN_SPEED_KMH).max(MAX_SPEED_KMH).optional().describe('Average XC pace including climbs, km/h'),
    speed_basis: z.enum(['still_air', 'ground']).optional().describe('still_air applies forecast wind. ground uses the supplied ground average')
  };
  const paired = (p: { speed_kmh?: number; speed_basis?: string }) => (p.speed_kmh === undefined) === (p.speed_basis === undefined);
  const output = z.looseObject({ now_utc: z.string(), kind: z.string(), not_assessed: z.array(z.string()) });
  server.registerTool('reach', {
    title: 'XC distance and bearing',
    description: 'Read the XC map for one wing at start or the civil day peak for date. map.linked_map gives a differing solar-day result at app_url. With an open start and pace, check one line to its first issue. Separate map distance from checked_km. Neither gives a landing field.',
    inputSchema: strictArgs({ ...launch, ...pace, shape: z.enum(['open', 'triangle']).optional(),
      headings: z.enum(['map_best', 'downwind']).optional().describe('One direction at the given pace, default map_best. Downwind uses departure layer wind')
    }).refine(pinned, PINNED).refine(a => !(a.start && a.date), 'Give start or date')
      .refine(paired, 'Give speed_kmh and speed_basis together')
      .refine(a => !(a.speed_kmh || a.headings) || !!(a.start && a.speed_kmh && a.shape !== 'triangle'), 'A line needs start, open shape and pace'),
    outputSchema: output, annotations: READ_ONLY
  }, (args, ctx) => planning('reach', ctx.mcpReq.signal, !!args.run, (api, options) => reach(api, args, options), args.speed_kmh ? ROUTE_UNITS : undefined, args.speed_kmh ? ROUTE_LEASES : 1));

  server.registerTool('suggest', {
    title: 'Find XC tasks from a launch',
    description: 'Rank task proposals on a solar date or from the earliest start. Actual departures can be later. Check launch with point and the selected app_url with route before briefing. Report controlled_airspace, wind_advisory and danger_airspace before selection.',
    inputSchema: strictArgs({ ...launch, mode: z.enum(XC_QUERY_MODES).optional().describe('auto ranks available shapes. oar means out and return'),
      date: DATE.optional().describe('Solar day at launch, beginning at 03:00 solar time'),
      include_controlled: z.boolean().optional().describe('Only on explicit pilot request. Allow controlled airspace and flag every proposal to check clearance.'),
      launch_altitude_msl_m: ALTITUDE.optional(), solver_speed_kmh: z.number().int().min(MIN_SOLVER_SPEED_KMH).max(MAX_SOLVER_SPEED_KMH).optional().describe('Solver input instead of a preset. Speeds below 36 map to a wing trim near 35 km/h. Use route for exact pace')
    }).refine(pinned, PINNED).refine(a => !(a.start && a.date), 'Give start or date')
      .refine(a => !(a.solver_speed_kmh && a.wing), 'Choose one wing or custom speed'),
    outputSchema: output, annotations: READ_ONLY
  }, (args, ctx) => planning('suggest', ctx.mcpReq.signal, !!args.run, (api, options) => suggest(api, args, options), SEARCH_UNITS));

  server.registerTool('route', {
    title: 'Check a task and its arrival times',
    description: 'Give ordered points, start and pace, or a Windmark route URL. Read the verdict, warnings, gaps and cached previews. Rerun each requested scenario with exact pace and time. Only supported ETAs count. Use legs for wind, lift, score and links.',
    inputSchema: strictArgs({ ...forecast, ...pace,
      points: z.array(strictArgs({ lat: LAT, lon: LON, name: z.string().trim().min(1).max(60).optional() }, 'turnpoint')).min(2).max(MAX_TURNPOINTS).optional(),
      url: z.string().max(4096).optional(), detail: z.enum(['summary', 'legs']).optional(),
      land_by: TIMESTAMP.optional().describe('Deadline with offset or local to origin'),
      pickup: z.boolean().optional().describe('Only when the pilot confirms the final point as the retrieve destination'),
      fixed_hour: z.boolean().optional().describe('Read the whole line at start, without flight timing'),
      wave: z.boolean().optional().describe('Add Wave transect at departure'),
      airspace: z.boolean().optional().describe('Add horizontal crossings where published. Keep attribution')
    }).refine(pinned, PINNED).refine(a => !!a.points !== !!a.url, 'Give points or url')
      .refine(paired, 'Give speed_kmh and speed_basis together')
      .refine(a => !a.fixed_hour || !(a.speed_kmh || a.pickup || a.land_by), 'Use a timed route for pace, pickup or deadline'),
    outputSchema: output, annotations: READ_ONLY
  }, (args, ctx) => planning('route', ctx.mcpReq.signal, !!(args.run || args.url), (api, options) => task(api, args, { ...options, airspaceTag: deps.airspaceTag }), ROUTE_UNITS, ROUTE_LEASES));
  return server;
}
