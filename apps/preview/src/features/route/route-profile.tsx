import { baseUnits } from '@av/contracts/units';
import { routeSampleValues, type RouteSampleValues, type UnitSystem } from '@av/client';
import type { WindgramTheme } from '@av/windgram';
import type { RouteAirspace } from '@av/windgram/route-section';
import { useEffect, useRef, useState } from 'preact/hooks';
import { online } from '../../platform/network';
import type { ParentReading } from '../point/parent-forecast';
import { hazardItems } from '../point/hazard-items';
import { cardHour, cardWeekday } from '../point/point-card';
import { etaAt, flightMs, pointAlong, type RouteSample, type SpeedMode, type SpeedSpan, type Turnpoint } from './route-model';
import { solarPosition } from '@av/solar';
import type { RouteWind } from './route-winds';
import { applyHazardSpans, type RouteHazardSpan } from './route-hazards';
import { crux, groundNear, unforecastM, type GroundLine, type LegWind } from './route-reading';

/** The forecast and ground along one route, as the strip draws them. */
export interface RouteProfile extends GroundLine {
  readonly points: readonly Turnpoint[];
  readonly startMs: number;
  readonly speedMps: number;
  readonly speedMode?: SpeedMode;
  /** Reached distance timed without wind data, in metres. */
  readonly unforecastM?: number;
  /** The build read. */
  readonly buildId: string;
  readonly parent?: readonly ParentReading[];
  /** Average ground speed (m/s) over the reached part of each leg, null for a blocked or unreached leg. */
  readonly legSpeedMps: readonly (number | null)[];
  /** Winds encountered along each leg, including the wind that stopped progress. */
  readonly legs: readonly LegWind[];
  readonly samples: readonly RouteSample[];
  readonly values: readonly (RouteSampleValues | null)[];
  /** After wind blocks progress, the chart samples at nominal speed. Arrival remains unknown. */
  readonly unreached?: readonly (RouteSampleValues | null)[];
  /** Causal ground-speed intervals from `integrateRoute`, when available. */
  readonly speedSpans?: readonly SpeedSpan[];
  /** Distance along the route (m) where wind blocks progress mid-leg. A blocked leg start uses a null `legSpeedMps` entry. */
  readonly blockedAtM?: number | null;
  /** Reached native-cell hazard and missing-data spans traversed independently of chart column spacing. */
  readonly hazardSpans?: readonly RouteHazardSpan[];
  readonly crossedChecksIncomplete?: boolean;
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
  if (approach && Number.isFinite(approach.m)) {
    points.at(-1)!.m = turnpointGround.at(-1) ?? NaN;
    points.splice(-1, 0, approach);
  }
  return points;
}

type Section = typeof import('@av/windgram/route-section');
type Mounted = ReturnType<Section['mountRouteSection']>;
type RoutePick = NonNullable<ReturnType<Mounted['pick']>>;
export function roundedClockMs(ms: number, coarse: boolean): number {
  const step = coarse ? 3_600_000 : 60_000;
  return Math.round(ms / step) * step;
}

/** A route time, `—` when never reached; one on a later local day than `fromMs` leads with its weekday: `Wed 07:14`. */
export function clockText(ms: number, timeZone: string, fromMs?: number, coarse = false): string {
  if (!Number.isFinite(ms)) return '—';
  const shown = roundedClockMs(ms, coarse);
  const time = coarse ? `≈${cardHour(shown, timeZone).slice(0, 2)}h` : cardHour(shown, timeZone), day = cardWeekday(shown, timeZone);
  return fromMs !== undefined && day !== cardWeekday(fromMs, timeZone) ? `${day} ${time}` : time;
}

/** Hour-rounded ETA (`≈14h` or `Wed ≈14h`) used when forecast frame cadence exceeds 1 h (`stepHours > 1`). */
export const coarseClockText = (ms: number, timeZone: string, fromMs?: number): string => clockText(ms, timeZone, fromMs, true);

