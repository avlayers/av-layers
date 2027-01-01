import { HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import { traceRoute } from '../../platform/trace';
import { baseUnitSystem, routeSampleValues, timeZoneOffsetMinutesAt, type DisplayUnits, type RouteSampleValues } from '@av/client';
import { METRES_PER_FOOT } from '@av/contracts/units';
import type { WindgramTheme } from '@av/windgram';
import type { RouteAirspace } from '@av/windgram/route-section';
import { useEffect, useRef, useState } from 'preact/hooks';
import { importWithStyles } from '../../platform/import-with-styles';
import { online } from '../../platform/network';
import type { ParentReading } from '@av/client/route/parent';
import { etaAt, flightMs, pointAlong, type SpeedSpan } from '@av/client/route/model';
import { applyHazardSpans } from '@av/client/route/hazards';
import { crux, groundNear, unforecastM, type GroundLine } from '@av/client/route/reading';
import type { FlownRoute } from '@av/client/route/hours';
import { hazardItems, hazardWord } from '../point/hazard-items';
import { cardHour, cardWeekday } from '../point/point-widgets';
import { solarPosition } from '@av/solar';
import type { RouteWind } from './route-winds';

/** The forecast and ground along one route, as the strip draws them. */
export interface RouteProfile extends FlownRoute {
  /** The build read. */
  readonly buildId: string;
  /** Reached distance timed without wind data, in metres. */
  readonly unforecastM?: number;
  /** The forcing model's readings once read: no undefined entries, unlike FlownRoute's. */
  readonly parent?: readonly ParentReading[];
  /** After wind blocks progress, the chart samples at nominal speed. Arrival remains unknown. */
  readonly unreached?: readonly (RouteSampleValues | null)[];
  /** Causal ground-speed intervals from `integrateRoute`, when available. */
  readonly speedSpans?: readonly SpeedSpan[];
  /** The highest ground the line crosses within half a spacing of each entry: the chart's ground, what ceilings must clear. */
  readonly ground: Float32Array;
  /** The lowest ground there: airspace floors AGL count from it. */
  readonly groundLow: Float32Array;
  /** Ground under each entry's own point: winds pick their level from it. */
  readonly groundMid: Float32Array;
  /** Samples still loading: the chart shows them filling in. */
  readonly pending?: ReadonlySet<number>;
  /** Wind at several heights along the route, once read. */
  readonly winds?: readonly RouteWind[];
}

/** Withhold arrival times when a forecast failed or most of the route lacks wind. */
export function arrivalCoverage(profile: RouteProfile | null, failed: boolean, length = profile?.cumulative.at(-1) ?? 0) {
  const unforecast = profile && !profile.pending && !failed ? profile.unforecastM ?? unforecastM(profile.samples, profile.values, length) : 0;
  return { unforecast, unknownEnd: failed || unforecast > length / 2 };
}

export function chartGround({ groundAt, ground, approach, turnpointGround }: GroundLine) {
  const points = groundAt.map((atM, i) => ({ atM, m: ground[i] ?? NaN }));
  const last = (approach ?? []).flatMap(({ fromM, toM, m }) => [{ atM: fromM, m }, { atM: toM, m }]);
  if (last.length) {
    points.at(-1)!.m = turnpointGround.at(-1) ?? NaN;
    points.splice(-1, 0, ...last);
  }
  return points;
}

type Section = typeof import('@av/windgram/route-section');
type Mounted = ReturnType<Section['mountRouteSection']>;
type RoutePick = NonNullable<ReturnType<Mounted['pick']>>;
/** A route time, `—` when never reached; one on a later local day than `fromMs` leads with its weekday: `Wed 07:14`. */
export function clockText(ms: number, timeZone: string, fromMs?: number, coarse = false): string {
  if (!Number.isFinite(ms)) return '—';
  const offset = coarse ? timeZoneOffsetMinutesAt(ms, timeZone) * MINUTE_MS : 0;
  const shown = coarse ? Math.round((ms + offset) / HOUR_MS) * HOUR_MS - offset : Math.round(ms / MINUTE_MS) * MINUTE_MS;
  const time = coarse ? `≈${cardHour(shown, timeZone).slice(0, 2)}h` : cardHour(shown, timeZone), day = cardWeekday(shown, timeZone);
  return fromMs !== undefined && day !== cardWeekday(fromMs, timeZone) ? `${day} ${time}` : time;
}

/** Hour-rounded ETA (`≈14h` or `Wed ≈14h`) used when forecast frame cadence exceeds 1 h (`stepHours > 1`). */
export const coarseClockText = (ms: number, timeZone: string, fromMs?: number): string => clockText(ms, timeZone, fromMs, true);

/** A column whose hour has no values: no data. */
const NO_VALUES = routeSampleValues({ layers: {} });
// The section draws with the Windgram's chart pieces; the planner starts loading them as it opens, beside the first read.
let sectionModule: Promise<Section> | null = null;
export const loadSection = () => sectionModule ??= importWithStyles(
  () => import('@av/windgram/route-section'),
  'route-section',
  ['windgram', 'guide']
).catch(error => {
  sectionModule = null;
  throw error;
});
const KEYS: Record<string, 'left' | 'right' | 'up' | 'down'> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

type Terrain = Pick<RouteProfile, 'points' | 'cumulative' | 'groundAt' | 'ground' | 'groundLow'>;

// A new departure rebuilds equal arrays. Keep the projection and tile retry alive until a height changes.
function useTerrain({ points, cumulative, groundAt, ground, groundLow }: Terrain): Terrain {
  const last = useRef<Terrain | null>(null), prev = last.current;
  const same = (a: Float32Array | readonly number[], b: Float32Array | readonly number[]) => a === b || (a.length === b.length && a.every((m, i) => Object.is(m, b[i])));
  if (prev?.points === points && same(groundAt, prev.groundAt) && same(ground, prev.ground) && same(groundLow, prev.groundLow)) return prev;
  last.current = { points, cumulative, groundAt, ground, groundLow };
  return last.current;
}

/**
 * The route's cross-section, drawn by the Windgram's route section: each column read at the time a pilot gets there.
 * The Windgram's cursor steps column to column and snaps to the ground, top of lift and cloud base; a drag on touch
 * or a click leaves it pinned. The scrubbed point shows on the map.
 */
export function RouteProfileChart({ profile, units, timeZone, theme, airspace, loading, noArrival = false, coarse = false, onScrub }: {
  profile: RouteProfile; units: DisplayUnits; timeZone: string; theme: WindgramTheme; airspace: boolean; loading: boolean;
  /** The head shows no arrival (the read failed, or most of the route has no forecast): times past the start are `—`. */
  noArrival?: boolean;
  /** Suppresses minute-precise ETAs when the route spans multi-hour (`stepHours > 1`) frames. */
  coarse?: boolean;
  onScrub(atM: number | null): void;
}) {
  const host = useRef<HTMLDivElement>(null), chart = useRef<HTMLDivElement>(null), said = useRef<HTMLSpanElement>(null);
  const mounted = useRef<Mounted | null>(null), cursor = useRef<{ pick: RoutePick; pinned: boolean; touch: boolean } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 }), [section, setSection] = useState<Section | null>(null);
  useEffect(() => {
    const node = host.current;
    if (!node || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => setSize(old => old.width === node.clientWidth && old.height === node.clientHeight ? old : { width: node.clientWidth, height: node.clientHeight }));
    observer.observe(node);
    let live = true, timer = 0, stopOnline = () => {};
    const clearRetry = () => {
      clearTimeout(timer);
      timer = 0;
      stopOnline();
      stopOnline = () => {};
      document.removeEventListener('visibilitychange', onVisible);
    };
    const onVisible = () => { if (live && document.visibilityState === 'visible' && online.peek()) load(); };
    const load = () => {
      clearRetry();
      let was = online.peek();
      void loadSection().then(
        module => { if (live) setSection(module); },
        () => {
          if (!live) return;
          if (!was && online.peek()) { load(); return; }
          timer = window.setTimeout(() => { if (live) load(); }, 30_000);
          stopOnline = online.subscribe(on => { if (on && !was) load(); was = on; });
          document.addEventListener('visibilitychange', onVisible);
        }
      );
    };
    load();
    return () => { live = false; clearRetry(); observer.disconnect(); };
  }, []);

  // A read with tiles that failed shows them as unknown and tries again after 30 s, or when the network is back.
  const terrain = useTerrain(profile);
  // A failed DEM still permits airspace checks with absolute or surface limits.
  const waitTerrain = loading && !terrain.ground.some(Number.isFinite);
  const [zones, setZones] = useState<{ terrain: Terrain; list: readonly RouteAirspace[]; unknown: readonly (readonly [number, number])[] } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!airspace || waitTerrain) return;
    let live = true, timer = 0, stopOnline = () => {};
    const again = () => { if (live) setRetry(n => n + 1); };
    const shown = () => { if (document.visibilityState === 'visible' && online.peek()) again(); };
    const later = () => {
      if (!live) return;
      timer = window.setTimeout(again, 30_000);
      let was = online.peek();
      stopOnline = online.subscribe(on => { if (on && !was) again(); was = on; });
      document.addEventListener('visibilitychange', shown);
    };
    void import('../airspace/airspace-query').then(module => module.airspaceAlong(terrain, terrain))
      .then(({ zones: list, unknown }) => {
        if (!live) return;
        setZones({ terrain, list, unknown });
        if (unknown.length) later();
      }, later);
    return () => { live = false; clearTimeout(timer); stopOnline(); document.removeEventListener('visibilitychange', shown); };
  }, [airspace, terrain, waitTerrain, retry]);
  const shownZones = airspace && zones?.terrain === terrain ? zones : null;

  // The latest callback, read by effects that must not re-run when the parent passes a new closure.
  const scrub = useRef(onScrub);
  scrub.current = onScrub;
  const checking = loading || !!profile.pending;
  const { samples, cumulative } = profile, length = cumulative.at(-1) ?? 0, { width, height } = size;
  useEffect(() => {
    if (!chart.current || !section) return;
    const { samples, values, cumulative } = profile, length = cumulative.at(-1) ?? 0, onScrub = scrub.current;
    if (width < 120 || height < 100) {
      // Folded away: the chart and its cursor go, and the map's mark with them.
      chart.current.replaceChildren(); mounted.current = null;
      if (cursor.current) { cursor.current = null; onScrub(null); }
      return;
    }
    // The chart marks the crux only under a ceiling line it draws.
    const least = checking ? null : crux(profile, samples, values);
    const ground = chartGround(profile);
    const columnValues = applyHazardSpans(samples, values, length, profile.hazardSpans);
    const parentAt = (index: number) => {
      const reading = profile.parent?.[index];
      if (!reading || reading.state === 'clear' || !Number.isFinite(samples[index]?.etaMs)) return {};
      const warning = reading.state === 'warning';
      const hazard = warning && reading.assessment ? hazardItems(reading.assessment).map(h => h.word).join(' · ') : '?';
      const runHour = !reading.exactForcing && reading.cycle ? ` ${new Date(reading.cycle).toISOString().slice(11, 13)}Z` : '';
      return { parent: { label: `${reading.model}${runHour} ${hazard}`, warning } };
    };
    const made = mounted.current = section.mountRouteSection(chart.current, {
      width, height, lengthM: length, system: units, southern: (profile.points[0]?.lat ?? 0) < 0,
      columns: samples.map((sample, i) => {
        const col = columnValues[i] ?? profile.unreached?.[i] ?? NO_VALUES;
        const suppressEdge = profile.parent?.[i]?.state === 'clear', { hazard } = col;
        return {
          ...parentAt(i), ...col, ...(suppressEdge && col.boundaryIncomplete ? { boundaryIncomplete: false } : {}),
          ...hazard ? { hazardLabel: hazardWord(hazard) } : {},
          atM: sample.atM, groundM: i === samples.length - 1 ? ground.at(-1)!.m : groundNear(profile.groundAt, profile.ground, sample.atM),
          // Times wait for the ground-speed read: until then they are still-air guesses.
          ...Number.isFinite(sample.etaMs) && !checking ? { time: noArrival && i > 0 ? '—' : coarse && i > 0 ? coarseClockText(sample.etaMs, timeZone) : cardHour(sample.etaMs, timeZone) } : {}, pending: !!profile.pending?.has(i)
        };
      }),
      ...(profile.winds ? { winds: profile.winds } : {}),
      sunsetAtM: checking ? null : sunsetAlong(profile),
      unreachedAtM: blockedAlong(profile),
      unreachedInclusive: blockedInclusive(profile),
      crux: least?.drawn ? least : null,
      theme,
      ...(airspace ? { airspace: shownZones?.list, airspaceUnknown: shownZones?.unknown ?? [[0, length]] } : {}),
      ground,
      groundLow: profile.groundAt.map((atM, i) => ({ atM, m: profile.groundLow[i] ?? NaN })),
      turnpoints: profile.points.map((_, i) => ({
        atM: cumulative[i]!,
        time: checking || (noArrival && i > 0) ? '' : (coarse && i > 0 ? coarseClockText : clockText)(turnpointEtaMs(profile, i), timeZone, profile.startMs)
      }))
    });
    traceRoute(values.some(Boolean) ? 'columns' : 'shell');
    // The cursor stays where it was as the chart redraws: same distance, same level.
    const held = cursor.current, again = held && !checking ? made.near(held.pick) : null;
    if (held && again) { cursor.current = { ...held, pick: again }; made.paint(again, held.touch); onScrub(again.atM); }
    else if (held) { cursor.current = null; onScrub(null); }
  }, [section, profile, checking, width, height, units, timeZone, theme, airspace, shownZones, noArrival, coarse]);
  useEffect(() => () => { if (cursor.current) scrub.current(null); }, []);

  const show = (pick: RoutePick | null, touch: boolean, pinned: boolean, announce = false) => {
    const made = mounted.current;
    if (!made || !pick || checking) return;
    cursor.current = { pick, pinned, touch };
    made.paint(pick, touch);
    onScrub(pick.atM);
    if (announce && said.current) said.current.textContent = made.describe(pick);
  };
  const clear = () => { cursor.current = null; mounted.current?.hide(); onScrub(null); };
  const at = (event: PointerEvent) => {
    const box = chart.current?.getBoundingClientRect();
    return box ? mounted.current?.pick(event.clientX - box.left, event.clientY - box.top) ?? null : null;
  };
  // A finger drags the cursor and leaves it pinned; a tap that does not move clears a pinned one. A click pins the
  // mouse cursor, and the next click frees it.
  const pressed = useRef<{ x: number; y: number; pinned: boolean } | null>(null);
  const move = (event: PointerEvent) => {
    const held = cursor.current, touch = event.pointerType === 'touch';
    if (held?.pinned && !touch) return;
    if (touch && !pressed.current) return;
    show(at(event), touch, false);
  };
  const down = (event: PointerEvent) => {
    const touch = event.pointerType === 'touch', held = cursor.current;
    if (touch) {
      (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
      pressed.current = { x: event.clientX, y: event.clientY, pinned: !!held?.pinned };
      show(at(event), true, false);
      return;
    }
    if (held?.pinned) { cursor.current = { ...held, pinned: false }; return; }
    show(at(event), false, true);
  };
  const up = (event: PointerEvent) => {
    const start = pressed.current;
    pressed.current = null;
    if (event.pointerType !== 'touch' || !start || !cursor.current) return;
    const tapped = Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6;
    if (tapped && start.pinned) clear(); else cursor.current = { ...cursor.current, pinned: true };
  };
  const leave = (event: PointerEvent) => {
    if (event.type === 'pointercancel') pressed.current = null;
    if (event.pointerType !== 'touch' && !cursor.current?.pinned) clear();
  };
  const key = (event: KeyboardEvent) => {
    const made = mounted.current, held = cursor.current;
    if (!made) return;
    if (event.key === 'Escape') { if (held) { clear(); event.preventDefault(); } return; }
    const direction = KEYS[event.key], ends = event.key === 'Home' ? 0 : event.key === 'End' ? length : null;
    if (!direction && ends === null) return;
    event.preventDefault();
    const start = held?.pick ?? made.near({ atM: 0, heightM: 0, snap: 'tol' });
    if (!start) return;
    show(ends !== null ? made.near({ ...start, atM: ends }) : held ? made.step(start, direction!) : start, false, true, true);
  };

  const waiting = profile.pending?.size ?? 0, progress = waiting && samples.length ? 1 - waiting / samples.length : null;
  return (
    <div class="route-profile" ref={host} tabIndex={0} aria-label="Route profile" aria-busy={checking}
      onPointerMove={move} onPointerDown={down} onPointerUp={up} onPointerLeave={leave} onPointerCancel={leave} onKeyDown={key} onBlur={() => { if (!cursor.current?.pinned) clear(); }}>
      <div class="route-section-host" ref={chart} />
      <span class="sr-only" aria-live="polite" ref={said} />
      {progress !== null || loading ? <span class="route-progress" data-run={progress === null ? '' : undefined} style={progress === null ? undefined : { '--done': progress }} /> : null}
    </div>
  );
}

