import { PRECIP_LIGHTNING } from '@av/contracts/weather';
import { withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import { isForcingCycle, type CatalogModelEntry, type ModelId } from '@av/contracts/publication';
import { pilotCeiling } from '@av/contracts/units';
import { windFromComponents } from '@av/soaring';
import type { ApiClient } from './client-api.js';
import { checkedHour, type HourAssessment } from './client-assessment.ts';
import { pointCardValues } from './client-view.ts';
import type { FrameSample, GeoPoint, PinnedBuild } from './client-types.js';
import { comparisonInstant, expectedDaylight, siteDay } from './site-day.ts';

/** Layers one comparison reads, when the model publishes them. */
const COMPARE_LAYERS = ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'surface-lcl-msl', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating', 'star-rating-reason', 'storm-level', 'wind-gust-10m', 'precip-rate', 'cape-jkg'] as const satisfies readonly LayerId[];

/** One model's best hour of one local day at the point: the hour of strongest climb and what it holds. */
export interface ModelDayPeak {
  readonly partial?: { readonly received: number; readonly expected: number };
  /** Peak net climb (`cappedPeakNetClimbMps`) of the day's strongest flying hour; null without a value or at or below zero. */
  readonly climbMps: number | null;
  /** Valid time of the strongest climb. */
  readonly climbAt: string | null;
  /** The ceiling (`pilotCeiling`) at the strongest climb's hour. */
  readonly liftTopMslM: number | null;
  /** Cloud base sets that ceiling. */
  readonly cloudBase: boolean;
  /** Every flying hour with a lift value says there is no usable lift. */
  readonly noLift: boolean;
  /** Boundary-layer wind at the strongest climb's hour. */
  readonly windSpeedMps: number | null;
  readonly windDirectionDeg: number | null;
  /** Star and hazard assessment (`assessHour`) at the strongest climb's hour, when available. */
  readonly assessment?: HourAssessment | null;
  /** Worst daylight flying hazard and its UTC valid time, when any daylight hour carries a hazard. */
  readonly dayHazard?: { readonly at: string; readonly assessment: HourAssessment };
}

/** One model's sampled values at one UTC valid time during daylight or at the selected clock. */
export interface ModelHourSample {
  /** Exact UTC valid time of this frame. */
  readonly validTime: string;
  /** Peak net climb (`cappedPeakNetClimbMps`) at this hour; null without usable lift or at or below zero. */
  readonly climbMps: number | null;
  /** The ceiling (`pilotCeiling`) at this hour. */
  readonly liftTopMslM: number | null;
  /** Cloud base sets that ceiling. */
  readonly cloudBase: boolean;
  /** This hour's lift layer reports no usable lift. */
  readonly noLift: boolean;
  /** Boundary-layer mean wind at this hour. */
  readonly windSpeedMps: number | null;
  readonly windDirectionDeg: number | null;
  /** Star and hazard assessment (`assessHour`) at this hour, when available. */
  readonly assessment?: HourAssessment | null;
}

interface RowBase { readonly model: ModelId; readonly label: string; readonly spacingM: number | null }
export type ModelDaysRow =
  | RowBase & { readonly state: 'loading' }
  /** The point is outside the model's domain; nothing was loaded for it. */
  | RowBase & { readonly state: 'outside' }
  /** No live build, or the build or its samples could not be read. */
  | RowBase & { readonly state: 'unavailable' }
  /** Each requested day maps to that day's peak, or null when the run has no flying hour that day. */
  | RowBase & {
      readonly state: 'ready';
      readonly build: PinnedBuild;
      readonly days: Readonly<Record<string, ModelDayPeak | null>>;
      /** Daylight and selected-clock samples keyed by canonical UTC ISO timestamp. */
      readonly hours?: Readonly<Record<string, ModelHourSample>>;
    };

interface CompareDaysOptions {
  readonly point: GeoPoint;
  /** Local dates (YYYY-MM-DD) at the point, in display order. */
  readonly days: readonly string[];
  /** The point's IANA time zone, which sets the local days and flying hours. */
  readonly timeZone: string;
  readonly selectedMs?: number;
  /** Reads only the hour at `selectedMs` on each day, where it falls outside daylight, from `pinned` and `builds` alone; each ready row's days are then null. */
  readonly selectedOnly?: boolean;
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

/**
 * Every published model at one point over a few local days: the models whose domain holds the
 * point each load their live build and one sample of `COMPARE_LAYERS` over the days' flying
 * hours, and report each day's strongest climb with its hour, top of lift and boundary-layer wind.
 * The rest are reported as outside without a request. Rejects only when `signal` aborts.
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
  const dates = options.days.map(day => ({
    day, ...siteDay(day, options.timeZone, point),
    selected: comparisonInstant(day, options.selectedMs ?? NaN, options.timeZone),
  }));
  await Promise.all(rows.map(async (row, index) => {
    if (row.state !== 'loading') return;
    rows[index] = await compareOne(api, row, options, dates, catalog?.find(item => item.model === row.model)?.latestBuildId);
    publish();
  }));
  signal.throwIfAborted();
  return rows;
}

async function compareOne(api: Pick<ApiClient, 'latest' | 'sample'>, row: RowBase, options: CompareDaysOptions, dates: readonly (ReturnType<typeof siteDay> & { day: string; selected: number })[], latestBuildId: string | undefined): Promise<ModelDaysRow> {
  const { point, signal, now = Date.now } = options;
  const base: RowBase = { model: row.model, label: row.label, spacingM: row.spacingM };
  try {
    const live = (build: PinnedBuild) => build.manifest.model === row.model && build.expiresAtMs > now();
    // Without a catalog nothing says a build is stale, so any live one serves.
    const reused = options.pinned?.find(live) ?? options.builds?.find(build => live(build) && (latestBuildId === undefined || build.manifest.buildId === latestBuildId));
    if (!reused && options.selectedOnly) return { ...base, state: 'unavailable' };
    const build = reused ?? await api.latest(row.model, { signal });
    if (!withinGeographicBounds(point.lat, point.lon, build.manifest.descriptors.bounds)) return { ...base, state: 'outside' };
    const layers = COMPARE_LAYERS.filter(layer => build.manifest.layers.includes(layer));
    if (!layers.length) return { ...base, state: 'unavailable' };
    const hours = build.manifest.frames.flatMap(frame => {
      const ms = Date.parse(frame.validTime);
      const date = dates.find(d => d.start <= ms && ms < d.end);
      if (!date) return [];
      const daylight = date.daylight(ms);
      const read = options.selectedOnly ? !daylight && ms === date.selected : daylight || ms === date.selected;
      return read ? [{ frame, day: date.day, daylight }] : [];
    });
    const days: Record<string, ModelDayPeak | null> = Object.fromEntries(options.days.map(day => [day, null]));
    const hourSamples: Record<string, ModelHourSample> = {};
    if (hours.length) {
      // Usually one request per model; longer spans split to stay within the API's per-request value limit.
      const limit = Math.max(1, Math.floor(build.manifest.descriptors.maxSampleValues / layers.length));
      const frames = new Map<string, FrameSample>();
      for (let start = 0; start < hours.length; start += limit) {
        const sample = await api.sample(build, { lat: point.lat, lon: point.lon, frames: hours.slice(start, start + limit).map(hour => hour.frame.id), layers, signal });
        for (const frame of sample.frames) frames.set(frame.id, frame);
      }
      const values = [...frames.values()].flatMap(frame => Object.values(frame.layers));
      if (values.length && values.every(value => value.status === 'outside-domain')) return { ...base, state: 'outside' };
      for (const date of dates) {
        const { day } = date;
        const dayHours = hours.filter(hour => hour.day === day);
        if (!dayHours.length) continue;
        let climb: number | null = null, climbAt: string | null = null, top: ReturnType<typeof pilotCeiling> = null, lifts = 0, noLift = 0, wind = windFromComponents(null, null);
        let assessment: HourAssessment | null = null, cleanNoLiftAssessment: HourAssessment | null = null;
        let flaggedClimb: number | null = null, flaggedClimbAt: string | null = null, flaggedTop: ReturnType<typeof pilotCeiling> = null, flaggedWind = windFromComponents(null, null);
        let flaggedAssessment: HourAssessment | null = null, flaggedNoLiftAssessment: HourAssessment | null = null;
        let hazardClimb: number | null = null, hazardClimbAt: string | null = null, hazardTop: ReturnType<typeof pilotCeiling> = null, hazardWind = windFromComponents(null, null);
        let hazardAssessment: HourAssessment | null = null;
        let dayHazard: { readonly at: string; readonly assessment: HourAssessment } | null = null, dayHazardRank = 0;
        let hasCleanDaylight = false, hasFlaggedDaylight = false;
        let received = 0;
        for (const { frame, daylight } of dayHours) {
          const hour = frames.get(frame.id), hourLayers = hour?.layers ?? {};
          const card = hour ? pointCardValues(hour, build) : null;
          const hourAssessment = card?.stars ?? null;
          const read = (layer: LayerId) => hourLayers[layer]?.status === 'valid' ? hourLayers[layer].value : null;
          const hourWind = windFromComponents(read('bl-mean-wind-u'), read('bl-mean-wind-v'));
          if (hour) {
            const validMs = Date.parse(frame.validTime);
            const key = Number.isFinite(validMs) ? new Date(validMs).toISOString() : frame.validTime;
            const hasHourAssessment = hourAssessment !== null && (hourAssessment.status !== 'unavailable' || hourAssessment.hazards.length > 0);
            hourSamples[key] = {
              validTime: frame.validTime,
              climbMps: card?.climbMps ?? null,
              liftTopMslM: card?.liftMslM ?? null,
              cloudBase: card?.cloudBase ?? false,
              noLift: card?.noLift ?? false,
              windSpeedMps: hourWind.speedMps,
              windDirectionDeg: hourWind.directionDeg,
              ...(hasHourAssessment ? { assessment: hourAssessment } : {})
            };
          }
          if (!daylight) continue;
          if (hour) received++;
          const rate = hourAssessment?.factor === 'night' ? null : (card?.climbMps ?? null);
          const hourIsHazard = isHourHazard(hourAssessment);
          if (hourIsHazard && hourAssessment) {
            const rank = hazardSeverity(hourAssessment);
            if (rank > dayHazardRank) {
              dayHazardRank = rank;
              dayHazard = { at: frame.validTime, assessment: hourAssessment };
            }
            if (rate !== null && (hazardClimb === null || rate > hazardClimb)) {
              hazardClimb = rate; hazardClimbAt = frame.validTime;
              hazardTop = card?.liftMslM == null ? null : { m: card.liftMslM, cloudBase: card.cloudBase };
              hazardWind = hourWind;
              hazardAssessment = hourAssessment;
            }
          } else if (hour && (Boolean(hourAssessment?.cautions?.length) || (hourAssessment !== null && checkedHour(hourAssessment) !== 'clear'))) {
            hasFlaggedDaylight = true;
            if (rate !== null && (flaggedClimb === null || rate > flaggedClimb)) {
              flaggedClimb = rate; flaggedClimbAt = frame.validTime;
              flaggedTop = card?.liftMslM == null ? null : { m: card.liftMslM, cloudBase: card.cloudBase };
              flaggedWind = hourWind;
              flaggedAssessment = hourAssessment;
            } else if (flaggedNoLiftAssessment === null && hourAssessment !== null) {
              flaggedNoLiftAssessment = hourAssessment;
            }
          } else if (hour) {
            hasCleanDaylight = true;
            if (rate !== null && (climb === null || rate > climb)) {
              climb = rate; climbAt = frame.validTime;
              top = card?.liftMslM == null ? null : { m: card.liftMslM, cloudBase: card.cloudBase };
              wind = hourWind;
              assessment = hourAssessment;
            } else if (cleanNoLiftAssessment === null && hourAssessment !== null) {
              cleanNoLiftAssessment = hourAssessment;
            }
          }
          if (hourLayers['usable-lift-msl'] || hourLayers['usable-lift-agl']) { lifts++; if (card?.noLift) noLift++; }
        }
        if (!received) continue;
        if (climb === null) {
          if (flaggedClimb !== null) {
            climb = flaggedClimb; climbAt = flaggedClimbAt; top = flaggedTop; wind = flaggedWind;
            assessment = flaggedAssessment;
          } else if (!hasCleanDaylight && !hasFlaggedDaylight) {
            climb = hazardClimb; climbAt = hazardClimbAt; top = hazardTop; wind = hazardWind;
            assessment = hazardAssessment ?? dayHazard?.assessment ?? null;
          } else {
            assessment = (!hasCleanDaylight ? flaggedNoLiftAssessment : cleanNoLiftAssessment) ?? flaggedNoLiftAssessment ?? null;
          }
        }
        const expected = expectedDaylight(date, build);
        const dayNoLift = lifts > 0 && noLift === lifts;
        const hasAssessment = assessment !== null && (assessment.status !== 'unavailable' || assessment.hazards.length > 0);
        days[day] = {
          ...(received < expected ? { partial: { received, expected } } : {}),
          climbMps: climb, climbAt, liftTopMslM: top?.m ?? null, cloudBase: top?.cloudBase ?? false, noLift: dayNoLift,
          windSpeedMps: wind.speedMps, windDirectionDeg: wind.directionDeg,
          ...(hasAssessment ? { assessment } : {}),
          ...(dayHazard ? { dayHazard } : {})
        };
      }
    }
    return { ...base, state: 'ready', build, days, hours: hourSamples };
  } catch {
    signal.throwIfAborted();
    return { ...base, state: 'unavailable' };
  }
}

const isHourHazard = (a: HourAssessment | null | undefined): boolean =>
  Boolean(a && (a.status === 'hazard' || a.hazards.length > 0));

function hazardSeverity(a: HourAssessment): number {
  let rank = a.status === 'hazard' ? 2 : 0;
  for (const h of a.hazards) {
    const r = h.id === 'storm' ? (h.level === PRECIP_LIGHTNING ? 7 : 6)
      : h.id === 'storm-nearby' ? 5
      : h.id === 'gusts' || h.id === 'wind-low' || h.id === 'wind-aloft' ? 4
      : h.id === 'showers' || h.id === 'rain' ? 3
      : 1;
    if (r > rank) rank = r;
  }
  return rank;
}

/** Whether a peak or hour sample carries a flying hazard (its own hour or a daylight hazard on that day). */
export const isPeakHazard = (peak: Pick<ModelDayPeak, 'assessment' | 'dayHazard'> | null | undefined): boolean =>
  Boolean(peak?.dayHazard || isHourHazard(peak?.assessment));

/** Whether a peak's hour has a complete, daytime, non-hazard, non-caution assessment eligible to win strongest climb. */
export function isCleanPeak(peak: Pick<ModelDayPeak, 'assessment'> | null | undefined): boolean {
  const a = peak?.assessment;
  return Boolean(a && a.stars !== null && a.stars > 0 && a.factor !== 'night' && !a.cautions?.length && checkedHour(a) === 'clear');
}

/** Exact UTC-instant lookup in a ready row's retained hourly samples; returns null when absent (e.g. 3-hourly off-hour). */
export function hourSampleAt(row: ModelDaysRow, validTime: string | number): ModelHourSample | null {
  if (row.state !== 'ready' || !row.hours) return null;
  const ms = typeof validTime === 'number' ? validTime : Date.parse(validTime);
  if (!Number.isFinite(ms)) return null;
  const direct = row.hours[new Date(ms).toISOString()];
  if (direct) return direct;
  for (const [iso, sample] of Object.entries(row.hours)) {
    if (Date.parse(iso) === ms) return sample;
  }
  return null;
}

/** Parent forcing model and compact lineage label (`forced by ICON-EU 18Z`) for a nested regional model, else null. */
export function forcingLineage(row: ModelDaysRow): { readonly parentModel: ModelId; readonly label: string } | null {
  const opt = MODEL_OPTIONS.find(item => item.modelId === row.model);
  const manifestForcing = row.state === 'ready' && typeof row.build.manifest.source?.forcingModel === 'string'
    ? row.build.manifest.source.forcingModel : undefined;
  const parentModel = manifestForcing ?? (opt && 'forcingModel' in opt ? opt.forcingModel : undefined);
  if (!parentModel) return null;
  const parentLabel = MODEL_OPTIONS.find(item => item.modelId === parentModel)?.label ?? parentModel;
  const forcingCycle = row.state === 'ready' ? row.build.manifest.source?.forcingCycle : undefined;
  const cycleHour = row.state === 'ready' && isForcingCycle(forcingCycle, row.build.manifest.cycle)
    ? ` ${new Date(Date.parse(forcingCycle)).toISOString().slice(11, 13)}Z`
    : '';
  return { parentModel, label: `forced by ${parentLabel}${cycleHour}` };
}

function maxCleanClimb(samples: readonly (Pick<ModelDayPeak, 'climbMps' | 'assessment'> | null | undefined)[]): number | null {
  const values = samples.flatMap(sample => sample && sample.climbMps !== null && isCleanPeak(sample) ? [sample.climbMps] : []);
  return values.length ? Math.max(...values) : null;
}

/** The strongest completely assessed, non-hazard climb of `day` across ready rows, or null with none; the table marks it. */
export function strongestClimb(rows: readonly ModelDaysRow[], day: string): number | null {
  return maxCleanClimb(rows.map(row => row.state === 'ready' ? row.days[day] : null));
}

/** The strongest completely assessed, non-hazard climb at exact UTC instant `validTime` across ready rows, or null with none. */
export function strongestHourClimb(rows: readonly ModelDaysRow[], validTime: string | number): number | null {
  return maxCleanClimb(rows.map(row => hourSampleAt(row, validTime)));
}
