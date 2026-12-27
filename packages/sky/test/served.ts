/** Converts a recorded day of v1 (`SiteForecast` in @av/windgram) to `Hour[]`, for tests only. */
import { shearedLift } from '@av/soaring';
import { mixedUpTo } from '../src/climb.ts';
import type { Hour, Level, Storm } from '../src/hour.ts';
import { clamp, isNum } from '../src/math.ts';

type N = number | null | undefined;
export interface Served {
  readonly model: string;
  readonly site: { readonly latitude: number; readonly longitude: number; readonly timeZone: string };
  readonly semantics: { readonly capeFactor?: number };
  readonly hours: readonly ServedHour[];
}
interface ServedHour {
  readonly validAt: string;
  readonly unsampled?: boolean;
  readonly outlook?: boolean;
  readonly modelTerrainM: N;
  readonly surfacePressureHpa?: N;
  readonly mapLift: { readonly mslM: N; readonly aglM?: N };
  readonly nativeUsableLiftTopM?: N;
  readonly surface: {
    readonly temperatureC: N;
    readonly dewPointC: N;
    readonly windU: N;
    readonly windV: N;
    readonly windGustMps: N;
    readonly precipitationMmHr: N;
    readonly capeJkg: N;
    readonly cloudCoverTotalPercent: N;
    readonly cloudCoverLowPercent: N;
    readonly cloudCoverMidPercent?: N;
    readonly cloudCoverHighPercent?: N;
    readonly visibilityM?: N;
  };
  readonly cloudBandTops?: { readonly lowTop: number; readonly midTop: number; readonly ofSurface?: boolean } | null;
  readonly levels: readonly {
    readonly pressureHpa: N;
    readonly heightM: N;
    readonly temperatureC: N;
    readonly dewPointC: N;
    readonly uWindMps: N;
    readonly vWindMps: N;
    readonly omegaPaS: N;
  }[];
  readonly thermalTopM: N;
  readonly thermalVelocityMps: N;
  readonly surfaceLclM: N;
  readonly mixedLayerLclM?: N;
  readonly effectiveCloudLimitM: N;
  readonly cuPotentialM?: N;
  readonly buoyancyShearRatio?: N;
  readonly overdeveloped?: boolean | null;
  readonly cloudCapped?: boolean | null;
  readonly stormLevel?: N;
}

/** Best updraft of the Lenschow profile per m/s of thermal velocity, and the sink rate of the glider (packages/soaring/src/parameters.ts). */
const BEST = 4 * Math.cbrt(0.3125) * 0.75;
const SINK = 1.2;
const num = (v: N): number | null => (isNum(v) ? v : null);
const share = (v: N): number | null => (isNum(v) ? clamp(v / 100) : null);
const min = (...v: N[]): number | null => {
  const k = v.filter(isNum);
  return k.length ? Math.min(...k) : null;
};

/** Vertical wind in m/s from the change in pressure, by the hydrostatic equation. */
const rise = (omega: N, t: N, p: N): number | null =>
  isNum(omega) && isNum(t) && isNum(p) && p > 0 ? (-omega * 287.05 * (t + 273.15)) / (p * 100 * 9.80665) : null;

/** Height of a pressure, interpolated between the levels on a logarithmic scale. */
function heightOf(p: number, levels: ServedHour['levels']): number | null {
  const k = levels.filter(l => isNum(l.pressureHpa) && isNum(l.heightM));
  if (k.length < 2) return null;
  let i = 1;
  while (i < k.length - 1 && k[i].pressureHpa! > p) i++;
  const a = k[i - 1];
  const b = k[i];
  return (
    a.heightM! + ((b.heightM! - a.heightM!) * Math.log(a.pressureHpa! / p)) / Math.log(a.pressureHpa! / b.pressureHpa!)
  );
}

function levelsOf({ levels }: ServedHour, ground: number): Level[] {
  const found = levels.flatMap((level): Level[] => {
    if (!isNum(level.heightM) || level.heightM < ground - 5) return [];
    return [
      {
        z: level.heightM,
        temp: num(level.temperatureC),
        dew: num(level.dewPointC),
        u: num(level.uWindMps),
        v: num(level.vWindMps),
        up: rise(level.omegaPaS, level.temperatureC, level.pressureHpa)
      }
    ];
  });
  return found.sort((a, b) => a.z - b.z);
}
/** Thermals reach the condensation level, or the forecast says so. */
const isCloudy = (h: ServedHour, base: number): boolean =>
  !!h.overdeveloped ||
  !!h.cloudCapped ||
  Math.max(num(h.thermalTopM) ?? -Infinity, usableTop(h) ?? -Infinity) >= base - 25;