/** A column whose hour has no values: no data. */
const NO_VALUES = routeSampleValues({ layers: {} });
// The section draws with the Windgram's chart pieces; the planner starts loading them as it opens, beside the first read.
let sectionModule: Promise<Section> | null = null;
export const loadSection = () => sectionModule ??= import('@av/windgram/route-section');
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
  profile: RouteProfile; units: UnitSystem; timeZone: string; theme: WindgramTheme; airspace: boolean; loading: boolean;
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
    let live = true;
    void loadSection().then(module => { if (live) setSection(module); });
    return () => { live = false; observer.disconnect(); };
  }, []);

  // A read with tiles that failed shows them as unknown and tries again after 30 s, or when the network is back.
  const terrain = useTerrain(profile);
  const [zones, setZones] = useState<{ terrain: Terrain; list: readonly RouteAirspace[]; unknown: readonly (readonly [number, number])[] } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!airspace) { setZones(null); return; }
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
  }, [airspace, terrain, retry]);
  const shownZones = zones?.terrain === terrain ? zones : null;

  // The latest callback, read by effects that must not re-run when the parent passes a new closure.
  const scrub = useRef(onScrub);
  scrub.current = onScrub;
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
    const least = profile.pending ? null : crux(profile, samples, values);
    const ground = chartGround(profile);
    const columnValues = profile.pending ? values : applyHazardSpans(samples, values, length, profile.hazardSpans);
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
        const suppressEdge = profile.parent?.[i]?.state === 'clear';
        return {
          ...parentAt(i), ...col, ...(suppressEdge && col.boundaryIncomplete ? { boundaryIncomplete: false } : {}),
          atM: sample.atM, groundM: i === samples.length - 1 ? ground.at(-1)!.m : groundNear(profile.groundAt, profile.ground, sample.atM),
          // Times wait for the ground-speed read: until then they are still-air guesses.
          ...Number.isFinite(sample.etaMs) && !profile.pending ? { time: noArrival && i > 0 ? '—' : coarse && i > 0 ? coarseClockText(sample.etaMs, timeZone) : cardHour(sample.etaMs, timeZone) } : {}, pending: !!profile.pending?.has(i)
        };
      }),
      ...(profile.winds ? { winds: profile.winds } : {}),
      sunsetAtM: profile.pending ? null : sunsetAlong(profile),
      unreachedAtM: blockedAlong(profile),
      unreachedInclusive: blockedInclusive(profile),
      crux: least?.drawn ? least : null,
      theme,
      ...(shownZones?.list.length ? { airspace: shownZones.list } : {}),
      ...(shownZones?.unknown.length ? { airspaceUnknown: shownZones.unknown } : {}),
      ground,
      groundLow: profile.groundAt.map((atM, i) => ({ atM, m: profile.groundLow[i] ?? NaN })),
      turnpoints: profile.points.map((_, i) => ({
        atM: cumulative[i]!,
        time: profile.pending || (noArrival && i > 0) ? '' : (coarse && i > 0 ? coarseClockText : clockText)(turnpointEtaMs(profile, i), timeZone, profile.startMs)
      }))
    });
    // The cursor stays where it was as the chart redraws: same distance, same level.
    const held = cursor.current, again = held ? made.near(held.pick) : null;
    if (held && again) { cursor.current = { ...held, pick: again }; made.paint(again, held.touch); onScrub(again.atM); }
    else if (held) { cursor.current = null; onScrub(null); }
  }, [section, profile, width, height, units, timeZone, theme, shownZones, noArrival, coarse]);
  useEffect(() => () => { if (cursor.current) scrub.current(null); }, []);

  const show = (pick: RoutePick | null, touch: boolean, pinned: boolean, announce = false) => {
    const made = mounted.current;
    if (!made || !pick) return;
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
    <div class="route-profile" ref={host} tabIndex={0} aria-label="Route profile" aria-busy={loading || waiting > 0}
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
function sunsetAlong({ samples, points, cumulative, speedSpans, startMs, blockedAtM }: RouteProfile): number | null {
  const lit = (atM: number) => {
    const ms = etaAt(samples, atM, speedSpans, startMs, blockedAtM), at = pointAlong(points, cumulative, atM);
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
  return profile.startMs + flightMs(profile.cumulative, atM, profile.speedMps, profile.legSpeedMps);
}

/** `m` rounded to 100 m or 500 ft as shown, so axis labels read as round figures. */
export function roundShown(m: number, units: UnitSystem): number {
  const step = baseUnits(units) === 'imperial' ? 500 * 0.3048 : 100;
  return Math.round(m / step) * step;
}
