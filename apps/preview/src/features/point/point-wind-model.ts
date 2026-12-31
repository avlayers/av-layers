import { HOUR_MS } from '@av/contracts/time';
import { KPH_PER_MPS } from '@av/contracts/units';
import {
  baseUnitSystem,
  frameStepMs,
  pointCardValues,
  sampleFrameWindAtMsl,
  siteDay,
  type DisplayUnits,
  type GeoPoint,
  type PinnedBuild,
  type PointCardValues,
  type PointFrame,
  type PointSeries
} from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import {
  classifyParagliderWind,
  displayedGustSpeed,
  displayedWindSpeed,
  windSpeedUnitLabel
} from '@av/contracts/units';
import { STAR_RATING_PARAMETERS } from '@av/soaring';
import { ALOFT_M, GUST_CROSS_KMH, GUST_OFF_KMH, leeSide, STRONG_MPS, tailWind } from '../sites/launch-fit';
import { localTimeFromMs } from '../timeline/day-scale';
import {
  windStopLabel,
  type WindHeight,
  type WindReference
} from '../wind/wind-model';
import { SKY_LABELS, type Sky } from '@av/windgram/sky';
import { pointSky } from './point-weather';
import { crestWind, levelWind, windGround } from './point-crest';
import { gustWindowLabel } from './point-widgets';
import { gustSwatch, HAZARD_SWATCH, windCurveColor, windSwatch, type Swatch } from './tier-colours';

const DAY_FIRST_HOUR = 6;
const DAY_LAST_HOUR = 21;
const MIN_SCALE_MPS = 14;

type WindCellStatus = 'valid' | 'no-lift' | 'below-terrain' | 'loading' | 'unavailable';

interface SmoothWaveSegment {
  readonly linePath: string;
  readonly areaPath: string;
}

interface GradientStop {
  readonly offsetPct: string;
  readonly color: string;
}

export interface PointWindCell {
  readonly id: string;
  readonly validMs: number;
  readonly stepMs: number;
  readonly weight: number;
  readonly hourLabel: string;
  readonly showHourLabel: boolean;
  readonly night: boolean;
  readonly sky: Sky;
  readonly weather: (typeof SKY_LABELS)[Sky];
  readonly selected: boolean;
  readonly sfcFlowDeg: number | null;
  readonly sfcStatus: WindCellStatus;
  readonly sfcText: string;
  readonly sfcSwatch: Swatch | null;
  readonly sfcHazard: boolean;
  readonly gustStatus: WindCellStatus;
  readonly gustText: string;
  readonly gustSwatch: Swatch | null;
  readonly gustHazard: boolean;
  readonly gustCaution?: boolean;
  readonly skyFlowDeg: number | null;
  readonly skyStatus: WindCellStatus;
  readonly skyText: string;
  readonly skySwatch: Swatch | null;
  readonly skyLee?: boolean;
  readonly skyHazard: boolean;
  readonly windAlert: string;
  readonly sfcMps: number | null;
  readonly sfcFromDeg: number | null;
  readonly gustMps: number | null;
  readonly gustWindowText: string | null;
  readonly skyMps: number | null;
  readonly skyFromDeg: number | null;
}

interface PointWindRibbonSeriesModel {
  readonly surfaceMode: boolean;
  readonly thinHours: boolean;
  readonly minuteLabels: boolean;
  readonly levelWord: string;
  readonly unitLabel: string;
  readonly defaultGustWindow: string | null;
  readonly skyTitle: string;
  readonly cells: readonly PointWindCell[];
  readonly columns: number;
  readonly centers: readonly number[];
  readonly scaleTop: number;
  readonly baselineY: number;
  readonly groundM: number | null;
  readonly hiSegments: readonly SmoothWaveSegment[];
  readonly loSegments: readonly SmoothWaveSegment[];
  readonly hiStops: readonly GradientStop[];
  readonly loStops: readonly GradientStop[];
  readonly plotWidth: number;
  readonly plotHeight: number;
}

interface PointWindRibbonModel extends PointWindRibbonSeriesModel {
  readonly metaRestLabel: string;
  readonly metaLabel: string;
  readonly selectedIndex: number;
  readonly afterEnd: boolean;
  readonly sliderNow: number;
  readonly playhead: { readonly x: number; readonly y: number | null } | null;
}

