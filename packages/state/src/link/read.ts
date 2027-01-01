/** The view and the settings in a link. Values that are missing or not valid are null, and the setting of the pilot is kept. */
import { windHeight, XC_POLARS_LIST, type WindHeight, type XcPolar } from '@av/feed';
import {
  decodeLine,
  isWithin,
  kmh,
  LIMIT_RANGES,
  METRIC,
  ROUTE_SPEEDS,
  validPosition,
  xy,
  type LatLon,
  type Pos,
  type ValueRange,
  type Wing
} from '@av/pilot';
import { clamp } from '@av/air/math';
import { readSchedule } from '@av/versions/schedule';
import { GLIDE_DEFAULT_POLAR, parseGlidePolar } from '@av/versions';
import { themeFrom, windUnit, xcPolar, xcShape, xcWindow } from '../choices.ts';
import type { Theme } from '../design.ts';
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
  type Span,
  type XcState
} from '../state.ts';
import { layerFrom, OVERLAY_NAMES, pageFrom, windStyleFrom } from './names.ts';
import { scaleOfZoom } from './zoom.ts';

/** Zoom for a link that has a position but no zoom. */
const PLAIN_ZOOM = 9;

interface LinkedRoute {
  readonly controlled: 'include' | undefined;
  readonly points: readonly Pos[];
  readonly start: number | null;
  /** m/s. */
  readonly speed: number | null;
  readonly overGround: boolean;
  readonly schedule: ReturnType<typeof readSchedule<XcPolar>>;
  /** The arrival that the sender stated, epoch ms. */
  readonly arrival: number | null;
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
  readonly xc: Partial<Omit<XcState, 'start'>> | null;
  readonly theme: Theme | null;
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
  const pair = numbersOf(text, 2);
  return pair && validPosition(pair[0]!, pair[1]!);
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
function routeIn(query: URLSearchParams): LinkedRoute | null {
  const points = decodeLine(query.get('route') ?? '');
  if (!points) return null;
  const start = msIn(query.get('routeAt'));
  const rawSpeed = kmh(numberOf(query.get('routeSpeed')) ?? NaN);
  const speed = isWithin(rawSpeed, ROUTE_SPEEDS) ? rawSpeed : null;
  const overGround = query.get('routeMode') === 'ground';
  const schedule =
    speed !== null && start !== null
      ? readSchedule(query.get('routeSchedule'), start, points.length - 1, XC_POLARS_LIST)
      : null;
  return {
    points,
    start,
    speed,
    overGround,
    schedule,
    arrival: msIn(query.get('routeArrive')),
    controlled: query.get('routeControlled') === '1' ? 'include' : undefined
  };
}
function polarIn(query: URLSearchParams): LinkedGlide['polar'] {
  const [ratio, speed, startHeight, sink, goalHeight] = parseGlidePolar(query.get('glidePolar')) ?? GLIDE_DEFAULT_POLAR;
  return {
    wing: { ratio, speed: kmh(speed), sink },
    startHeight,
    goalHeight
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
function xcIn(q: URLSearchParams): Linked['xc'] {
  const shape = xcShape(q.get('xcShape'), undefined);
  const window = xcWindow(q.get('xcWin'), undefined);
  const polar = xcPolar(q.get('xcWing'), undefined);
  const h = q.get('xcHaz');
  const picked = {
    ...(shape && { shape }),
    ...(window && { window }),
    ...(polar && { polar }),
    ...((h === '0' || h === '1') && { hatches: h === '1' })
  };
  if (q.get('xc') !== '1') return Object.keys(picked).length ? picked : null;
  const { start: _, ...base } = NEW_XC;
  return { ...base, ...picked };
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
    unit: windUnit(query.get('limitUnit'), METRIC.wind)
  };
}

export function readLink(search: string): Linked {
  const query = new URLSearchParams(search);
  const camera = cameraIn(query);
  const route = routeIn(query);
  const height = heightIn(query);
  const ref = query.get('ref');
  const above = ref === 'agl' || ref === 'msl' ? ref === 'agl' : null;
  const page = pageFrom(query.get('view'), null);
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
    theme: query.get('sat') ? 'sat' : themeFrom(query.get('theme'), null),
    map: mapIn(query),
    height,
    above: height && 'metres' in height ? height.kind === 'ground' : above,
    limits: limitsIn(query),
    sent: msIn(query.get('sent')),
    toDriver: query.get('driver') === '1'
  };
}
