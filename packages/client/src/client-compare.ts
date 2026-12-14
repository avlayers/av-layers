import { withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { windFromComponents } from '@av/soaring';
import type { ApiClient } from './client-api.js';
import { pointCardValues, type PointCardValues } from './client-view.ts';
import type { FrameSample, GeoPoint, PinnedBuild, PointFrame } from './client-types.js';

/** Layers the daily peaks read, when the model publishes them: lift and wind, and the star cell whose hazard hours they skip. */
const PEAK_LAYERS = ['usable-lift-msl', 'thermal-velocity', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating'] as const satisfies readonly LayerId[];
/**
 * Layers the selected hour reads over its local day: the peaks', and what `assessHour` judges hazards and checks on, but
 * CAPE: a day of 11 layers would pass the per-request value limit (256), so its check stays unread.
 */
const HOUR_LAYERS = [...PEAK_LAYERS, 'star-rating-reason', 'storm-level', 'wind-gust-10m', 'precip-rate'] as const satisfies readonly LayerId[];

/** Local hours counted as the flying day: 09:00 through 18:00 at the point. */
const COMPARE_DAY_HOURS = { first: 9, last: 18 } as const;
/** The latest a later frame may be valid and still stand for the selected hour. */
const MAX_OFFSET_MS = 2 * 3_600_000;

/** One model's best hour of one local day at the point. */
interface ModelDayPeak {
  /** The flying hour of strongest climb (`peakNetClimbMps` above zero) outside hazard hours; null without one. */
  readonly hour: ModelHour | null;
  /** Every flying hour says there is no usable lift. */
  readonly noLift: boolean;
}

interface RowBase { readonly model: ModelId; readonly label: string; readonly spacingM: number | null }
export type ModelDaysRow =
  | RowBase & { readonly state: 'loading' }
  /** The point is outside the model's domain; nothing was loaded for it. */
  | RowBase & { readonly state: 'outside' }
  /** No live build, or the build or its samples could not be read. */
  | RowBase & { readonly state: 'unavailable' }
  /**
   * Each requested day maps to that day's peak, or null when the run has no flying hour that day; `hours` holds every
   * sampled hour of the selected local `day`, in time order.
   */
  | RowBase & { readonly state: 'ready'; readonly build: PinnedBuild; readonly days: Readonly<Record<string, ModelDayPeak | null>>; readonly day: string | null; readonly hours: readonly ModelHour[] };
type ReadyRow = Extract<ModelDaysRow, { state: 'ready' }>;

/** One model at the selected hour (`modelHour`). */
export interface ModelHour {
  /** The frame valid at the hour, or else the next one within 2 h. */
  readonly frame: PointFrame;
  /** The point card's values at `frame`: stars and hazards (`assessHour`), climb, ceiling and gust. */
  readonly card: PointCardValues;
  /** Boundary-layer mean wind. */
  readonly wind: { readonly speedMps: number | null; readonly directionDeg: number | null };
  /** The gust is the maximum over `frame`'s interval (the build's descriptor); otherwise an instant. */
  readonly gustMax: boolean;
  /** Mean over `frame`'s interval. */
  readonly rainMmPerHour: number | null;
  /** The climb outside a hazard hour: what the strongest-climb mark ranks. */
  readonly flyableClimbMps: number | null;
}
function readHour(frame: PointFrame, build: PinnedBuild): ModelHour {
  const read = (layer: LayerId) => frame.layers[layer]?.status === 'valid' ? frame.layers[layer].value : null;
  const card = pointCardValues(frame, build);
  return {
    // A hazard hour's climb is no climb to fly.
    frame, card, flyableClimbMps: card.stars?.status === 'hazard' ? null : card.climbMps, wind: windFromComponents(read('bl-mean-wind-u'), read('bl-mean-wind-v')),
    gustMax: build.manifest.descriptors.layers['wind-gust-10m']?.timeSupport === 'interval-maximum', rainMmPerHour: read('precip-rate')
  };
}

interface CompareDaysOptions {
  readonly point: GeoPoint;
  /** Local dates (YYYY-MM-DD) at the point, in display order. */
  readonly days: readonly string[];
  /** The point's IANA time zone, which sets the local days and flying hours. */
  readonly timeZone: string;
  /** The selected hour's local date (YYYY-MM-DD), whose hours are sampled for `modelHour`; null for none. */
  readonly day?: string | null;
  /** Rows of an earlier call with the same point, days and time zone: a ready row on the same build keeps its peaks. */
  readonly earlier?: readonly ModelDaysRow[];
  readonly signal: AbortSignal;
  /** The caller's own pinned builds, such as the map's, reused while live so the comparison matches them. */
  readonly pinned?: readonly PinnedBuild[];
  /** Builds fetched earlier, reused while live and still each model's latest in the catalog. */
  readonly builds?: readonly PinnedBuild[];
  /** Called each time a row changes, with every row in model order. */
  readonly onRows?: (rows: readonly ModelDaysRow[]) => void;
  readonly now?: () => number;
}

const covers = (bounds: GeographicBounds | readonly number[] | undefined, point: GeoPoint) =>
  bounds !== undefined && withinGeographicBounds(point.lat, point.lon, bounds as GeographicBounds);

/** Local date and hour of `iso` in `timeZone`. */
function localDayHour(iso: string, format: Intl.DateTimeFormat): { day: string; hour: number } {
  const parts = Object.fromEntries(format.formatToParts(new Date(iso)).map(part => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}

/**
 * Every published model at one point over a few local days: the models whose domain holds the point each load their
 * live build, sample `PEAK_LAYERS` over the days' flying hours (`COMPARE_DAY_HOURS`) and `HOUR_LAYERS` over the selected
 * `day`, each usually in one request, and report each day's strongest climb outside hazard hours and every hour of
 * `day` (`modelHour` picks one). A row from `earlier` on the same build samples only a changed `day`. The rest are
 * reported as outside without a request. Rejects only when `signal` aborts.
 */
export async function compareModelDays(api: Pick<ApiClient, 'catalog' | 'latest' | 'sample'>, options: CompareDaysOptions): Promise<ModelDaysRow[]> {
  const { point, signal, now = Date.now } = options;
  let catalog: readonly CatalogModelEntry[] | null = null;
  try { catalog = await api.catalog({ signal }); }
  catch { signal.throwIfAborted(); }
  const rows: ModelDaysRow[] = MODEL_OPTIONS.map(option => {
    const entry = catalog?.find(item => item.model === option.modelId);
    const base: RowBase = { model: option.modelId, label: option.label, spacingM: entry?.nominalDxMeters ?? option.nominalDxMeters ?? null };
    if (!covers(entry?.bounds ?? option.bounds, point)) return { ...base, state: 'outside' };
    const expiresAt = entry?.expiresAt ?? entry?.freshness?.expiresAt;
    if (entry && (!entry.available || (expiresAt !== undefined && !(Date.parse(expiresAt) > now())))) return { ...base, state: 'unavailable' };
    return { ...base, state: 'loading' };
  });
  const publish = () => { if (!signal.aborted) options.onRows?.(rows.slice()); };
  publish();
  await Promise.all(rows.map(async (row, index) => {
    if (row.state !== 'loading') return;
    rows[index] = await compareOne(api, row, options, catalog?.find(item => item.model === row.model)?.latestBuildId);
    publish();
  }));
  signal.throwIfAborted();
  return rows;
}

async function compareOne(api: Pick<ApiClient, 'latest' | 'sample'>, row: RowBase, options: CompareDaysOptions, latestBuildId: string | undefined): Promise<ModelDaysRow> {
  const { point, signal, now = Date.now } = options;
  const base: RowBase = { model: row.model, label: row.label, spacingM: row.spacingM };
  try {
    const live = (build: PinnedBuild) => build.manifest.model === row.model && build.expiresAtMs > now();
    // Without a catalog nothing says a build is stale, so any live one serves.
    const reused = options.pinned?.find(live) ?? options.builds?.find(build => live(build) && (latestBuildId === undefined || build.manifest.buildId === latestBuildId));
    const build = reused ?? await api.latest(row.model, { signal });
    if (!withinGeographicBounds(point.lat, point.lon, build.manifest.descriptors.bounds)) return { ...base, state: 'outside' };
    if (!PEAK_LAYERS.some(layer => build.manifest.layers.includes(layer))) return { ...base, state: 'unavailable' };
    const day = options.day ?? null, kept = options.earlier?.find((earlier): earlier is ReadyRow =>
      earlier.state === 'ready' && earlier.model === row.model && earlier.build.manifest.buildId === build.manifest.buildId);
    if (kept?.day === day) return kept;
    const format = new Intl.DateTimeFormat('en-CA', { timeZone: options.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
    const local = build.manifest.frames.map(frame => ({ frame, ...localDayHour(frame.validTime, format) }));
    /** Each of `frames` read at the point, where sampled; longer spans split to stay within the API's per-request value limit. */
    const sample = async <T extends { frame: Omit<PointFrame, 'layers'> }>(frames: readonly T[], wanted: readonly LayerId[]): Promise<(T & { hour: ModelHour })[]> => {
      const layers = wanted.filter(layer => build.manifest.layers.includes(layer)), limit = Math.max(1, Math.floor(build.manifest.descriptors.maxSampleValues / layers.length));
      const read = new Map<string, FrameSample>();
      for (let start = 0; start < frames.length; start += limit) {
        const sampled = await api.sample(build, { lat: point.lat, lon: point.lon, frames: frames.slice(start, start + limit).map(item => item.frame.id), layers, signal });
        for (const frame of sampled.frames) read.set(frame.id, frame);
      }
      return frames.flatMap(item => {
        const found = read.get(item.frame.id);
        return found ? [{ ...item, hour: readHour({ ...item.frame, layers: found.layers }, build) }] : [];
      });
    };
    const wanted = new Set(options.days);
    const [peaks, hours] = await Promise.all([
      kept ? [] : sample(local.filter(item => wanted.has(item.day) && item.hour >= COMPARE_DAY_HOURS.first && item.hour <= COMPARE_DAY_HOURS.last), PEAK_LAYERS),
      day === null ? [] : sample(local.filter(item => item.day === day), HOUR_LAYERS)
    ]);
    const values = [...peaks, ...hours].flatMap(item => Object.values(item.hour.frame.layers));
    if (values.length && values.every(value => value.status === 'outside-domain')) return { ...base, state: 'outside' };
    const days = kept?.days ?? Object.fromEntries(options.days.map((date): [string, ModelDayPeak | null] => {
      const dayHours = peaks.flatMap(item => item.day === date ? [item.hour] : []);
      return [date, dayHours.length ? {
        // Climbs are above zero; the first of equal climbs stays.
        hour: dayHours.reduce<ModelHour | null>((best, hour) => (hour.flyableClimbMps ?? 0) > (best?.flyableClimbMps ?? 0) ? hour : best, null),
        noLift: dayHours.every(hour => hour.card.noLift)
      } : null];
    }));
    return { ...base, state: 'ready', build, days, day, hours: hours.map(item => item.hour) };
  } catch {
    signal.throwIfAborted();
    return { ...base, state: 'unavailable' };
  }
}

/**
 * `row` at `validAt`: the frame valid then, or else the next one within 2 h (3-hourly frames are valid at the end of
 * their interval, or carry a 1 h interval of their own); null without one.
 */
export function modelHour(row: ReadyRow, validAt: string): ModelHour | null {
  const t = Date.parse(validAt), after = (hour: ModelHour) => Date.parse(hour.frame.validTime) - t;
  // Hours run in time order.
  return row.hours.find(hour => after(hour) >= 0 && after(hour) <= MAX_OFFSET_MS) ?? null;
}

/** The strongest of `climbs` (`flyableClimbMps`) where at least two models give one, or null; the table marks it. */
export function strongestClimb(climbs: readonly (number | null | undefined)[]): number | null {
  const values = climbs.filter(value => value != null);
  return values.length > 1 ? Math.max(...values) : null;
}
