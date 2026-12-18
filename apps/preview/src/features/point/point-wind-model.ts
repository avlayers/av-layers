import {
  deriveTerrainM,
  frameStepMs,
  pointCardValues,
  sampleFrameWindAtMsl,
  siteDay,
  type GeoPoint,
  type PinnedBuild,
  type PointCardValues,
  type PointFrame,
  type PointSeries,
  type UnitSystem
} from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import {
  classifyParagliderWind,
  compassPoint,
  displayedGustSpeed,
  displayedWindSpeed,
  windSpeedUnitLabel
} from '@av/contracts/units';
import { ALOFT_M, GUST_OFF_KMH, leeSide, STRONG_MPS, tailWind } from '../sites/launch-fit';
import { localTimeFromMs } from '../timeline/day-scale';
import {
  compactWindHeight,
  windStopLabel,
  windStopsFor,
  windStopValue,
  type WindHeight,
  type WindReference
} from '../wind/wind-model';
import { cardHour, gustWindowLabel, roseFit } from './point-widgets';
import { HAZARD_SWATCH, windCurveColor, windSwatch, type Swatch } from './tier-colours';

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

interface WindRungOption {
  readonly height: WindHeight;
  readonly shortLabel: string;
  readonly ariaLabel: string;
  readonly active: boolean;
  readonly belowTerrain?: boolean;
}

export interface PointWindCell {
  readonly id: string;
  readonly validMs: number;
  readonly stepMs: number;
  readonly weight: number;
  readonly hourLabel: string;
  readonly showHourLabel: boolean;
  readonly night: boolean;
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
  readonly skyFlowDeg: number | null;
  readonly skyStatus: WindCellStatus;
  readonly skyText: string;
  readonly skySwatch: Swatch | null;
  readonly skyHazard: boolean;
  readonly ariaLabel: string;
  readonly sfcMps: number | null;
  readonly sfcFromDeg: number | null;
  readonly gustMps: number | null;
  readonly launchGustKmh: number | null;
  readonly gustWindowText: string | null;
  readonly skyMps: number | null;
  readonly skyFromDeg: number | null;
}

interface PointWindRibbonSeriesModel {
  readonly dayKey: string;
  readonly timeZone: string;
  readonly surfaceMode: boolean;
  readonly thinHours: boolean;
  readonly levelWord: string;
  readonly unitLabel: string;
  readonly defaultGustWindow: string | null;
  readonly skyTitle: string;
  readonly cells: readonly PointWindCell[];
  readonly centers: readonly number[];
  readonly scaleTop: number;
  readonly baselineY: number;
  readonly rungs: readonly WindRungOption[];
  readonly hiSegments: readonly SmoothWaveSegment[];
  readonly loSegments: readonly SmoothWaveSegment[];
  readonly hiStops: readonly GradientStop[];
  readonly loStops: readonly GradientStop[];
  readonly nightBands: readonly { readonly x: number; readonly width: number }[];
  readonly plotWidth: number;
  readonly plotHeight: number;
}

interface PointWindRibbonModel extends PointWindRibbonSeriesModel {
  readonly metaRestLabel: string;
  readonly metaLabel: string;
  readonly selectedIndex: number;
  readonly afterEnd: boolean;
  readonly sliderNow: number;
  readonly sliderText: string;
  readonly playhead: { readonly x: number; readonly y: number | null } | null;
}

interface AmbientHorizonSeries {
  readonly width: number;
  readonly height: number;
  readonly sfcSegments: readonly SmoothWaveSegment[];
  readonly gustSegments: readonly SmoothWaveSegment[];
  readonly sfcStops: readonly GradientStop[];
  readonly gustStops: readonly GradientStop[];
  readonly points: readonly { readonly id: string; readonly validMs: number; readonly stepMs: number; readonly x: number; readonly y: number | null }[];
}

