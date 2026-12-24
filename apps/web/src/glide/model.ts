/** Glide: from here, with this wing and this wind, how far do I get and with what in hand? The flying is worked out in @av/pilot; this file gives it the ground, the wind and the wing. */
import { valueOf, type Reading } from '@av/feed';
import {
  distance,
  glideAgain,
  glideCall,
  glideMap,
  glideTo,
  latLon,
  margin,
  metresPerUnit,
  REASONS,
  windOver,
  zoneOnWay,
  type Call,
  type Glide,
  type GlideMap,
  type Pos,
  type Spot,
  type Verdict,
  type WindAt
} from '@av/pilot';
import type { Airspace, Landing } from '@av/feed';
import type { IconName } from '@av/tokens/icons';
import { clamp } from '@av/sky/math';
import { launchBars, ownHours, skyOf } from '../core/bars.ts';
import { feed, feedVersion, landingAt, look, weekOf } from '../core/world.ts';
import { S } from '../core/state.ts';
import { HOURS } from '../core/time.ts';
import { NO_BAR, SOON_BAR, type Bar, type Bars } from '../paint/hills.ts';

/** Ground that has to be known around the start, m, and how fine. */
const AROUND = 26_000;
const GRID = 75;
const FIELD_M = 60;
const SEARCH_M = 12_500;
export interface Start {
  readonly at: Pos;
  readonly ground: number;
  readonly alt: number;
  readonly spot: Spot | null;
}

const reliefAround = ([x, y]: Pos) => {
  const r = AROUND / metresPerUnit(y);
  return feed().relief([x - r, y - r, x + r, y + r], GRID);
};
/** The ground the glide stands on. */
export function glideGround(): Reading<unknown> | null {
  const { from } = S.glide;
  const at = from.kind === 'site' ? S.site?.at : from.kind === 'spot' ? from.at : S.route.points[from.index];
  return at ? reliefAround(at) : null;
}
export function glideStart(): Start | null {
  const { from, extra } = S.glide;
  if (from.kind === 'site')
    return S.site && { at: S.site.at, ground: S.site.alt, alt: S.site.alt + extra, spot: S.site };
  const at = from.kind === 'spot' ? from.at : S.route.points[from.index];
  const ground = at ? (valueOf(reliefAround(at))?.at(...at) ?? null) : null;
  if (!at || ground === null) return null;
  if (from.kind === 'spot') return { at, ground, alt: ground + extra, spot: null };
  const top = valueOf(weekOf(latLon(at)))?.at(S.t)?.lift.top ?? ground;
  return { at, ground, alt: Math.max(ground + 400, Math.min(top - 200, ground + 1200)), spot: null };
}
const knowsWind = (at: Pos, t: number): boolean => !!valueOf(weekOf(latLon(at)))?.at(t);
const awaitsWind = (at: Pos, t: number): boolean => !S.glide.still && valueOf(weekOf(latLon(at)))?.at(t) === undefined;
/** The column of air over the start, for the whole glide. Without a forecast the air stands still, and the call says that nobody knows. */
function windOf(at: Pos, t: number): WindAt {
  const hour = S.glide.still ? null : (valueOf(weekOf(latLon(at)))?.at(t) ?? null);
  const held = new Map<number, readonly [number, number]>();
  return (_east, _north, z) => {
    if (!hour) return [0, 0];
    const step = Math.round(z / 25);
    let blow = held.get(step);
    if (!blow) {
      const wind = windOver(hour, step * 25);
      const to = wind ? ((wind.from + 180) * Math.PI) / 180 : 0;
      held.set(step, (blow = wind ? [Math.sin(to) * wind.speed, Math.cos(to) * wind.speed] : [0, 0]));
    }
    return blow;
  };
}

let dragging = false;
export const setDragging = (on: boolean): void => {
  dragging = on;
};
const maps = new Map<string, GlideMap | null>();
const lines = new WeakMap<GlideMap, Map<string, Glide | null>>();
/** Everything within reach at an hour. null while the ground is not known yet. */
export function reachNow(t = S.t): GlideMap | null {
  const start = glideStart();
  if (!start) return null;
  const { ratio, speed, sink } = S.wing;
  const { spare, still } = S.glide;
  const key = [
    start.at[0].toFixed(1),
    start.at[1].toFixed(1),
    Math.round(start.alt),
    still ? '' : t,
    ratio,
    speed.toFixed(2),
    sink,
    spare,
    S.model,
    dragging,
    feedVersion()
  ].join();
  let map = maps.get(key);
  if (map === undefined) {
    const relief = valueOf(reliefAround(start.at));
    map = relief && glideMap(relief, start.at, start.alt, S.wing, windOf(start.at, t), spare, dragging);
    if (maps.size > 30) maps.delete(maps.keys().next().value!);
    if (map) maps.set(key, map);
  }
  return map;
}
export function lineTo(map: GlideMap, goal: Pos): Glide | null {
  const own = lines.get(map) ?? new Map<string, Glide | null>();
  const key = goal.map(v => v.toFixed(1)).join();
  if (!own.has(key)) own.set(key, glideTo(map, goal));
  lines.set(map, own);
  return own.get(key)!;
}