/**
 * Where along the route the pilot meets sunset, or null when the whole flight is in daylight (or none of it); a
 * flight that stops progressing is searched up to its last known time.
 */
function sunsetAlong({ samples, points, cumulative, speedSpans, startMs, blockedAtM, launchDwellMs }: RouteProfile): number | null {
  const lit = (atM: number) => {
    const ms = etaAt(samples, atM, speedSpans, startMs, blockedAtM, launchDwellMs), at = pointAlong(points, cumulative, atM);
    return ms !== null && solarPosition(at.lat, at.lon, ms).isDaylight;
  };
  const reachedSpanEnd = speedSpans?.findLast(span => span.speedMps !== null)?.endM;
  const rawEnd = reachedSpanEnd !== undefined
    ? (blockedAtM != null ? Math.min(reachedSpanEnd, Math.max(0, blockedAtM - 1)) : reachedSpanEnd)
    : (samples.findLast(sample => Number.isFinite(sample.etaMs))?.atM ?? 0);
  const length = Math.max(0, rawEnd);
  if (!samples.length || length <= 0 || !lit(0) || lit(length)) return null;
  let lo = 0, hi = length;
  while (hi - lo > length / 200) { const mid = (lo + hi) / 2; if (lit(mid)) lo = mid; else hi = mid; }
  return hi;
}

