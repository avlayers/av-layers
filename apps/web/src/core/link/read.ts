/** What a link asks for. Whatever is missing or makes no sense is null, and stays as the pilot has it. */
import type { WindHeight } from '@av/feed';
import { decodeLine, kmh, PILOTS, xy, type LatLon, type Limits, type PilotId, type Pos, type Wing } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { OVERLAYS, type LaunchPage, type LayerId, type Overlay, type Theme } from '../state.ts';
import { layerCalled, OVERLAY_NAMES, pageCalled, themeCalled, windStyleCalled } from './names.ts';
import { scaleOfZoom } from './zoom.ts';

/** Zoom of a link that names a view but no zoom. */
const PLAIN_ZOOM = 9;
/** Longest name of a place, letters. */
const LONGEST = 60;
const HIGHEST_WIND_M = 9000;
const SPEEDS_KMH = [5, 80] as const;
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
  readonly polar: { readonly wing: Wing; readonly extra: number; readonly spare: number } | null;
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
  /** Whose limits it was checked against, and when it was sent, epoch ms. */
  readonly limits: Limits | null;
  readonly pilot: PilotId | null;
  readonly sent: number | null;
}

const numberOf = (text: string | null): number | null => {
  const value = Number(text);
  return text?.trim() && Number.isFinite(value) ? value : null;
};
/** Numbers between commas, or null unless there are exactly `count`. */
const numbersOf = (text: string | null, count: number): readonly number[] | null => {
  const numbers = (text ?? '').split(',').map(numberOf);
  return numbers.length === count && numbers.every(value => value !== null) ? numbers : null;
};
const placeOf = (text: string | null): LatLon | null => {
  const [lat, lon] = numbersOf(text, 2) ?? [];
  if (lat === undefined || lon === undefined) return null;
  return Math.abs(lat) <= MOST_LAT && Math.abs(lon) <= 180 ? { lat, lon } : null;
};
/** Every link was made between these, epoch ms. */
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
  const speed = numberOf(query.get('routeSpeed'));
  const [slowest, fastest] = SPEEDS_KMH;
  return (
    points && {
      points,
      start: momentOf(query.get('routeAt')),
      speed: speed !== null && speed >= slowest && speed <= fastest ? kmh(speed) : null,
      overGround: query.get('routeMode') === 'ground'
    }
  );
}
/** Held to what a wing and a pilot can do, as in the old app. */
function polarIn(query: URLSearchParams): LinkedGlide['polar'] {
  const numbers = numbersOf(query.get('glidePolar'), 5);
  if (!numbers) return null;
  const [ratio, speed, extra, sink, spare] = numbers as [number, number, number, number, number];
  return {
    wing: { ratio: clamp(ratio, 4, 20), speed: kmh(clamp(speed, 20, 80)), sink: clamp(sink, 0, 5) },
    extra: clamp(extra, 0, 2000),
    spare: clamp(spare, 0, 1000)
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
  if (metres === null || metres <= 0 || metres > HIGHEST_WIND_M) return null;
  return { kind: query.get('ref') === 'msl' ? 'sea' : 'ground', metres };
}
function limitsIn(query: URLSearchParams): Limits | null {
  const [wind = 0, gust = 0, land = 0, climb = 0, gap = -1] = numbersOf(query.get('limits'), 5) ?? [];
  const isSane = [wind, gust, land, climb].every(value => value > 0) && gap >= 0;
  return isSane ? { wind: kmh(wind), gust: kmh(gust), land: kmh(land), climb, gap } : null;
}
function pilotIn(query: URLSearchParams): PilotId | null {
  const by = query.get('by') ?? '';
  return Object.hasOwn(PILOTS, by) ? (by as PilotId) : null;
}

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
