/**
 * The address of what is on the screen. It speaks the words of the old app's links, so one link opens the same place, hour, route or glide in
 * both; what only the new app has uses names the old one ignores. Pure: text in, a change of the state out, and back.
 */
import type { Clock, WindHeight } from '@av/feed';
import {
  decodeLine,
  encodePoints,
  kmh,
  latLon,
  PILOTS,
  xy,
  type LatLon,
  type Limits,
  type PilotId,
  type Pos
} from '@av/pilot';
import { scaleOf, zoomOf } from '@av/map';
import { clamp } from '@av/sky/math';
import { dayOf, DAYS, heldToDay, hourOf } from './time.ts';
import type { LaunchPage, LayerId, State, Theme } from './state.ts';

const LEAST_ZOOM = 3;
const MOST_ZOOM = 17;
export const scaleOfZoom = (zoom: number): number => scaleOf(clamp(zoom, LEAST_ZOOM, MOST_ZOOM));

/** Names of the old app beside those of the new one. The first is the one that is written. */
const LAYERS: readonly (readonly [old: string, id: LayerId])[] = [
  ['thermal-velocity', 'climb'],
  ['thermal-top-msl', 'top'],
  ['usable-lift-msl', 'top'],
  ['usable-lift-agl', 'top'],
  ['surface-lcl-msl', 'base'],
  ['star-rating', 'stars'],
  ['bl-w', 'vertical'],
  ['bl-terrain-w', 'vertical'],
  ['wind-gust-10m', 'gust'],
  ['cape-jkg', 'cape'],
  ['cloud-cover-total', 'cover'],
  ['cloud-cover-low', 'low-cloud'],
  ['visibility', 'sight']
];
/** Layers only the new app has as such; the old one passes over the name. */
const OWN_LAYERS: ReadonlySet<string> = new Set<LayerId>(['speed', 'rain', 'storm', 'ridge']);
export const isLayer = (text: string): text is LayerId =>
  text === 'call' || OWN_LAYERS.has(text) || LAYERS.some(([, id]) => id === text);
/** Moving lines, barbs, both: how the old app calls them. */
const STYLES: Readonly<Record<string, { readonly flow: boolean; readonly marks: boolean }>> = {
  trails: { flow: true, marks: false },
  barbs: { flow: false, marks: true },
  hybrid: { flow: true, marks: true }
};
const PAGES: readonly (readonly [old: string, page: LaunchPage])[] = [
  ['windgram', 'sky'],
  ['meteogram', 'why'],
  ['sounding', 'sound'],
  ['models', 'models']
];
const THEMES: readonly (readonly [old: string, theme: Theme])[] = [
  ['slate', 'slate'],
  ['stone', 'stone'],
  ['chart', 'chart'],
  ['classic', 'classic']
];
const OWN_PAGES: ReadonlySet<string> = new Set(['sky', 'why', 'sound', 'models', 'runs', 'live', 'info']);
const LIMIT_KEYS = ['wind', 'gust', 'land', 'climb', 'gap'] as const;
const first = <T extends string, U>(rows: readonly (readonly [T, U])[], value: U): T | undefined =>
  rows.find(([, own]) => own === value)?.[0];

const number = (text: string | null): number | null => {
  if (text === null || !text.trim()) return null;
  const v = Number(text);
  return Number.isFinite(v) ? v : null;
};
const place = (text: string | null): LatLon | null => {
  const [lat, lon, ...rest] = (text ?? '').split(',').map(number);
  return lat != null && lon != null && !rest.length && Math.abs(lat) <= 85 && Math.abs(lon) <= 180
    ? { lat, lon }
    : null;
};
const flag = (text: string | null): boolean | null => (text === '1' ? true : text === '0' ? false : null);