/** First distance (m) where wind blocks progress, at a leg start or mid-leg, or null. */
export function blockedAlong({ legSpeedMps, cumulative, blockedAtM }: RouteProfile): number | null {
  const leg = legSpeedMps.indexOf(null);
  const legAt = leg < 0 ? null : cumulative[leg] ?? null;
  if (legAt === null) return blockedAtM ?? null;
  return blockedAtM != null ? Math.min(legAt, blockedAtM) : legAt;
}

/** Whether the point where progress stops also lacks an arrival time. */
export function blockedInclusive(profile: RouteProfile): boolean {
  const at = blockedAlong(profile);
  if (at === null || profile.blockedAtM == null || at !== profile.blockedAtM) return false;
  return profile.samples.length === 0 ? at > 0 : etaAt(profile.samples, at) === null;
}

/** Turnpoint `i` ETA (ms), or `Infinity` when wind prevents arrival. */
export function turnpointEtaMs(profile: RouteProfile, i: number): number {
  const atM = profile.cumulative[i]!;
  if (profile.blockedAtM != null && i > 0) {
    if (atM > profile.blockedAtM) return Infinity;
    if (atM === profile.blockedAtM && blockedInclusive(profile)) return Infinity;
  }
  return profile.startMs + flightMs(profile.cumulative, atM, profile.speedMps, profile.legSpeedMps, undefined, profile.launchDwellMs);
}

/** `m` rounded to 100 m or 500 ft as shown, so axis labels read as round figures. */
export function roundShown(m: number, units: DisplayUnits): number {
  const step = baseUnitSystem(units) === 'imperial' ? 500 * METRES_PER_FOOT : 100;
  return Math.round(m / step) * step;
}