interface PointWindSeriesInput {
  readonly series: PointSeries | null | undefined;
  readonly build: PinnedBuild | null | undefined;
  readonly dayKey: string;
  readonly timeZone: string;
  readonly point?: GeoPoint | null;
  readonly windHeight: WindHeight;
  readonly reference: WindReference;
  readonly units: UnitSystem;
  readonly loading?: boolean;
  readonly elevationM?: number | null;
  readonly site?: { readonly altitude?: number; readonly wind?: number; readonly windEstimated?: boolean } | null;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');
const formatSpd = (mps: number | null, units: UnitSystem): string => mps === null ? '–' : String(displayedWindSpeed(mps, units) ?? '–');
const formatGst = (mps: number | null, units: UnitSystem): string => mps === null ? '–' : String(displayedGustSpeed(mps, units) ?? '–');
const yAtMps = (mps: number, scaleTop: number, baselineY: number, plotHeight: number): number =>
  baselineY - (Math.min(scaleTop, Math.max(0, mps)) / scaleTop) * (plotHeight - 6);
const flowRotation = (fromDeg: number | null, mps: number | null): number | null =>
  fromDeg !== null && mps !== null && classifyParagliderWind(mps) !== 'calm' ? (fromDeg + 180) % 360 : null;
const levelTitle = (h: WindHeight, ref: WindReference, units: UnitSystem): string =>
  h === 'surface' ? 'SFC' : h === 'lift' ? 'TOL' : `${windStopLabel(h, units)} ${units === 'imperial' ? 'ft' : 'm'} ${ref.toUpperCase()}`;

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
  items: readonly { readonly validMs: number; readonly stepMs: number; readonly weight: number; readonly hi: number | null; readonly lo: number | null; readonly hiHaz: boolean; readonly loHaz: boolean }[],
  plotWidth: number,
  plotHeight: number
) {
  const totalWeight = items.reduce((s, c) => s + c.weight, 0);
  let cursor = 0, peakMps = MIN_SCALE_MPS;
  const spans: { left: number; width: number }[] = [];
  const centers = items.map(c => {
    const left = (cursor / totalWeight) * plotWidth, width = (c.weight / totalWeight) * plotWidth;
    cursor += c.weight;
    spans.push({ left, width });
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
  const stopAt = (i: number, val: number, haz: boolean): GradientStop => ({
    offsetPct: `${((centers[i]! / plotWidth) * 100).toFixed(1)}%`,
    color: windCurveColor(val, haz)
  });
  return {
    spans, centers, scaleTop, baselineY,
    hiSegments: buildSmoothSegments(hiPts, baselineY),
    loSegments: buildSmoothSegments(loPts, baselineY),
    hiStops: items.flatMap((c, i) => c.hi === null ? [] : [stopAt(i, c.hi, c.hiHaz)]),
    loStops: items.flatMap((c, i) => c.lo === null ? [] : [stopAt(i, c.lo, c.loHaz)])
  };
}

function resolveGroundAndAloft(
  frame: PointFrame,
  build: PinnedBuild,
  terrainElev: number | null,
  site: PointWindSeriesInput['site'],
  elevationM: number | null | undefined
) {
  const modelGround = frame.profile?.modelTerrainM ?? null;
  const groundM = terrainElev ?? deriveTerrainM(frame, build) ?? site?.altitude ?? elevationM ?? modelGround;
  const protrusion = groundM !== null && modelGround !== null && Number.isFinite(groundM) && Number.isFinite(modelGround) && groundM > modelGround
    ? groundM - modelGround : 0;
  const useCrest = Boolean(site?.wind && modelGround !== null && protrusion > 0);
  const w = useCrest ? sampleFrameWindAtMsl(frame, modelGround! + protrusion + ALOFT_M, modelGround) : null;
  return {
    groundM,
    cardAloft: useCrest ? { aloft: w ? { mps: w.mps, fromDeg: w.fromDeg ?? 0 } : null } : undefined
  };
}

function matchFrameIndex(
  items: readonly { readonly id: string; readonly validMs: number; readonly stepMs: number }[],
  selectedFrameId: string | null | undefined,
  selectedMs: number | null
): number {
  const byId = selectedFrameId ? items.findIndex(c => c.id === selectedFrameId) : -1;
  if (byId >= 0 || selectedMs === null || !Number.isFinite(selectedMs)) return byId;
  let bestDist = Infinity, bestIdx = -1;
  items.forEach((c, idx) => { const d = Math.abs(c.validMs - selectedMs); if (d < bestDist) { bestDist = d; bestIdx = idx; } });
  return bestIdx >= 0 && bestDist <= items[bestIdx]!.stepMs * 0.6 ? bestIdx : -1;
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
  return { tail, sfcHazard, gustHazard };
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

/** Picks 4 condensed vertical rungs (`TOL`, high numeric, low numeric, `SFC`) adapting to any active numeric `windHeight`. */
export function buildWindRungs(
  windHeight: WindHeight,
  reference: WindReference,
  units: UnitSystem,
  groundM: number | null
): readonly WindRungOption[] {
  const stops = windStopsFor(reference);
  let lowNum = 250, highNum = 750;
  if (reference === 'msl') {
    const base = groundM !== null && Number.isFinite(groundM) ? groundM : 0;
    const above = stops.filter(s => s > base);
    if (above.length >= 2) {
      lowNum = above.find(s => s >= base + 250) ?? above[0]!;
      highNum = above.find(s => s >= lowNum + 500) ?? above.at(-1)!;
      if (highNum === lowNum) lowNum = above[0]!;
    } else if (above.length === 1) {
      highNum = above[0]!;
      lowNum = stops[Math.max(0, stops.indexOf(highNum) - 1)]!;
    } else {
      lowNum = stops.at(-2)!;
      highNum = stops.at(-1)!;
    }
  }
  if (typeof windHeight === 'number' && windHeight !== lowNum && windHeight !== highNum) {
    if (Math.abs(windHeight - highNum) <= Math.abs(windHeight - lowNum)) highNum = windHeight;
    else lowNum = windHeight;
    if (lowNum > highNum) [lowNum, highNum] = [highNum, lowNum];
  }
  const unitText = units === 'imperial' ? 'ft' : 'm', refText = reference.toUpperCase();
  return (['lift', highNum, lowNum, 'surface'] as const).map((h): WindRungOption => {
    const below = reference === 'msl' && typeof h === 'number' && groundM !== null && Number.isFinite(groundM) && h <= groundM;
    const val = typeof h === 'number' ? windStopValue(h, units) : 0;
    return {
      height: h,
      shortLabel: typeof h === 'number' && val >= 10_000 ? `${Math.round(val / 1000)}k` : compactWindHeight(h, units),
      ariaLabel: h === 'lift' ? 'Wind at top of lift' : h === 'surface' ? 'Wind at the surface'
        : `Wind at ${windStopLabel(h, units)} ${unitText} ${refText}${below ? ', below terrain' : ''}`,
      active: windHeight === h,
      ...(below ? { belowTerrain: true } : {})
    };
  });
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
    const sampled = sampleFrameWindAtMsl(frame, windHeight, groundM);
    return sampled ? { status: 'valid', mps: sampled.mps, fromDeg: sampled.fromDeg } : { status: 'unavailable', mps: null, fromDeg: null };
  }
  if (modelGround === null || !Number.isFinite(modelGround)) return { status: 'unavailable', mps: null, fromDeg: null };
  const protrusion = groundM !== null && Number.isFinite(groundM) && groundM > modelGround ? groundM - modelGround : 0;
  const sampled = sampleFrameWindAtMsl(frame, modelGround + protrusion + windHeight, modelGround);
  return sampled ? { status: 'valid', mps: sampled.mps, fromDeg: sampled.fromDeg } : { status: 'unavailable', mps: null, fromDeg: null };
}

function formatAriaCell(
  ariaTime: string, surfaceMode: boolean, levelWord: string, unitLabel: string, units: UnitSystem, loading: boolean,
  sfcMps: number | null, sfcDeg: number | null, gstMps: number | null, gstWin: string | null, lee: boolean, tail: boolean,
  skyStatus: WindCellStatus, skyMps: number | null, skyDeg: number | null, skyLee: boolean
): string {
  const sfcDir = flowRotation(sfcDeg, sfcMps) !== null && sfcDeg !== null ? `${compassPoint(sfcDeg)} ` : '';
  const haz = lee ? ', lee' : tail ? ', tailwind' : '';
  const sfcPart = sfcMps === null
    ? (loading ? 'loading' : 'surface unavailable')
    : `${surfaceMode ? '' : 'surface '}${sfcDir}${formatSpd(sfcMps, units)} ${unitLabel}${gstMps !== null ? `, gusts ${formatGst(gstMps, units)} ${unitLabel}${gstWin ? ` (${gstWin})` : ''}` : ''}${haz}`;
  if (surfaceMode) return `${ariaTime}, ${sfcPart}`;
  const skyDir = flowRotation(skyDeg, skyMps) !== null && skyDeg !== null ? `${compassPoint(skyDeg)} ` : '';
  const skyPart = skyStatus === 'valid' && skyMps !== null ? `${levelWord} ${skyDir}${formatSpd(skyMps, units)} ${unitLabel}${skyLee ? ', lee' : ''}`
    : `${levelWord} ${skyStatus === 'no-lift' ? 'no usable lift' : skyStatus === 'below-terrain' ? 'below terrain' : skyStatus}`;
  return `${ariaTime}, ${skyPart}, ${sfcPart}`;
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
  const siteObj = { wind: input.site?.wind, windEstimated: input.site?.windEstimated };
  const unitLabel = windSpeedUnitLabel(units), levelWord = levelTitle(windHeight, reference, units);
  const thinHours = scheduled.length > 12 || (scheduled.length > 8 && scheduled.some(item => item.local.minute !== 0));
  const terrainElev = series?.siteTerrain?.status === 'valid' ? series.siteTerrain.elevationM : null;
  let repGroundM: number | null = terrainElev ?? input.site?.altitude ?? input.elevationM ?? null;
  const gustWindows: string[] = [];

  const cells: PointWindCell[] = scheduled.map((item, idx) => {
    const stepMs = frameStepMs(build.manifest, item.frame), weight = Math.max(1, Math.round(stepMs / 3_600_000));
    const hourLabel = item.local.minute === 0 ? pad2(item.local.hour) : `${pad2(item.local.hour)}:${pad2(item.local.minute)}`;
    const showHourLabel = !thinHours || idx % 2 === 0;
    const ariaTime = `${pad2(item.local.hour)}:${pad2(item.local.minute)}`;
    const night = day ? !day.daylight(item.validMs) : (item.local.hour < 6 || item.local.hour >= 20);
    const loaded = byId.get(item.frame.id);

    if (!loaded) {
      const st: WindCellStatus = loading ? 'loading' : 'unavailable';
      return {
        id: item.frame.id, validMs: item.validMs, stepMs, weight, hourLabel, showHourLabel, night, selected: false,
        sfcFlowDeg: null, sfcStatus: st, sfcText: '–', sfcSwatch: null, sfcHazard: false,
        gustStatus: st, gustText: '–', gustSwatch: null, gustHazard: false,
        skyFlowDeg: null, skyStatus: st, skyText: '–', skySwatch: null, skyHazard: false,
        ariaLabel: `${ariaTime}, ${st}`,
        sfcMps: null, sfcFromDeg: null, gustMps: null, launchGustKmh: null, gustWindowText: null, skyMps: null, skyFromDeg: null
      };
    }

    const { groundM, cardAloft } = resolveGroundAndAloft(loaded, build, terrainElev, input.site, input.elevationM);
    if (repGroundM === null && groundM !== null) repGroundM = groundM;
    const values = pointCardValues(loaded, build, cardAloft);

    const sfcMps = values.windMps, sfcDeg = values.windFromDeg;
    const gstMps = values.gustMps === null ? null : sfcMps === null ? values.gustMps : Math.max(values.gustMps, sfcMps);
    const gstWin = gstMps !== null ? gustWindowLabel(values.gustWindowH) : null;
    if (gstWin !== null && !gustWindows.includes(gstWin)) gustWindows.push(gstWin);

    const sfcFit = roseFit(values, siteObj);
    const { tail, sfcHazard, gustHazard } = surfaceHazards(sfcMps, sfcDeg, gstMps, values.launchGustKmh, sfcFit.lee, siteObj);
    const sfcStatus: WindCellStatus = sfcMps !== null ? 'valid' : (loading ? 'loading' : 'unavailable');
    const gustStatus: WindCellStatus = gstMps !== null ? 'valid' : (loading ? 'loading' : 'unavailable');
    const sfcFlowDeg = flowRotation(sfcDeg, sfcMps);

    let skyStatus: WindCellStatus = 'unavailable', skyMps: number | null = null, skyDeg: number | null = null, skyLee = false;
    if (!surfaceMode) {
      const upper = resolveUpperWind(loaded, values, groundM, windHeight, reference, loading);
      skyStatus = upper.status;
      skyMps = upper.status === 'valid' ? upper.mps : null;
      skyDeg = upper.fromDeg;
      skyLee = reference === 'agl' && windHeight === ALOFT_M && skyMps !== null && skyDeg !== null && leeSide(siteObj, { mps: skyMps, fromDeg: skyDeg });
    }

    return {
      id: item.frame.id, validMs: item.validMs, stepMs, weight, hourLabel, showHourLabel, night, selected: false,
      sfcFlowDeg, sfcStatus, sfcText: formatSpd(sfcMps, units),
      sfcSwatch: sfcStatus === 'valid' ? (sfcHazard ? HAZARD_SWATCH : windSwatch(sfcMps)) : null, sfcHazard,
      gustStatus, gustText: formatGst(gstMps, units),
      gustSwatch: gustStatus === 'valid' ? (gustHazard ? HAZARD_SWATCH : windSwatch(gstMps)) : null, gustHazard,
      skyFlowDeg: skyStatus === 'valid' ? flowRotation(skyDeg, skyMps) : null,
      skyStatus, skyText: skyStatus === 'valid' ? formatSpd(skyMps, units) : '–',
      skySwatch: skyStatus === 'valid' ? (skyLee ? HAZARD_SWATCH : windSwatch(skyMps)) : null, skyHazard: skyLee,
      ariaLabel: formatAriaCell(ariaTime, surfaceMode, levelWord, unitLabel, units, loading, sfcMps, sfcDeg, gstMps, gstWin, sfcFit.lee, tail, skyStatus, skyMps, skyDeg, skyLee),
      sfcMps, sfcFromDeg: sfcDeg, gustMps: gstMps, launchGustKmh: values.launchGustKmh, gustWindowText: gstWin, skyMps, skyFromDeg: skyDeg
    };
  });

  const wave = buildDualWave(cells.map(c => ({
    validMs: c.validMs, stepMs: c.stepMs, weight: c.weight,
    hi: surfaceMode ? (c.gustMps ?? c.sfcMps) : c.skyMps, lo: c.sfcMps,
    hiHaz: surfaceMode ? c.gustHazard : c.skyHazard, loHaz: c.sfcHazard
  })), plotWidth, plotHeight);

  const nightBands: { x: number; width: number }[] = [];
  cells.forEach((c, i) => {
    if (!c.night) return;
    const span = wave.spans[i]!, prev = nightBands.at(-1);
    if (prev && Math.abs(prev.x + prev.width - span.left) < 0.5) prev.width += span.width;
    else nightBands.push({ x: span.left, width: span.width });
  });

  return {
    dayKey, timeZone, surfaceMode, thinHours, levelWord, unitLabel,
    defaultGustWindow: gustWindows.length ? gustWindows.join(' / ') : null,
    skyTitle: windHeight === 'lift' ? 'Top of lift' : levelWord,
    cells, centers: wave.centers, scaleTop: wave.scaleTop, baselineY: wave.baselineY,
    rungs: buildWindRungs(windHeight, reference, units, repGroundM),
    hiSegments: wave.hiSegments, loSegments: wave.loSegments,
    hiStops: wave.hiStops, loStops: wave.loStops, nightBands, plotWidth, plotHeight
  };
}

/** O(1) playhead & active-cell projection onto a memoized `PointWindRibbonSeriesModel`. */
export function resolvePointWindRibbonView(
  seriesModel: PointWindRibbonSeriesModel | null,
  options: {
    readonly selectedFrameId?: string | null;
    readonly selectedMs: number | null;
    readonly activeCard?: PointCardValues | null;
    readonly site?: { readonly wind?: number; readonly windEstimated?: boolean } | null;
    readonly units: UnitSystem;
    readonly windHeight: WindHeight;
    readonly reference: WindReference;
  }
): PointWindRibbonModel | null {
  if (!seriesModel) return null;
  const { cells, plotWidth, plotHeight, surfaceMode, thinHours, levelWord, unitLabel, defaultGustWindow } = seriesModel;
  const selectedIndex = matchFrameIndex(cells, options.selectedFrameId, options.selectedMs);

  const siteObj = { wind: options.site?.wind, windEstimated: options.site?.windEstimated };
  const isCrest = options.reference === 'agl' && options.windHeight === ALOFT_M;
  let stopsDirty = false;

  const nextCells = cells.map((cell, idx) => {
    const selected = idx === selectedIndex;
    const showHourLabel = !thinHours || selected || (idx % 2 === 0 && (selectedIndex < 0 || selectedIndex % 2 === 0 || Math.abs(idx - selectedIndex) > 1));
    if (!selected || !options.activeCard || cell.sfcMps === null) {
      return cell.selected === selected && cell.showHourLabel === showHourLabel ? cell : { ...cell, selected, showHourLabel };
    }
    const activeFit = roseFit(options.activeCard, siteObj);
    const { tail, sfcHazard, gustHazard } = surfaceHazards(cell.sfcMps, cell.sfcFromDeg, cell.gustMps, cell.launchGustKmh, activeFit.lee, siteObj);
    const activeAloft = isCrest && options.activeCard.aloft ? options.activeCard.aloft : null;
    const skyMps = activeAloft ? activeAloft.mps : cell.skyMps;
    const skyFromDeg = activeAloft ? activeAloft.fromDeg : cell.skyFromDeg;
    const skyStatus = activeAloft ? 'valid' : cell.skyStatus;
    const skyLee = isCrest ? activeFit.lee : cell.skyHazard;
    if (sfcHazard === cell.sfcHazard && gustHazard === cell.gustHazard && skyMps === cell.skyMps && skyFromDeg === cell.skyFromDeg && skyLee === cell.skyHazard) {
      return { ...cell, selected: true, showHourLabel };
    }
    stopsDirty = true;
    const ariaTime = cell.hourLabel.includes(':') ? cell.hourLabel : `${cell.hourLabel}:00`;
    return {
      ...cell, selected: true, showHourLabel, sfcHazard, gustHazard,
      sfcSwatch: cell.sfcStatus === 'valid' ? (sfcHazard ? HAZARD_SWATCH : windSwatch(cell.sfcMps)) : null,
      gustSwatch: cell.gustStatus === 'valid' ? (gustHazard ? HAZARD_SWATCH : windSwatch(cell.gustMps)) : null,
      skyStatus, skyMps, skyFromDeg,
      skyFlowDeg: skyStatus === 'valid' ? flowRotation(skyFromDeg, skyMps) : null,
      skyText: skyStatus === 'valid' ? formatSpd(skyMps, options.units) : '–',
      skySwatch: skyStatus === 'valid' ? (skyLee ? HAZARD_SWATCH : windSwatch(skyMps)) : null,
      skyHazard: skyLee,
      ariaLabel: formatAriaCell(ariaTime, surfaceMode, levelWord, unitLabel, options.units, false, cell.sfcMps, cell.sfcFromDeg, cell.gustMps, cell.gustWindowText, activeFit.lee, tail, skyStatus, skyMps, skyFromDeg, skyLee)
    };
  });

  const wave = stopsDirty ? buildDualWave(nextCells.map(c => ({
    validMs: c.validMs, stepMs: c.stepMs, weight: c.weight,
    hi: surfaceMode ? (c.gustMps ?? c.sfcMps) : c.skyMps, lo: c.sfcMps,
    hiHaz: surfaceMode ? c.gustHazard : c.skyHazard, loHaz: c.sfcHazard
  })), plotWidth, plotHeight) : seriesModel;
  const sel = selectedIndex >= 0 ? nextCells[selectedIndex] : undefined;
  const gustWin = sel?.gustWindowText ?? defaultGustWindow;
  const metaRestLabel = [unitLabel, ...(gustWin ? [gustWin] : [])].join(' · ');
  const metaLabel = !surfaceMode ? `${levelWord} · ${metaRestLabel}` : metaRestLabel;
  const afterEnd = options.selectedMs !== null && nextCells.length > 0 && options.selectedMs > nextCells.at(-1)!.validMs;
  const sliderNow = selectedIndex >= 0 ? selectedIndex : (afterEnd ? Math.max(0, nextCells.length - 1) : 0);
  const sliderText = sel?.ariaLabel ?? (options.selectedMs !== null ? cardHour(options.selectedMs, seriesModel.timeZone) : '');
  const selMps = sel ? (surfaceMode ? sel.sfcMps : (sel.skyMps ?? sel.sfcMps)) : null;
  const playhead = selectedIndex >= 0 ? { x: wave.centers[selectedIndex]!, y: selMps !== null ? yAtMps(selMps, wave.scaleTop, wave.baselineY, plotHeight) : null } : null;
  return {
    ...seriesModel, cells: nextCells, scaleTop: wave.scaleTop, baselineY: wave.baselineY,
    hiSegments: wave.hiSegments, loSegments: wave.loSegments, hiStops: wave.hiStops, loStops: wave.loStops,
    metaRestLabel, metaLabel, selectedIndex, afterEnd, sliderNow, sliderText, playhead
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
  const siteObj = { wind: site?.wind, windEstimated: site?.windEstimated };
  const terrainElev = series.siteTerrain?.status === 'valid' ? series.siteTerrain.elevationM : null;
  const width = 340, height = 40;
  const raw = chosen.map(item => {
    const stepMs = frameStepMs(build.manifest, item.frame), weight = Math.max(1, Math.round(stepMs / 3_600_000));
    const loaded = byId.get(item.frame.id);
    if (!loaded) return { id: item.frame.id, validMs: item.validMs, stepMs, weight, hi: null, lo: null, hiHaz: false, loHaz: false };
    const { cardAloft } = resolveGroundAndAloft(loaded, build, terrainElev, site, input.elevationM);
    const values = pointCardValues(loaded, build, cardAloft);
    const lo = values.windMps, hi = values.gustMps ?? lo;
    const { sfcHazard: loHaz, gustHazard: hiHaz } = surfaceHazards(lo, values.windFromDeg, hi, values.launchGustKmh, roseFit(values, siteObj).lee, siteObj);
    return { id: item.frame.id, validMs: item.validMs, stepMs, weight, hi, lo, hiHaz, loHaz };
  });
  if (!raw.some(r => r.lo !== null)) return null;
  const wave = buildDualWave(raw, width, height);
  if (!wave.loSegments.length) return null;
  return {
    width, height, sfcSegments: wave.loSegments, gustSegments: wave.hiSegments,
    sfcStops: wave.loStops, gustStops: wave.hiStops,
    points: raw.map((r, i) => ({ id: r.id, validMs: r.validMs, stepMs: r.stepMs, x: wave.centers[i]!, y: r.lo !== null ? yAtMps(r.lo, wave.scaleTop, wave.baselineY, height) : null }))
  };
}

/** O(1) playhead dot lookup for `PointCard`'s ambient horizon curve during Clock scrubbing. */
export function resolveAmbientPlayhead(
  series: AmbientHorizonSeries | null,
  selectedFrameId: string | null | undefined,
  selectedMs: number | null
): { readonly x: number; readonly y: number } | null {
  if (!series?.points.length) return null;
  const pt = series.points[matchFrameIndex(series.points, selectedFrameId, selectedMs)];
  return pt && pt.y !== null ? { x: pt.x, y: pt.y } : null;
}