/** What a link asks for. Everything missing stays as the pilot has it. */
export interface Linked {
  readonly camera: { readonly at: Pos; readonly k: number } | null;
  readonly at: number | null;
  readonly site: LatLon | null;
  readonly name: string;
  readonly page: LaunchPage | null;
  readonly tall: boolean;
  readonly model: string | null;
  readonly route: {
    readonly points: readonly Pos[];
    readonly start: number | null;
    readonly speed: number | null;
    readonly overGround: boolean;
  } | null;
  readonly glide: {
    readonly from: LatLon;
    readonly to: LatLon | null;
    readonly still: boolean;
    readonly polar: readonly number[] | null;
  } | null;
  readonly layer: LayerId | null;
  readonly theme: Theme | null;
  readonly map: Readonly<
    Partial<Record<'airspace' | 'rain' | 'cloud' | 'pressure' | 'meeting' | 'wind' | 'flow' | 'marks', boolean>>
  >;
  readonly height: WindHeight | null;
  /** Whose limits it was checked against, and when it was sent, epoch ms. */
  readonly limits: Limits | null;
  readonly pilot: PilotId | null;
  readonly sent: number | null;
}
function heightIn(query: URLSearchParams): WindHeight | null {
  const text = query.get('wheight');
  const metres = number(text);
  return text === 'surface'
    ? { kind: 'launch' }
    : text === 'lift'
      ? { kind: 'top' }
      : metres !== null && metres > 0 && metres <= 9000
        ? { kind: query.get('ref') === 'msl' ? 'sea' : 'ground', metres }
        : null;
}
function layerIn(query: URLSearchParams): LayerId | null {
  const layer = query.get('layer');
  if (query.get('field') === '0') return 'call';
  if (query.get('ridge') === '1') return 'ridge';
  return LAYERS.find(([old]) => old === layer)?.[1] ?? (layer && OWN_LAYERS.has(layer) ? (layer as LayerId) : null);
}
/** Held to what a wing and a pilot can do, as in the old app. */
const wingIn = ([ratio, speed, extra, sink, spare]: readonly (number | null)[]): readonly number[] | null =>
  ratio != null && speed != null && extra != null && sink != null && spare != null
    ? [clamp(ratio, 4, 20), clamp(speed, 20, 80), clamp(extra, 0, 2000), clamp(sink, 0, 5), clamp(spare, 0, 1000)]
    : null;
export function readLink(search: string): Linked {
  const query = new URLSearchParams(search);
  const lat = number(query.get('lat'));
  const lon = number(query.get('lon'));
  const zoom = number(query.get('z'));
  const ms = (name: string) => {
    const at = Date.parse(query.get(name) ?? '');
    return Number.isFinite(at) ? at : null;
  };
  const points = query.has('route') ? decodeLine(query.get('route')!) : null;
  const speed = number(query.get('routeSpeed'));
  const from = points ? null : place(query.get('glide'));
  const polar = (query.get('glidePolar') ?? '').split(',').map(number);
  const page = query.get('page');
  const view = PAGES.find(([old]) => old === query.get('view'))?.[1] ?? null;
  const by = query.get('by');
  const numbers = (query.get('limits') ?? '').split(',').map(number);
  const model = query.get('model');
  const overlays = (
    [
      ['airspace', 'airspace'],
      ['rain', 'rain'],
      ['clouds', 'cloud'],
      ['isobars', 'pressure'],
      ['convlines', 'meeting'],
      ['wind', 'wind']
    ] as const
  ).flatMap(([name, id]) => {
    const on = flag(query.get(name));
    return on === null ? [] : [[id, on] as const];
  });
  return {
    camera:
      lat !== null && lon !== null && Math.abs(lat) <= 85 ? { at: xy(lat, lon), k: scaleOfZoom(zoom ?? 9) } : null,
    at: ms('t'),
    site: place(query.get('site')),
    name: (query.get('name') ?? '').slice(0, 60),
    page: page && OWN_PAGES.has(page) ? (page as LaunchPage) : view,
    tall: query.get('full') === '1',
    model: model && model !== 'auto' && /^[a-z0-9-]{2,24}$/.test(model) ? model : null,
    route: points && {
      points,
      start: ms('routeAt'),
      speed: speed !== null && speed >= 5 && speed <= 80 ? kmh(speed) : null,
      overGround: query.get('routeMode') === 'ground'
    },
    glide: from && {
      from,
      to: place(query.get('glideTo')),
      still: query.get('glideMode') === 'still',
      polar: wingIn(polar)
    },
    layer: layerIn(query),
    theme: query.get('sat') ? 'sat' : (THEMES.find(([old]) => old === query.get('theme'))?.[1] ?? null),
    map: { ...Object.fromEntries(overlays), ...STYLES[query.get('wstyle') ?? ''] },
    height: heightIn(query),
    pilot: by && Object.hasOwn(PILOTS, by) ? (by as PilotId) : null,
    limits:
      numbers.length === LIMIT_KEYS.length && numbers.every(v => v !== null && v > 0)
        ? {
            wind: kmh(numbers[0]!),
            gust: kmh(numbers[1]!),
            land: kmh(numbers[2]!),
            climb: numbers[3]!,
            gap: numbers[4]!
          }
        : null,
    sent: ms('sent')
  };
}

