/** The view and the settings in a link. Values that are missing or not valid are null, and the setting of the pilot is kept. */
import { windHeight, type WindHeight } from '@av/feed';
import {
  decodeLine,
  GLIDE_RANGES,
  isWithin,
  kmh,
  LIMIT_RANGES,
  PILOT_IDS,
  ROUTE_SPEEDS,
  WING_RANGES,
  xy,
  type LatLon,
  type Limits,
  type PilotId,
  type Pos,
  type Wing
} from '@av/pilot';
import { clamp } from '@av/sky/math';
import { OVERLAYS, type LaunchPage, type LayerId, type Overlay, type Theme } from '../state.ts';
import { layerCalled, OVERLAY_NAMES, pageCalled, themeCalled, windStyleCalled } from './names.ts';
import { scaleOfZoom } from './zoom.ts';

/** Zoom for a link that has a position but no zoom. */
const PLAIN_ZOOM = 9;
/** Longest name of a place, characters. */
const LONGEST = 60;
const MOST_LAT = 85;

interface LinkedRoute {
  readonly points: readonly Pos[];
  readonly start: number | null;
  /** m/s. */
  readonly speed: number | null;
  readonly overGround: boolean;
}
interface LinkedGlide {
  readonly from: LatLon;
  readonly to: LatLon | null;
  readonly still: boolean;
  readonly polar: { readonly wing: Wing; readonly startHeight: number; readonly goalHeight: number } | null;
}
export interface Linked {
  readonly camera: { readonly at: Pos; readonly k: number } | null;
  /** Epoch ms. */
  readonly at: number | null;
  readonly site: LatLon | null;
  readonly name: string;
  readonly page: LaunchPage | null;
  readonly tall: boolean;
  readonly model: string | null;
  readonly route: LinkedRoute | null;
  readonly glide: LinkedGlide | null;
  readonly layer: LayerId | null;
  readonly theme: Theme | null;
  readonly map: Readonly<Partial<Record<Overlay | 'flow' | 'marks', boolean>>>;
  readonly height: WindHeight | null;
  /** The limits and the pilot type of the sender, and when it was sent, epoch ms. */
  readonly limits: Limits | null;
  readonly pilot: PilotId | null;
  readonly sent: number | null;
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
const placeOf = (text: string | null): LatLon | null => {
  const [lat, lon] = numbersOf(text, 2) ?? [];
  if (lat === undefined || lon === undefined) return null;
  return Math.abs(lat) <= MOST_LAT && Math.abs(lon) <= 180 ? { lat, lon } : null;
};
/** Range of valid times, epoch ms. */
const FIRST_MS = Date.UTC(2020, 0);
const LAST_MS = Date.UTC(2100, 0);
const momentOf = (text: string | null): number | null => {
  const ms = Date.parse(text ?? '');
  return ms >= FIRST_MS && ms < LAST_MS ? ms : null;
};

function cameraIn(query: URLSearchParams): Linked['camera'] {
  const lat = numberOf(query.get('lat'));
  const lon = numberOf(query.get('lon'));
  if (lat === null || lon === null || Math.abs(lat) > MOST_LAT) return null;
  return { at: xy(lat, lon), k: scaleOfZoom(numberOf(query.get('z')) ?? PLAIN_ZOOM) };
}
function modelIn(query: URLSearchParams): string | null {
  const model = query.get('model') ?? '';
  return model !== 'auto' && /^[a-z0-9-]{2,24}$/.test(model) ? model : null;
}
function routeIn(query: URLSearchParams): LinkedRoute | null {
  const points = decodeLine(query.get('route') ?? '');
  const speed = kmh(numberOf(query.get('routeSpeed')) ?? NaN);
  return (
    points && {
      points,
      start: momentOf(query.get('routeAt')),
      speed: isWithin(speed, ROUTE_SPEEDS) ? speed : null,
      overGround: query.get('routeMode') === 'ground'
    }
  );
}
function polarIn(query: URLSearchParams): LinkedGlide['polar'] {
  const numbers = numbersOf(query.get('glidePolar'), 5);
  if (!numbers) return null;
  const [ratio, speed, startHeight, sink, goalHeight] = numbers as [number, number, number, number, number];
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
  const from = placeOf(query.get('glide'));
  return (
    from && {
      from,
      to: placeOf(query.get('glideTo')),
      still: query.get('glideMode') === 'still',
      polar: polarIn(query)
    }
  );
}
function layerIn(query: URLSearchParams): LayerId | null {
  if (query.get('field') === '0') return 'call';
  if (query.get('ridge') === '1') return 'ridge';
  return layerCalled(query.get('layer'));
}
function mapIn(query: URLSearchParams): Linked['map'] {
  const overlays = OVERLAYS.flatMap(id => {
    const flag = query.get(OVERLAY_NAMES[id]);
    return flag === '0' || flag === '1' ? [[id, flag === '1']] : [];
  });
  return { ...Object.fromEntries(overlays), ...windStyleCalled(query.get('wstyle')) };
}
function heightIn(query: URLSearchParams): WindHeight | null {
  const text = query.get('wheight');
  if (text === 'surface') return { kind: 'launch' };
  if (text === 'lift') return { kind: 'top' };
  const metres = numberOf(text);
  return metres === null ? null : windHeight(query.get('ref') === 'msl' ? 'sea' : 'ground', metres);
}
function limitsIn(query: URLSearchParams): Limits | null {
  const numbers = numbersOf(query.get('limits'), 5);
  if (!numbers) return null;
  const [wind, gust, land, climb, gap] = numbers as [number, number, number, number, number];
  return {
    wind: clamp(kmh(wind), ...LIMIT_RANGES.wind),
    gust: clamp(kmh(gust), ...LIMIT_RANGES.gust),
    land: clamp(kmh(land), ...LIMIT_RANGES.land),
    climb: clamp(climb, ...LIMIT_RANGES.climb),
    gap: clamp(gap, ...LIMIT_RANGES.gap)
  };
}
const pilotIn = (query: URLSearchParams): PilotId | null => PILOT_IDS.find(id => id === query.get('by')) ?? null;

export function readLink(search: string): Linked {
  const query = new URLSearchParams(search);
  const route = routeIn(query);
  return {
    camera: cameraIn(query),
    at: momentOf(query.get('t')),
    site: placeOf(query.get('site')),
    name: (query.get('name') ?? '').slice(0, LONGEST),
    page: pageCalled(query.get('page'), query.get('view')),
    tall: query.get('full') === '1',
    model: modelIn(query),
    route,
    glide: route ? null : glideIn(query),
    layer: layerIn(query),
    theme: query.get('sat') ? 'sat' : themeCalled(query.get('theme')),
    map: mapIn(query),
    height: heightIn(query),
    limits: limitsIn(query),
    pilot: pilotIn(query),
    sent: momentOf(query.get('sent'))
  };
}