const usableTop = (h: ServedHour): number | null => num(h.mapLift.mslM) ?? num(h.nativeUsableLiftTopM);
/** The mixed air, the top of its thermals, and whether the wind tears them, as far as they are known. */
function insideOf(h: ServedHour, ground: number, star: number, climb: number): Partial<Hour['lift']> {
  const top = usableTop(h);
  const foot = top === null || !isNum(h.mapLift.aglM) ? ground : top - h.mapLift.aglM;
  const mixed = top === null || star <= 0 ? null : mixedUpTo(top, foot, star);
  const thermals = star > 0 ? num(h.thermalTopM) : null;
  const ratio = num(h.buoyancyShearRatio);
  return {
    ...(mixed && { mixed }),
    ...(thermals !== null && { thermals }),
    ...(ratio !== null && { torn: shearedLift(climb, ratio, h.surface.precipitationMmHr) })
  };
}
/** Thermals and their clouds, with the cloud base of the forecast. */
function liftOf(h: ServedHour, ground: number): Hour['lift'] {
  const star = num(h.thermalVelocityMps);
  const top = usableTop(h);
  const lcl = min(h.effectiveCloudLimitM, h.surfaceLclM, h.overdeveloped ? h.mixedLayerLclM : null);
  const base = lcl !== null && lcl > ground ? lcl : null;
  if (star === null) return { top, climb: null, base, cloudTop: null, clouds: null };
  const climb = Math.max(0, star * BEST - SINK);
  const inside = insideOf(h, ground, star, climb);
  if (star <= 0 || lcl === null || !isCloudy(h, lcl))
    return { top, climb, base, cloudTop: null, clouds: 'none', ...inside };
  const depth = isNum(h.cuPotentialM) ? Math.max(0, h.cuPotentialM) : 0;
  return {
    top: top === null || base === null ? top : Math.min(top, base),
    climb,
    base,
    cloudTop: Math.max(num(h.thermalTopM) ?? lcl, lcl + depth),
    clouds: h.overdeveloped ? 'spread' : 'cumulus',
    ...inside
  };
}
/** The forecast has no storm level without a storm, and none if it has no storm energy to check. */
function stormOf({ stormLevel, surface }: ServedHour): Storm | null {
  if (isNum(stormLevel)) return clamp(Math.round(stormLevel), 0, 3) as Storm;
  return isNum(surface.capeJkg) ? 0 : null;
}
function bandsOf({ cloudBandTops, surfacePressureHpa, levels }: ServedHour, ground: number): Hour['bands'] {
  const scale = cloudBandTops?.ofSurface ? num(surfacePressureHpa) : 1;
  const top = (pressure: number | undefined) => (pressure && scale ? heightOf(pressure * scale, levels) : null);
  return { low: top(cloudBandTops?.lowTop) ?? ground + 2000, mid: top(cloudBandTops?.midTop) ?? ground + 6000 };
}
export function readServedHour(h: ServedHour, hourOfDay: number, capeFactor = 1): Hour | null {
  if (h.unsampled || !isNum(h.modelTerrainM)) return null;
  const ground = h.modelTerrainM;
  const s = h.surface;
  return {
    at: Date.parse(h.validAt),
    hour: hourOfDay,
    validAt: Date.parse(h.validAt),
    rough: h.outlook ? 'outlook' : null,
    ground,
    pressure: num(h.surfacePressureHpa),
    temp: num(s.temperatureC),
    dew: num(s.dewPointC),
    u: num(s.windU),
    v: num(s.windV),
    gust: num(s.windGustMps),
    rain: num(s.precipitationMmHr),
    storm: stormOf(h),
    risks: null,
    cape: isNum(s.capeJkg) ? s.capeJkg * capeFactor : null,
    stars: null,
    sight: num(s.visibilityM),
    cover: {
      all: share(s.cloudCoverTotalPercent),
      low: share(s.cloudCoverLowPercent),
      mid: share(s.cloudCoverMidPercent),
      high: share(s.cloudCoverHighPercent)
    },
    bands: bandsOf(h, ground),
    lift: liftOf(h, ground),
    levels: levelsOf(h, ground)
  };
}

/** One local day of a forecast, with its hours in order. Hours that have not loaded are left out. */
export function readServed(forecast: Served, date: string): Hour[] {
  const local = new Intl.DateTimeFormat('en-CA', {
    timeZone: forecast.site.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
  const out: Hour[] = [];
  for (const h of forecast.hours) {
    const part = Object.fromEntries(local.formatToParts(new Date(h.validAt)).map(p => [p.type, p.value]));
    if (`${part.year}-${part.month}-${part.day}` !== date) continue;
    const hour = readServedHour(h, +part.hour + +part.minute / 60, forecast.semantics.capeFactor ?? 1);
    if (hour) out.push(hour);
  }
  return out.sort((a, b) => a.at - b.at);
}