/** Landing fields around the start; blank where nobody lists them. */
export function fieldsAround(): Reading<readonly Landing[]> {
  const start = glideStart();
  const at = start?.at ?? [S.map.x, S.map.y];
  const r = SEARCH_M / metresPerUnit(at[1]);
  return feed().landings([at[0] - r, at[1] - r, at[0] + r, at[1] + r]);
}
export const fieldNear = (at: Pos): Landing | null =>
  (valueOf(fieldsAround()) ?? []).find(field => distance(field.at, at) < FIELD_M) ?? null;
/** The goal: what was tapped, else the launch's own landing, else the field you reach with most in hand. */
export function glideGoal(): Pos | null {
  if (S.glide.goal) return S.glide.goal;
  const start = glideStart();
  const own = start?.spot && valueOf(landingAt(start.spot));
  if (own) return own.at;
  const map = start && reachNow();
  let best: { readonly at: Pos; readonly arrive: number } | null = null;
  if (map)
    for (const { at } of valueOf(fieldsAround()) ?? []) {
      const line = lineTo(map, at);
      if (line?.ok && line.arrive > (best?.arrive ?? -Infinity)) best = { at, arrive: line.arrive };
    }
  return best?.at ?? null;
}

const zonesAround = (map: GlideMap): readonly Airspace[] => {
  const [x, y] = map.at;
  const r = map.side * map.cell;
  return (valueOf(feed().airspace([x - r, y - r, x + r, y + r])) ?? []).filter(zone => zone.kind !== 'notice');
};
export interface GlideNow {
  readonly start: Start;
  readonly map: GlideMap;
  readonly goal: Pos | null;
  readonly line: Glide | null;
  readonly zone: Airspace | null;
  /** null where nothing is judged yet: nowhere to land, and no launch to ask. */
  readonly verdict: Verdict | null;
  /** Something about the launch could not be checked. */
  readonly soft: boolean;
  readonly sign: IconName | null;
  readonly why: string;
  /** Wind at the start, m/s. null where the forecast does not know it. */
  readonly wind: number | null;
}
const shut = (zone: Airspace | null) => zone && { name: zone.name, closed: zone.kind === 'nogo' };
type Said = ReturnType<typeof glideCall>;
const named = ({ verdict, reason }: Said) =>
  reason && verdict !== 'ok' && reason !== 'too-low' && reason !== 'just' ? REASONS[reason] : null;
/** The glide on the screen with its call. With nowhere to land yet it is what the launch says. */
export function glideNow(): GlideNow | null {
  const start = glideStart();
  const map = reachNow();
  if (!start || !map) return null;
  const goal = glideGoal();
  const line = goal && lineTo(map, goal);
  const zone = line?.ok ? zoneOnWay(line, zonesAround(map)) : null;
  const own: Call | null = start.spot && look(start.spot, S.t).call;
  const wind = knowsWind(start.at, S.t) ? Math.hypot(...windOf(start.at, S.t)(0, 0, start.alt)) : null;
  const now = { start, map, goal, line, zone, wind, soft: own?.soft ?? false };
  const said: Said | null = goal ? glideCall(line, S.glide.spare, shut(zone), own) : own;
  if (said?.verdict !== 'no' && (said?.verdict === 'unknown' || (wind === null && !S.glide.still)))
    return { ...now, verdict: 'unknown', sign: 'gust', why: 'The wind here is not known' };
  if (!said) return { ...now, verdict: null, sign: null, why: '' };
  const why =
    zone && said.reason === 'airspace'
      ? `Through ${zone.name}`
      : (named(said)?.name ?? (said.reason === 'too-low' ? 'Too low' : said.reason === 'just' ? 'Only just' : ''));
  return { ...now, verdict: said.verdict, sign: named(said)?.icon ?? null, why };
}
export const lineTone = (line: Glide | null): Exclude<Verdict, 'unknown'> => margin(line, S.glide.spare);

/** The bar of time: this line, flown again with the wind of every hour. Height in hand is the height of the hill. */
ownHours(
  'glide',
  (day): Reading<Bars> => {
    const now = glideNow();
    if (!now) return { state: 'loading' };
    const { start, map, goal, line, zone } = now;
    const { spot } = start;
    const week = weekOf(latLon(start.at));
    if (week.state !== 'ready' && !S.glide.still) return week;
    if (!goal && spot) return { state: 'ready', value: launchBars(spot, day) };
    return {
      state: 'ready',
      value: HOURS.map((hour): Bar => {
        const t = day * 24 + hour;
        const own = spot && look(spot, t);
        const flown = line && glideAgain(map, line, windOf(start.at, t));
        const said = glideCall(
          line && flown && { ...line, ok: line.ok && flown.ok, arrive: flown.arrive },
          S.glide.spare,
          shut(zone),
          own?.call ?? null
        );
        const { verdict } = said;
        if (own?.call.waiting || awaitsWind(start.at, t)) return SOON_BAR;
        if (verdict === 'unknown' || (!S.glide.still && !knowsWind(start.at, t))) return NO_BAR;
        return {
          verdict,
          soft: own?.call.soft ?? false,
          height: verdict === 'no' || !flown ? 0 : 0.3 + 0.7 * Math.sqrt(clamp(flown.arrive / 900)),
          sky: skyOf(own?.facts ?? null),
          sign: named(said)?.icon ?? (verdict === 'ok' ? null : 'sink'),
          name: named(said)?.name ?? ''
        };
      })
    };
  },
  () => glideGoal() !== null || !!glideStart()?.spot
);