const near = ({ lat, lon }: LatLon): string => `${lat.toFixed(5)},${lon.toFixed(5)}`;
const iso = (clock: Clock, t: number): string => new Date(clock.ms(t)).toISOString().replace('.000Z', 'Z');
/** The address of the state. `sent` marks a link made for somebody else: it carries the limits the call was made with. */
export function writeLink(S: State, clock: Clock, sent?: number): string {
  const { lat, lon } = latLon([S.map.x, S.map.y]);
  const { map } = S;
  const query = new URLSearchParams({
    lat: lat.toFixed(4),
    lon: lon.toFixed(4),
    z: zoomOf(map.k).toFixed(2),
    t: iso(clock, S.t)
  });
  query.set('model', S.model ?? 'auto');
  if (map.layer !== 'call') query.set('layer', first(LAYERS, map.layer) ?? map.layer);
  if (map.airspace) query.set('airspace', '1');
  if (map.wind) {
    const { height } = map;
    const style = Object.entries(STYLES).find(([, { flow, marks }]) => flow === map.flow && marks === map.marks)?.[0];
    query.set('wind', '1');
    query.set('wheight', 'metres' in height ? String(height.metres) : height.kind === 'top' ? 'lift' : 'surface');
    if ('metres' in height) query.set('ref', height.kind === 'sea' ? 'msl' : 'agl');
    if (style && style !== 'trails') query.set('wstyle', style);
  }
  const extra: string[] = [];
  if (S.pane === 'route' && S.route.points.length > 1) {
    query.set('routeAt', iso(clock, S.t));
    query.set('routeSpeed', String(Math.round(S.route.speed * 3.6)));
    if (S.route.overGround) query.set('routeMode', 'ground');
    extra.push(new URLSearchParams({ route: encodePoints(S.route.points) }).toString());
  } else if (S.pane === 'glide' && (S.glide.from.kind === 'spot' || S.site)) {
    const from = S.glide.from.kind === 'spot' ? latLon(S.glide.from.at) : S.site!;
    if (S.glide.still) query.set('glideMode', 'still');
    query.set(
      'glidePolar',
      [S.wing.ratio, Math.round(S.wing.speed * 3.6), S.glide.extra, S.wing.sink, S.glide.spare].join()
    );
    extra.push(`glide=${near(from)}`, ...(S.glide.goal ? [`glideTo=${near(latLon(S.glide.goal))}`] : []));
  } else if (S.pane === 'launch' && S.site) {
    if (S.page) {
      const page = S.page as LaunchPage;
      const old = first(PAGES, page);
      if (old) query.set('view', old);
      query.set('page', page);
      if (S.tall) query.set('full', '1');
    }
    if (S.site.kind === 'pin' && S.site.name) query.set('name', S.site.name);
    extra.push(`site=${near(S.site)}`);
  }
  if (sent !== undefined) {
    const { wind, gust, land, climb, gap } = S.limits;
    query.set('by', S.pilot);
    query.set('limits', [Math.round(wind * 3.6), Math.round(gust * 3.6), Math.round(land * 3.6), climb, gap].join());
    query.set('sent', new Date(sent).toISOString().slice(0, 16) + 'Z');
  }
  return `?${[query.toString().replace(/%2C/g, ',').replace(/%3A/g, ':'), ...extra].join('&')}`;
}
/** The hour a link means, inside what the bar of time can show. */
export const linkedHour = (clock: Clock, ms: number): number => {
  const t = clock.t(ms);
  return Math.max(-1, Math.min(DAYS - 1, dayOf(t))) * 24 + heldToDay(hourOf(t));
};
