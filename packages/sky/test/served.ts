/** Turns a day recorded by the old charts (`SiteForecast` in @av/windgram) into `Hour[]`, for tests only. */
import type { Hour, Level, Storm } from '../src/hour.ts';
import { clamp, isNum } from '../src/math.ts';

type N = number | null | undefined;
export interface Served {
  readonly model: string;
  readonly site: { readonly latitude: number; readonly longitude: number; readonly timeZone: string };
  readonly semantics: { readonly capeFactor?: number };
  readonly hours: readonly ServedHour[];
}
export interface ServedHour {
  readonly validAt: string;
  readonly unsampled?: boolean;
  readonly outlook?: boolean;
  readonly modelTerrainM: N;
  readonly surfacePressureHpa?: N;
  readonly mapLift: { readonly mslM: N };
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
  readonly overdeveloped?: boolean | null;
  readonly cloudCapped?: boolean | null;
  readonly stormLevel?: N;
}

/** Best updraft of the Lenschow profile per m/s of thermal velocity, and the glider's own sink (packages/soaring/src/parameters.ts). */
const BEST = 4 * Math.cbrt(0.3125) * 0.75;
const SINK = 1.2;
const num = (v: N): number | null => (isNum(v) ? v : null);
const share = (v: N): number | null => (isNum(v) ? clamp(v / 100) : null);
const least = (...v: N[]): number | null => {
  const k = v.filter(isNum);
  return k.length ? Math.min(...k) : null;
};

/** Vertical wind in m/s from pressure change, by the hydrostatic rule. */
const rise = (omega: N, t: N, p: N): number | null =>
  isNum(omega) && isNum(t) && isNum(p) && p > 0 ? (-omega * 287.05 * (t + 273.15)) / (p * 100 * 9.80665) : null;

/** Height of a pressure, on a log scale through the levels. */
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

export function readServedHour(h: ServedHour, hourOfDay: number, capeFactor = 1): Hour | null {
  if (h.unsampled || !isNum(h.modelTerrainM)) return null;
  const ground = h.modelTerrainM;
  const s = h.surface;
  const star = num(h.thermalVelocityMps);
  const levels: Level[] = [];
  for (const l of h.levels)
    if (isNum(l.heightM) && l.heightM >= ground - 5)
      levels.push({
        z: l.heightM,
        temp: num(l.temperatureC),
        dew: num(l.dewPointC),
        u: num(l.uWindMps),
        v: num(l.vWindMps),
        up: rise(l.omegaPaS, l.temperatureC, l.pressureHpa)
      });
  levels.sort((a, b) => a.z - b.z);
  const lcl = least(h.effectiveCloudLimitM, h.surfaceLclM, h.overdeveloped ? h.mixedLayerLclM : null);
  const dry = num(h.mapLift.mslM) ?? num(h.nativeUsableLiftTopM);
  const high = num(h.thermalTopM);
  const mixing = star !== null && star > 0;
  const cloudy =
    mixing &&
    lcl !== null &&
    (h.overdeveloped === true || h.cloudCapped === true || Math.max(high ?? -1e9, dry ?? -1e9) >= lcl - 25);
  const top = dry === null ? null : cloudy && lcl !== null && lcl > ground ? Math.min(dry, lcl) : dry;
  const k = h.cloudBandTops;
  const scale = k?.ofSurface ? num(h.surfacePressureHpa) : 1;
  return {
    at: Date.parse(h.validAt),
    hour: hourOfDay,
    span: 1,
    outlook: h.outlook === true,
    ground,
    pressure: num(h.surfacePressureHpa),
    temp: num(s.temperatureC),
    dew: num(s.dewPointC),
    u: num(s.windU),
    v: num(s.windV),
    gust: num(s.windGustMps),
    rain: num(
      s.precipitationMmHr
    ) /* the site sends no storm level when there is no storm; without storm energy it could not have checked */,
    storm: isNum(h.stormLevel) ? (clamp(Math.round(h.stormLevel), 0, 3) as Storm) : isNum(s.capeJkg) ? 0 : null,
    risks: null,
    cape: isNum(s.capeJkg) ? s.capeJkg * capeFactor : null,
    sight: num(s.visibilityM),
    cover: {
      all: share(s.cloudCoverTotalPercent),
      low: share(s.cloudCoverLowPercent),
      mid: share(s.cloudCoverMidPercent),
      high: share(s.cloudCoverHighPercent)
    },
    bands: {
      low: (k && scale ? heightOf(k.lowTop * scale, h.levels) : null) ?? ground + 2000,
      mid: (k && scale ? heightOf(k.midTop * scale, h.levels) : null) ?? ground + 6000
    },
    lift: {
      top,
      climb: star === null ? null : Math.max(0, star * BEST - SINK),
      base: lcl !== null && lcl > ground ? lcl : null,
      cloudTop:
        cloudy && lcl !== null
          ? Math.max(high ?? lcl, isNum(h.cuPotentialM) && h.cuPotentialM > 0 ? lcl + h.cuPotentialM : lcl)
          : null,
      clouds: star === null ? null : !cloudy ? 'none' : h.overdeveloped ? 'spread' : 'cumulus'
    },
    levels
  };
}

/** One local day of a served forecast, hours in order. Hours the site has not loaded are left out. */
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
/** The local dates a forecast covers. */
export function servedDates(forecast: Served): string[] {
  const local = new Intl.DateTimeFormat('en-CA', {
    timeZone: forecast.site.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return [...new Set(forecast.hours.map(h => local.format(new Date(h.validAt))))];
}