interface AmbientHorizonSeries {
  readonly width: number;
  readonly height: number;
  readonly sfcSegments: readonly SmoothWaveSegment[];
  readonly gustSegments: readonly SmoothWaveSegment[];
  readonly sfcStops: readonly GradientStop[];
  readonly gustStops: readonly GradientStop[];
  readonly points: readonly { readonly id: string; readonly validMs: number; readonly x: number; readonly y: number | null }[];
}

interface PointWindSeriesInput {
  readonly series: PointSeries | null | undefined;
  readonly build: PinnedBuild | null | undefined;
  readonly dayKey: string;
  readonly timeZone: string;
  readonly point?: GeoPoint | null;
  readonly windHeight: WindHeight;
  readonly reference: WindReference;
  readonly units: DisplayUnits;
  readonly loading?: boolean;
  readonly elevationM?: number | null;
  readonly site?: { readonly altitude?: number; readonly wind?: number; readonly windEstimated?: boolean } | null;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');
const swatch = (speed: number | null, hazard: boolean) => hazard && speed !== null ? HAZARD_SWATCH : windSwatch(speed);
const formatSpd = (mps: number | null, units: DisplayUnits): string => mps === null ? '–' : String(displayedWindSpeed(mps, units) ?? '–');
const formatGst = (mps: number | null, units: DisplayUnits): string => mps === null ? '–' : String(displayedGustSpeed(mps, units) ?? '–');
const yAtMps = (mps: number, scaleTop: number, baselineY: number, plotHeight: number): number =>
  baselineY - (Math.min(scaleTop, Math.max(0, mps)) / scaleTop) * (plotHeight - 6);
const flowRotation = (fromDeg: number | null, mps: number | null): number | null =>
  fromDeg !== null && mps !== null && classifyParagliderWind(mps) !== 'calm' ? (fromDeg + 180) % 360 : null;
const levelTitle = (h: WindHeight, ref: WindReference, units: DisplayUnits): string =>
  h === 'surface' ? 'SFC' : h === 'lift' ? 'TOL' : `${windStopLabel(h, units)} ${baseUnitSystem(units) === 'imperial' ? 'ft' : 'm'} ${ref.toUpperCase()}`;

/** Fritsch–Carlson monotone cubic Hermite spline across `[x, y]` points (split on `null` breaks), preventing extrema overshoot. */
export function buildSmoothSegments(
  points: readonly (readonly [number, number] | null)[],
  baselineY: number
): readonly SmoothWaveSegment[] {
  const runs: [number, number][][] = [];
  for (const pt of points) {
    if (pt === null) { if (runs.at(-1)?.length) runs.push([]); continue; }
    if (!runs.length) runs.push([]);
    runs.at(-1)!.push([pt[0], pt[1]]);
  }
  const base = baselineY.toFixed(1);
  return runs.filter(r => r.length > 0).map((pts): SmoothWaveSegment => {
    const n = pts.length;
    if (n === 1) {
      const [x, y] = pts[0]!, x0 = (x - 6).toFixed(1), x1 = (x + 6).toFixed(1), y0 = y.toFixed(1);
      const linePath = `M ${x0} ${y0} L ${x1} ${y0}`;
      return { linePath, areaPath: `${linePath} L ${x1} ${base} L ${x0} ${base} Z` };
    }
    const dx: number[] = [], sec: number[] = [], m = new Array<number>(n);
    for (let i = 0; i < n - 1; i++) {
      const h = Math.max(1e-3, pts[i + 1]![0] - pts[i]![0]);
      dx.push(h);
      sec.push((pts[i + 1]![1] - pts[i]![1]) / h);
    }
    m[0] = sec[0]!;
    m[n - 1] = sec[n - 2]!;
    for (let i = 1; i < n - 1; i++) {
      const s0 = sec[i - 1]!, s1 = sec[i]!;
      if (s0 * s1 <= 0) m[i] = 0;
      else {
        const w1 = 2 * dx[i]! + dx[i - 1]!, w2 = dx[i]! + 2 * dx[i - 1]!;
        m[i] = (w1 + w2) / (w1 / s0 + w2 / s1);
      }
    }
    for (let i = 0; i < n - 1; i++) {
      const s = sec[i]!;
      if (Math.abs(s) < 1e-6) m[i] = m[i + 1] = 0;
      else {
        const hypot = Math.hypot(m[i]! / s, m[i + 1]! / s);
        if (hypot > 3) { const tau = 3 / hypot; m[i]! *= tau; m[i + 1]! *= tau; }
      }
    }
    let d = `M ${pts[0]![0].toFixed(1)} ${pts[0]![1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i++) {
      const p1 = pts[i]!, p2 = pts[i + 1]!, h = dx[i]!;
      const cp1y = Math.min(baselineY, Math.max(1, p1[1] + (m[i]! * h) / 3));
      const cp2y = Math.min(baselineY, Math.max(1, p2[1] - (m[i + 1]! * h) / 3));
      d += ` C ${(p1[0] + h / 3).toFixed(1)} ${cp1y.toFixed(1)}, ${(p2[0] - h / 3).toFixed(1)} ${cp2y.toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
    }
    return { linePath: d, areaPath: `${d} L ${pts[n - 1]![0].toFixed(1)} ${base} L ${pts[0]![0].toFixed(1)} ${base} Z` };
  });
}

function buildDualWave(
  items: readonly { readonly validMs: number; readonly stepMs: number; readonly weight: number; readonly hi: number | null; readonly lo: number | null; readonly hiHaz: boolean; readonly hiCaution?: boolean; readonly loHaz: boolean }[],
  plotWidth: number,
  plotHeight: number
) {
  const totalWeight = items.reduce((s, c) => s + c.weight, 0);
  let cursor = 0, peakMps = MIN_SCALE_MPS;
  const centers = items.map(c => {
    const left = (cursor / totalWeight) * plotWidth, width = (c.weight / totalWeight) * plotWidth;
    cursor += c.weight;
    if (c.hi !== null && c.hi > peakMps) peakMps = c.hi;
    if (c.lo !== null && c.lo > peakMps) peakMps = c.lo;
    return left + width / 2;
  });
  const scaleTop = peakMps * 1.08, baselineY = plotHeight - 2;
  const hiPts: (readonly [number, number] | null)[] = [], loPts: (readonly [number, number] | null)[] = [];
  items.forEach((c, i) => {
    if (i > 0 && c.validMs - items[i - 1]!.validMs > 1.5 * Math.max(items[i - 1]!.stepMs, c.stepMs)) { hiPts.push(null); loPts.push(null); }
    hiPts.push(c.hi !== null ? [centers[i]!, yAtMps(c.hi, scaleTop, baselineY, plotHeight)] : null);
    loPts.push(c.lo !== null ? [centers[i]!, yAtMps(c.lo, scaleTop, baselineY, plotHeight)] : null);
  });
  const stopAt = (i: number, val: number, haz: boolean, caution = false): GradientStop => ({
    offsetPct: `${((centers[i]! / plotWidth) * 100).toFixed(1)}%`,
    color: windCurveColor(val, haz, caution)
  });
  return {
    centers, scaleTop, baselineY,
    hiSegments: buildSmoothSegments(hiPts, baselineY),
    loSegments: buildSmoothSegments(loPts, baselineY),
    hiStops: items.flatMap((c, i) => c.hi === null ? [] : [stopAt(i, c.hi, c.hiHaz, c.hiCaution)]),
    loStops: items.flatMap((c, i) => c.lo === null ? [] : [stopAt(i, c.lo, c.loHaz)])
  };
}

function seriesWinds(build: PinnedBuild, input: Pick<PointWindSeriesInput, 'series' | 'site' | 'elevationM'>) {
  const groundM = input.elevationM ?? windGround(input.series, build, input.site?.altitude);
  const valuesFor = (frame: PointFrame) => pointCardValues(frame, build, { aloft: input.site?.wind ? crestWind(frame, groundM) : undefined });
  return { groundM, valuesFor };
}

function matchFrameIndex(
  items: readonly { readonly id: string; readonly validMs: number }[],
  selectedFrameId: string | null | undefined,
  selectedMs: number | null
): number {
  return items.findIndex(c => selectedMs !== null ? c.validMs === selectedMs : c.id === selectedFrameId);
}

function surfaceHazards(
  sfcMps: number | null,
  sfcDeg: number | null,
  gstMps: number | null,
  launchGustKmh: number | null | undefined,
  lee: boolean,
  siteObj: { readonly wind?: number; readonly windEstimated?: boolean }
) {
  const tail = sfcDeg !== null && sfcMps !== null && tailWind(siteObj, { mps: sfcMps, fromDeg: sfcDeg });
  const sfcHazard = sfcMps !== null && (sfcMps >= STRONG_MPS || tail || lee);
  const gustHazard = gstMps !== null && ((launchGustKmh != null && launchGustKmh >= GUST_OFF_KMH) || sfcHazard);
  return { windAlert: lee ? ', lee' : tail ? ', tailwind' : '', sfcHazard, gustHazard };
}

function selectDayFrames(build: PinnedBuild, dayKey: string, timeZone: string, day: ReturnType<typeof siteDay> | null) {
  const sameDay = renderedFrames(build.manifest).flatMap(frame => {
    const validMs = Date.parse(frame.validTime);
    const local = Number.isFinite(validMs) ? localTimeFromMs(validMs, timeZone) : null;
    return local && local.day === dayKey ? [{ frame, validMs, local }] : [];
  });
  if (!sameDay.length) return [];
  let first = sameDay.findIndex(({ local }) => local.hour >= DAY_FIRST_HOUR && local.hour <= DAY_LAST_HOUR);
  if (first < 0) return sameDay;
  let last = first;
  for (let i = first + 1; i < sameDay.length; i++) if (sameDay[i]!.local.hour <= DAY_LAST_HOUR) last = i;
  if (day) {
    while (first > 0 && day.daylight(sameDay[first - 1]!.validMs)) first--;
    while (last < sameDay.length - 1 && day.daylight(sameDay[last + 1]!.validMs)) last++;
  }
  return sameDay.slice(first, last + 1);
}

function resolveUpperWind(
  frame: PointFrame,
  values: PointCardValues,
  groundM: number | null,
  windHeight: Exclude<WindHeight, 'surface'>,
  reference: WindReference,
  loading: boolean
): { status: WindCellStatus; mps: number | null; fromDeg: number | null } {
  const modelGround = values.modelGroundM ?? null;
  if (windHeight === 'lift') {
    const mslCell = frame.layers['usable-lift-msl'], aglCell = frame.layers['usable-lift-agl'];
    const rawMsl = mslCell?.status === 'valid' ? mslCell.value : values.dryTopMslM ?? values.liftMslM;
    const rawAgl = aglCell?.status === 'valid' ? aglCell.value : values.dryTopAglM ?? values.liftAglM;
    if (values.noLift || mslCell?.status === 'no-usable-lift' || aglCell?.status === 'no-usable-lift' || (rawMsl === null && rawAgl !== null && rawAgl <= 0)) {
      return { status: 'no-lift', mps: null, fromDeg: null };
    }
    if (rawMsl === null && rawAgl === null) return { status: loading && (!mslCell || !aglCell) ? 'loading' : 'unavailable', mps: null, fromDeg: null };
    if (rawMsl !== null && groundM !== null && rawMsl <= groundM) return { status: 'below-terrain', mps: null, fromDeg: null };
    if (!frame.profile && loading) return { status: 'loading', mps: null, fromDeg: null };
    if (modelGround === null || !Number.isFinite(modelGround)) return { status: 'unavailable', mps: null, fromDeg: null };
    const targetMsl = rawMsl ?? (rawAgl !== null ? (groundM ?? modelGround) + rawAgl : null);
    const tolGround = rawMsl !== null && rawAgl !== null ? Math.min(groundM ?? Infinity, rawMsl - rawAgl) : groundM;
    const sampled = targetMsl !== null ? sampleFrameWindAtMsl(frame, targetMsl, Number.isFinite(tolGround) ? tolGround : groundM) : null;
    return sampled ? { status: 'valid', mps: sampled.mps, fromDeg: sampled.fromDeg } : { status: loading ? 'loading' : 'unavailable', mps: null, fromDeg: null };
  }
  if (!frame.profile && loading) return { status: 'loading', mps: null, fromDeg: null };
  if (reference === 'msl') {
    if (groundM === null || !Number.isFinite(groundM)) return { status: 'unavailable', mps: null, fromDeg: null };
    if (windHeight <= groundM) return { status: 'below-terrain', mps: null, fromDeg: null };
  }
  const sampled = levelWind(frame, groundM, windHeight, reference);
  return sampled ? { status: 'valid', mps: sampled.mps, fromDeg: sampled.fromDeg } : { status: 'unavailable', mps: null, fromDeg: null };
}

/** Surface readout shared by the selected hour loupe and the day's wind columns. */
export function surfaceReadout(values: PointCardValues, siteObj: NonNullable<PointWindSeriesInput['site']>, units: DisplayUnits, loading = false) {
  const sfcMps = values.windMps, sfcDeg = values.windFromDeg;
  const gstMps = values.gustMps;
  const gstWin = gstMps !== null ? gustWindowLabel(values.gustWindowH) : null;

  const { windAlert, sfcHazard, gustHazard } = surfaceHazards(sfcMps, sfcDeg, gstMps, values.launchGustKmh, leeSide(siteObj, values.aloft), siteObj);
  const gustCaution = !gustHazard && values.launchGustKmh != null && values.launchGustKmh >= GUST_CROSS_KMH;
  const sfcStatus: WindCellStatus = sfcMps !== null ? 'valid' : (loading ? 'loading' : 'unavailable');
  const gustStatus: WindCellStatus = gstMps !== null ? 'valid' : (loading ? 'loading' : 'unavailable');
  const sfcFlowDeg = flowRotation(sfcDeg, sfcMps);
  return {
    sfcFlowDeg, sfcStatus, sfcText: formatSpd(sfcMps, units),
    sfcSwatch: swatch(sfcMps, sfcHazard), sfcHazard,
    gustStatus, gustText: formatGst(gstMps, units),
    gustSwatch: gustHazard && gstMps !== null ? HAZARD_SWATCH : gustSwatch(gstMps, values.launchGustKmh, GUST_CROSS_KMH),
    gustHazard, gustCaution,
    windAlert, sfcMps, sfcFromDeg: sfcDeg, gustMps: gstMps, gustWindowText: gstWin
  };
}

/** Builds the day-wind ribbon's sky strip, surface/gust rows, and wave splines independent of the active playhead hour. */
export function buildPointWindRibbonSeries(
  input: PointWindSeriesInput,
  geometry: { readonly plotWidth?: number; readonly plotHeight?: number } = {}
): PointWindRibbonSeriesModel | null {
  const { build, series, dayKey, timeZone, windHeight, reference, units, loading = false } = input;
  if (!build || !dayKey) return null;
  const day = input.point ? siteDay(dayKey, timeZone, input.point) : null;
  const scheduled = selectDayFrames(build, dayKey, timeZone, day);
  if (!scheduled.length) return null;

  const plotWidth = geometry.plotWidth ?? 460, plotHeight = geometry.plotHeight ?? 30;
  const surfaceMode = windHeight === 'surface';
  const byId = new Map((series?.frames ?? []).map(f => [f.id, f]));
  const siteObj = input.site ?? {};
  const unitLabel = windSpeedUnitLabel(units), levelWord = levelTitle(windHeight, reference, units);
  const minuteLabels = scheduled.some(item => item.local.minute !== 0);
  const thinHours = scheduled.length > (minuteLabels ? 8 : 12);
  const { groundM, valuesFor } = seriesWinds(build, input);
  const gustWindows: string[] = [];

  const cells: PointWindCell[] = scheduled.map((item, idx) => {
    const stepMs = frameStepMs(build.manifest, item.frame), weight = Math.max(1, Math.round(stepMs / HOUR_MS));
    const hourLabel = item.local.minute === 0 ? pad2(item.local.hour) : `${pad2(item.local.hour)}:${pad2(item.local.minute)}`;
    const showHourLabel = !thinHours || idx % 2 === 0;
    const night = day ? !day.daylight(item.validMs) : (item.local.hour < 6 || item.local.hour >= 20);
    const loaded = byId.get(item.frame.id);

    if (!loaded) {
      const st: WindCellStatus = loading ? 'loading' : 'unavailable';
      return {
        id: item.frame.id, validMs: item.validMs, stepMs, weight, hourLabel, showHourLabel, night, selected: false, sky: 'unknown', weather: 'Weather unavailable',
        sfcFlowDeg: null, sfcStatus: st, sfcText: '–', sfcSwatch: null, sfcHazard: false,
        gustStatus: st, gustText: '–', gustSwatch: null, gustHazard: false,
        skyFlowDeg: null, skyStatus: st, skyText: '–', skySwatch: null, skyLee: false, skyHazard: false,
        windAlert: '',
        sfcMps: null, sfcFromDeg: null, gustMps: null, gustWindowText: null, skyMps: null, skyFromDeg: null
      };
    }

    const values = valuesFor(loaded);
    const surface = surfaceReadout(values, siteObj, units, loading);
    const gstWin = surface.gustWindowText;
    if (gstWin && !gustWindows.includes(gstWin)) gustWindows.push(gstWin);

    let skyStatus: WindCellStatus = 'unavailable', skyMps: number | null = null, skyDeg: number | null = null, skyLee = false;
    if (!surfaceMode) {
      const upper = resolveUpperWind(loaded, values, groundM, windHeight, reference, loading);
      skyStatus = upper.status;
      skyMps = upper.status === 'valid' ? upper.mps : null;
      skyDeg = upper.fromDeg;
      skyLee = reference === 'agl' && windHeight === ALOFT_M && skyMps !== null && skyDeg !== null && leeSide(siteObj, { mps: skyMps, fromDeg: skyDeg });
    }

    const skyHazard = skyLee || (skyMps !== null && skyMps * KPH_PER_MPS >= STAR_RATING_PARAMETERS.extremeAloftKmh);
    const sky = pointSky(loaded, values.stars, build);
    return {
      id: item.frame.id, validMs: item.validMs, stepMs, weight, hourLabel, showHourLabel, night, selected: false, sky, weather: SKY_LABELS[sky],
      ...surface,
      skyFlowDeg: skyStatus === 'valid' ? flowRotation(skyDeg, skyMps) : null,
      skyStatus, skyText: skyStatus === 'valid' ? formatSpd(skyMps, units) : '–',
      skySwatch: swatch(skyMps, skyHazard), skyLee, skyHazard,
      skyMps, skyFromDeg: skyDeg
    };
  });

  const wave = buildDualWave(cells.map(c => ({
    validMs: c.validMs, stepMs: c.stepMs, weight: c.weight,
    hi: surfaceMode ? c.gustMps : c.skyMps, lo: c.sfcMps,
    hiHaz: surfaceMode ? c.gustHazard : c.skyHazard,
    hiCaution: surfaceMode ? Boolean(c.gustCaution) : false,
    loHaz: c.sfcHazard
  })), plotWidth, plotHeight);
  // One minimum-width column per shortest interval, including days with mixed cadence.
  const weights = cells.map(cell => cell.weight);
  const columns = weights.reduce((sum, w) => sum + w, 0) / Math.min(...weights);

  return {
    surfaceMode, thinHours, minuteLabels, levelWord, unitLabel,
    defaultGustWindow: gustWindows.length ? gustWindows.join(' / ') : null,
    skyTitle: windHeight === 'lift' ? 'Top of lift' : levelWord,
    cells, columns, ...wave, groundM, plotWidth, plotHeight
  };
}

/** Projects playhead and active-hour labels onto a memoized `PointWindRibbonSeriesModel`. */
export function resolvePointWindRibbonView(
  seriesModel: PointWindRibbonSeriesModel | null,
  options: {
    readonly selectedFrameId?: string | null;
    readonly selectedMs: number | null;
  }
): PointWindRibbonModel | null {
  if (!seriesModel) return null;
  const { cells, plotHeight, surfaceMode, thinHours, levelWord, unitLabel, defaultGustWindow, centers, scaleTop, baselineY } = seriesModel;
  const selectedIndex = matchFrameIndex(cells, options.selectedFrameId, options.selectedMs);

  const nextCells = cells.map((cell, idx) => {
    const selected = idx === selectedIndex;
    const showHourLabel = !thinHours || selected || (idx % 2 === 0 && (selectedIndex < 0 || selectedIndex % 2 === 0 || Math.abs(idx - selectedIndex) > 1));
    return cell.selected === selected && cell.showHourLabel === showHourLabel ? cell : { ...cell, selected, showHourLabel };
  });

  const sel = selectedIndex >= 0 ? nextCells[selectedIndex] : undefined;
  const gustWin = sel?.gustWindowText ?? defaultGustWindow;
  const metaRestLabel = gustWin ? `${unitLabel} · ${gustWin}` : unitLabel;
  const metaLabel = !surfaceMode ? `${levelWord} · ${metaRestLabel}` : metaRestLabel;
  const afterEnd = options.selectedMs !== null && nextCells.length > 0 && options.selectedMs > nextCells.at(-1)!.validMs;
  const sliderNow = selectedIndex >= 0 ? selectedIndex : (afterEnd ? Math.max(0, nextCells.length - 1) : 0);
  const selMps = sel ? (surfaceMode ? sel.sfcMps : (sel.skyMps ?? sel.sfcMps)) : null;
  const playhead = selectedIndex >= 0 ? { x: centers[selectedIndex]!, y: selMps !== null ? yAtMps(selMps, scaleTop, baselineY, plotHeight) : null } : null;
  return {
    ...seriesModel, cells: nextCells, metaRestLabel, metaLabel, selectedIndex, afterEnd, sliderNow, playhead
  };
}

/** Builds the day's zero-height surface wind + gust horizon splines behind `PointCard`, independent of playhead hour. */
export function buildAmbientHorizonSeries(input: {
  readonly series: PointSeries | null | undefined;
  readonly build: PinnedBuild | null | undefined;
  readonly dayKey: string;
  readonly timeZone: string;
  readonly point?: GeoPoint | null;
  readonly elevationM?: number | null;
  readonly site?: { readonly altitude?: number; readonly wind?: number; readonly windEstimated?: boolean } | null;
}): AmbientHorizonSeries | null {
  const { series, build, dayKey, timeZone, point, site } = input;
  if (!build || !series?.frames.length || !dayKey) return null;
  const chosen = selectDayFrames(build, dayKey, timeZone, point ? siteDay(dayKey, timeZone, point) : null);
  if (!chosen.length) return null;

  const byId = new Map(series.frames.map(f => [f.id, f]));
  const siteObj = site ?? {};
  const { valuesFor } = seriesWinds(build, input);
  const width = 340, height = 40;
  const raw = chosen.map(item => {
    const stepMs = frameStepMs(build.manifest, item.frame), weight = Math.max(1, Math.round(stepMs / HOUR_MS));
    const loaded = byId.get(item.frame.id);
    if (!loaded) return { id: item.frame.id, validMs: item.validMs, stepMs, weight, hi: null, lo: null, hiHaz: false, hiCaution: false, loHaz: false };
    const values = valuesFor(loaded);
    const lo = values.windMps, hi = values.gustMps;
    const { sfcHazard: loHaz, gustHazard: hiHaz } = surfaceHazards(lo, values.windFromDeg, hi, values.launchGustKmh, leeSide(siteObj, values.aloft), siteObj);
    const hiCaution = !hiHaz && values.launchGustKmh != null && values.launchGustKmh >= GUST_CROSS_KMH;
    return { id: item.frame.id, validMs: item.validMs, stepMs, weight, hi, lo, hiHaz, hiCaution, loHaz };
  });
  if (!raw.some(r => r.lo !== null)) return null;
  const wave = buildDualWave(raw, width, height);
  if (!wave.loSegments.length) return null;
  return {
    width, height, sfcSegments: wave.loSegments, gustSegments: wave.hiSegments,
    sfcStops: wave.loStops, gustStops: wave.hiStops,
    points: raw.map((r, i) => ({ id: r.id, validMs: r.validMs, x: wave.centers[i]!, y: r.lo !== null ? yAtMps(r.lo, wave.scaleTop, wave.baselineY, height) : null }))
  };
}

/** Playhead dot lookup for `PointCard`'s ambient horizon curve during Clock scrubbing. */
export function resolveAmbientPlayhead(
  series: AmbientHorizonSeries | null,
  selectedFrameId: string | null | undefined,
  selectedMs: number | null
): { readonly x: number; readonly y: number } | null {
  if (!series?.points.length) return null;
  const pt = series.points[matchFrameIndex(series.points, selectedFrameId, selectedMs)];
  return pt && pt.y !== null ? { x: pt.x, y: pt.y } : null;
}
