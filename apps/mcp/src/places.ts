import type { PinnedBuild } from '@av/client';
import { locateSampleCell } from '@av/contracts/geometry';
import { pointForecast, type PointRequest } from './forecast.ts';
import type { Api, Options, Place } from './runs.ts';
import { applied } from './hours.ts';
import { UpstreamLimitError } from './upstream.ts';

/** One of several places, with what differs between them: its launch height and the wind it takes. */
interface NamedPlace extends Place {
  readonly label?: string;
  readonly launch_altitude_msl_m?: number;
  readonly wind_from_deg?: number;
  readonly wind_to_deg?: number;
}
export interface PlacesRequest extends Omit<PointRequest, 'lat' | 'lon' | 'launch_altitude_msl_m' | 'include_night'> { readonly places: readonly NamedPlace[] }

/** Places read at once, and how long after the call a further one may still start. */
const AT_ONCE = 3, START_MS = 12_000;

/** `api` with its catalog and runs read once for the whole call. A failed read is asked for again. */
function remembering(api: Api) {
  const held = new Map<string, Promise<unknown>>(), builds = new Map<string, PinnedBuild>();
  const once = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    let pending = held.get(key) as Promise<T> | undefined;
    if (!pending) {
      held.set(key, pending = read());
      pending.catch(() => { held.delete(key); });
    }
    return pending;
  };
  const kept = async (build: Promise<PinnedBuild>) => { const read = await build; builds.set(read.manifest.buildId, read); return read; };
  const shared: Api = {
    isWithdrawn: api.isWithdrawn?.bind(api),
    catalog: options => once('catalog', () => api.catalog(options)),
    latest: (model, options) => once(model, () => kept(api.latest(model, options))),
    run: (model, run, options) => once(`${model}/${run}`, () => kept(api.run(model, run, options))),
    sample: (build, request) => api.sample(build, request),
    profile: (build, request) => api.profile(build, request),
    pointSeries: (build, place, options) => api.pointSeries(build, place, options)
  };
  return { shared, builds };
}

/** The run's own cell whose column a place reads: stars and wind aloft are that cell's. */
function cellOf(build: PinnedBuild, { lat, lon }: Place): string | null {
  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')?.grid, at = grid && locateSampleCell(grid, lat, lon);
  return at ? `${build.manifest.buildId}/${(at.column + (at.fractionX > 0.5 ? 1 : 0)) % grid.width}/${at.row + (at.fractionY > 0.5 ? 1 : 0)}` : null;
}

/** The `point` tool for several places: each one's own forecast, in the order asked and never ranked. */
export async function pointPlaces(api: Api, { places, days = 1, detail = 'day', limits, between, ...request }: PlacesRequest, options: Options) {
  const now = options.now(), { shared, builds } = remembering(api);
  type Answer = Awaited<ReturnType<typeof pointForecast>>;
  const answers = new Map<NamedPlace, Answer>(), unread = new Map<NamedPlace, 'time' | 'request_limit' | 'failed'>();
  let failed: unknown;
  const queue = [...places];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let place = queue.shift(); place; place = queue.shift()) {
      if (options.now() - now > START_MS) { unread.set(place, 'time'); continue; }
      const { lat, lon, launch_altitude_msl_m, wind_from_deg, wind_to_deg } = place, own = wind_from_deg === undefined ? limits : { ...limits, wind_from_deg, wind_to_deg };
      try { answers.set(place, await pointForecast(shared, { ...request, lat, lon, days, detail, limits: own, between, launch_altitude_msl_m }, { ...options, now: () => now })); }
      catch (error) {
        if (options.signal.aborted) throw error;
        failed ??= error;
        console.error('MCP place failed', String(error));
        unread.set(place, error instanceof UpstreamLimitError ? 'request_limit' : 'failed');
      }
    }
  }));
  const read = [...answers.values()];
  if (!read.length) throw failed;
  /** The first place, by date and cell, that reads a cell. */
  const cells = new Map<string, NamedPlace>();
  const nameOf = ({ label, lat, lon }: NamedPlace) => label ?? `${lat},${lon}`;
  return {
    now_utc: new Date(now).toISOString(), goal: read[0]!.goal, ...applied({ limits, between }),
    runs: Object.assign({}, ...read.map(({ runs }) => Object.fromEntries(Object.entries(runs).map(([id, { model_ground_m: _, ...run }]) => [id, run])))) as Record<string, Omit<Answer['runs'][string], 'model_ground_m'>>,
    // The launch fit is assessed only when every place's facing is known.
    not_assessed: [...new Set(read.flatMap(({ not_assessed }) => not_assessed))],
    ...(read.some(answer => answer.attribution) ? { attribution: read.find(answer => answer.attribution)!.attribution } : {}),
    places: places.map(place => {
      const { label, lat, lon, wind_from_deg, wind_to_deg } = place, answer = answers.get(place), head = { label, lat, lon };
      if (!answer) return { ...head, unread: unread.get(place)! };
      const { time_zone, time_zone_is_utc_fallback, today } = answer.place;
      return {
        ...head, time_zone, ...(time_zone_is_utc_fallback ? { time_zone_is_utc_fallback } : {}), today, ...(wind_from_deg === undefined ? {} : { wind_from_deg, wind_to_deg }),
        ...('days_ranked' in answer ? { days_ranked: answer.days_ranked } : {}), launch: answer.launch, launch_wind_direction: answer.launch_wind_direction,
        days: answer.days.map(day => {
          if (!('run' in day)) return day;
          const cell = cellOf(builds.get(day.run)!, place), key = `${day.date}/${cell}`, same = cell === null ? undefined : cells.get(key);
          if (cell !== null && !same) cells.set(key, place);
          return {
            ...day, model_ground_m: answer.runs[day.run]!.model_ground_m, ...(same ? { same_model_cell_as: nameOf(same) } : {}),
            ...('hours' in day && day.hours ? { hours: day.hours.filter(({ local_time }) => !between || local_time !== null && local_time >= between.from && local_time < between.to) } : {})
          };
        })
      };
    })
  };
}
