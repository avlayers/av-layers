/** The view and the settings in a link. Values that are missing or not valid are null, and the setting of the pilot is kept. */
import {
  windHeight,
  XC_POLARS_LIST,
  type WindHeight,
  type XcOptions,
  type XcPolar,
  type XcShape,
  type XcWindow
} from '@av/feed';
import {
  decodeLine,
  GLIDE_RANGES,
  isWithin,
  kmh,
  LIMIT_RANGES,
  METRIC,
  ROUTE_SPEEDS,
  UNITS,
  validPosition,
  WING_RANGES,
  xy,
  type LatLon,
  type Pos,
  type ValueRange,
  type Wing
} from '@av/pilot';
import { clamp } from '@av/sky/math';
import type { LandName } from '@av/tokens';
import { GLIDE_DEFAULT_POLAR } from '@av/versions';
import { placeName } from '../placename.ts';
import {
  NEW_MAP,
  NEW_XC,
  OVERLAYS,
  SPANS,
  type LaunchPage,
  type LayerId,
  type Overlay,
  type SenderLimits,
  type Span
} from '../state.ts';
import { landFrom, layerFrom, OVERLAY_NAMES, pageFrom, windStyleFrom } from './names.ts';
import { scaleOfZoom } from './zoom.ts';

/** Zoom for a link that has a position but no zoom. */
const PLAIN_ZOOM = 9;

interface LinkedRoute {
  readonly points: readonly Pos[];
  readonly start: number | null;
  /** m/s. */
  readonly speed: number | null;
  readonly overGround: boolean;
  readonly legSpeeds: readonly number[] | null;
  readonly launchDwellS: number;
  readonly polar: XcPolar | null;
}
interface LinkedGlide {
  readonly from: LatLon;
  readonly to: LatLon | null;
  readonly still: boolean;
  readonly polar: { readonly wing: Wing; readonly startHeight: number; readonly goalHeight: number };
}
export interface Linked {
  readonly camera: { readonly at: Pos; readonly k: number } | null;
  /** Epoch ms. */
  readonly at: number | null;
  readonly site: LatLon | null;
  /** A wing over the place, m above the sea. */
  readonly aloft: number | null;
  readonly name: string;
  readonly page: LaunchPage | null;
  readonly span: Span | null;
  readonly tall: boolean;
  /** Null for the best model, undefined if the link does not contain one. */
  readonly model: string | null | undefined;
  readonly route: LinkedRoute | null;
  readonly glide: LinkedGlide | null;
  readonly layer: LayerId | null;
  readonly xc: Partial<XcOptions> | null;
  readonly theme: LandName | null;
  readonly map: Readonly<Partial<Record<Overlay | 'flow' | 'marks', boolean>>>;
  readonly height: WindHeight | null;
  readonly above: boolean | null;
  /** The limits of the sender, and when it was sent, epoch ms. An address after a reload has only the limits. */
  readonly limits: SenderLimits | null;
  readonly sent: number | null;
  readonly toDriver: boolean;
}

const numberOf = (text: string | null): number | null => {
  const value = Number(text);
  return text?.trim() && Number.isFinite(value) ? value : null;
};
/** `count` numbers, separated by commas; null for any other text. */
const numbersOf = (text: string | null, count: number): readonly number[] | null => {
  const numbers = (text ?? '').split(',').map(numberOf);
  return numbers.length === count && numbers.every(value => value !== null) ? numbers : null;
};
/** Height of a wing, m above the sea. */
const FLYING: ValueRange = [0, 9000];
const heightOf = (text: string | null): number | null => {
  const metres = numberOf(text);
  return metres !== null && isWithin(metres, FLYING) ? metres : null;
};
const placeIn = (text: string | null): LatLon | null => {
  const [lat, lon] = numbersOf(text, 2) ?? [];
  if (lat === undefined || lon === undefined) return null;
  return validPosition(lat, lon);
};
/** Range of valid times, epoch ms. */
const FIRST_MS = Date.UTC(2020, 0);
const LAST_MS = Date.UTC(2100, 0);
const msIn = (text: string | null): number | null => {
  const ms = Date.parse(text ?? '');
  return ms >= FIRST_MS && ms < LAST_MS ? ms : null;
};

function cameraIn(query: URLSearchParams): Linked['camera'] {
  const at = validPosition(numberOf(query.get('lat')) ?? NaN, numberOf(query.get('lon')) ?? NaN);
  return at && { at: xy(at.lat, at.lon), k: scaleOfZoom(numberOf(query.get('z')) ?? PLAIN_ZOOM) };
}
function modelIn(query: URLSearchParams): Linked['model'] {
  const model = query.get('model') ?? '';
  if (model === 'auto') return null;
  return /^[a-z0-9-]{2,24}$/.test(model) ? model : undefined;
}
const ROUTE_LEG_KMH: ValueRange = [1.8, 150];
const MAX_DWELL_S = 43_200;
function legSpeedsIn(text: string | null, legs: number): readonly number[] | null {
  if (!text || legs < 1 || legs > 12) return null;
  const parts = numbersOf(text, legs);
  if (!parts || parts.some(v => !isWithin(v, ROUTE_LEG_KMH))) return null;
  return parts.map(kmh);
}
function routeIn(query: URLSearchParams): LinkedRoute | null {
  const points = decodeLine(query.get('route') ?? '');
  if (!points) return null;
  const start = msIn(query.get('routeAt'));
  const rawSpeed = kmh(numberOf(query.get('routeSpeed')) ?? NaN);
  const speed = isWithin(rawSpeed, ROUTE_SPEEDS) ? rawSpeed : null;
  const overGround = query.get('routeMode') === 'ground';
  const hasSchedule = overGround && speed !== null && start !== null;
  const legSpeeds = hasSchedule ? legSpeedsIn(query.get('routeLegs'), points.length - 1) : null;
  const rawDwell = hasSchedule && legSpeeds ? numberOf(query.get('routeDwell')) : null;
  const launchDwellS = rawDwell !== null && rawDwell > 0 && rawDwell <= MAX_DWELL_S ? Math.round(rawDwell) : 0;
  const polar =
    hasSchedule && legSpeeds ? (XC_POLARS_LIST.find((v): v is XcPolar => v === query.get('routePolar')) ?? null) : null;
  return { points, start, speed, overGround, legSpeeds, launchDwellS, polar };
}
function polarIn(query: URLSearchParams): LinkedGlide['polar'] {
  const numbers = numbersOf(query.get('glidePolar'), 5) ?? GLIDE_DEFAULT_POLAR;
  const [ratio, speed, startHeight, sink, goalHeight] = numbers as readonly [number, number, number, number, number];
  return {
    wing: {
      ratio: clamp(ratio, ...WING_RANGES.ratio),
      speed: clamp(kmh(speed), ...WING_RANGES.speed),
      sink: clamp(sink, ...WING_RANGES.sink)
    },
    startHeight: clamp(startHeight, ...GLIDE_RANGES.start),
    goalHeight: clamp(goalHeight, ...GLIDE_RANGES.goal)
  };
}
function glideIn(query: URLSearchParams): LinkedGlide | null {
  const from = placeIn(query.get('glide'));
  return (
    from && {
      from,
      to: placeIn(query.get('glideTo')),
      still: query.get('glideMode') === 'still',
      polar: polarIn(query)
    }
  );
}
/** A link to a view of the map that names no layer has the one of a new map. */
function layerIn(query: URLSearchParams, camera: Linked['camera']): LayerId | null {
  if (query.get('field') === '0') return 'call';
  if (query.get('ridge') === '1') return 'ridge';
  if (query.get('xc') === '1') return 'xc';
  const name = query.get('layer');
  return name === null && camera ? NEW_MAP.layer : layerFrom(name ?? '');
}
const XC_SHAPES: readonly XcShape[] = ['open', 'triangle'];
const XC_WINDOWS: readonly XcWindow[] = ['hour', 'day'];
function xcIn(query: URLSearchParams): Partial<XcOptions> | null {
  const shape = XC_SHAPES.find(v => v === query.get('xcShape'));
  const window = XC_WINDOWS.find(v => v === query.get('xcWin'));
  const polar = XC_POLARS_LIST.find((v): v is XcPolar => v === query.get('xcWing'));
  if (query.get('xc') === '1') {
    return { shape: shape ?? NEW_XC.shape, window: window ?? NEW_XC.window, polar: polar ?? NEW_XC.polar };
  }
  if (!shape && !window && !polar) return null;
  return { ...(shape ? { shape } : {}), ...(window ? { window } : {}), ...(polar ? { polar } : {}) };
}
function mapIn(query: URLSearchParams): Linked['map'] {
  const overlays = OVERLAYS.flatMap(id => {
    const flag = query.get(OVERLAY_NAMES[id]);
    return flag === '0' || flag === '1' ? [[id, flag === '1']] : [];
  });
  return { ...Object.fromEntries(overlays), ...windStyleFrom(query.get('wstyle')) };
}
function heightIn(query: URLSearchParams): WindHeight | null {
  const text = query.get('wheight');
  if (text === 'surface') return { kind: 'surface' };
  if (text === 'lift') return { kind: 'top' };
  const metres = numberOf(text);
  return metres === null ? null : windHeight(query.get('ref') === 'msl' ? 'sea' : 'ground', metres);
}
function limitsIn(query: URLSearchParams): SenderLimits | null {
  const numbers = numbersOf(query.get('limits'), 2);
  if (!numbers) return null;
  const [wind, gust] = numbers as [number, number];
  return {
    wind: clamp(kmh(wind), ...LIMIT_RANGES.wind),
    gust: clamp(kmh(gust), ...LIMIT_RANGES.gust),
    unit: UNITS.wind.find(unit => unit === query.get('limitUnit')) ?? METRIC.wind
  };
}

export function readLink(search: string): Linked {
  const query = new URLSearchParams(search);
  const camera = cameraIn(query);
  const route = routeIn(query);
  const height = heightIn(query);
  const ref = query.get('ref');
  const above = ref === 'agl' || ref === 'msl' ? ref === 'agl' : null;
  const page = pageFrom(query.get('view'));
  return {
    camera,
    at: msIn(query.get('t')),
    site: placeIn(query.get('site')),
    aloft: heightOf(query.get('aloft')),
    name: placeName(query.get('name') ?? ''),
    page,
    span: page && (SPANS.find(days => `${days}d` === query.get('span')) ?? null),
    tall: query.get('full') === '1',
    model: modelIn(query),
    route,
    glide: route ? null : glideIn(query),
    layer: layerIn(query, camera),
    xc: xcIn(query),
    theme: query.get('sat') ? 'sat' : landFrom(query.get('theme')),
    map: mapIn(query),
    height,
    above: height && 'metres' in height ? height.kind === 'ground' : above,
    limits: limitsIn(query),
    sent: msIn(query.get('sent')),
    toDriver: query.get('driver') === '1'
  };
}
