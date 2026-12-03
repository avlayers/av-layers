import { formatAltitude, formatClimbRate, type RouteSampleValues, type UnitSystem } from '@av/client';
import { compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AltitudeReference } from '../../layers/registry';
import { cardHour, HAZARD_WORD } from '../point/point-card';
import { etaAt, flightMs, pointAlong, type RouteSample, type Turnpoint } from './route-model';
import { solarPosition } from '@av/solar';
import type { RouteWind } from './route-winds';
import { ceilingM, groundNear, isHazard } from './route-reading';

/** The forecast and ground along one route, as the strip draws them. */
export interface RouteProfile {
  readonly points: readonly Turnpoint[];
  readonly cumulative: readonly number[];
  readonly startMs: number;
  readonly speedMps: number;
  /** Each leg's ground speed (m/s): the ETAs fly at these. */
  readonly legSpeedMps: readonly number[];
  readonly samples: readonly RouteSample[];
  readonly values: readonly (RouteSampleValues | null)[];
  /** Ground (m MSL, NaN unknown) at `groundAt` metres along the route. */
  readonly groundAt: readonly number[];
  readonly ground: Float32Array;
  /** Ground at each turnpoint, for export. */
  readonly turnpointGround: readonly number[];
  /** Samples still loading: the chart shows them filling in. */
  readonly pending?: ReadonlySet<number>;
  /** Wind at several heights along the route, once read. */
  readonly winds?: readonly RouteWind[];
}

/** Chart heights for the half and full sheet. */
const HALF = 124, FULL = 220;
type Section = typeof import('@av/windgram/route-section');
// The section draws with the Windgram's chart pieces; they load once the chart first shows.
let sectionModule: Promise<Section> | null = null;
const loadSection = () => sectionModule ??= import('@av/windgram/route-section');

/**
 * The route's cross-section, drawn by the Windgram's own route section: each column read at the time a pilot gets
 * there, with the climb dome, top of lift, clouds and boundary-layer barbs. A scrub shows one column and marks it on the map.
 */
export function RouteProfileChart({ profile, units, reference, timeZone, tall, onScrub }: {
  profile: RouteProfile; units: UnitSystem; reference: AltitudeReference; timeZone: string; tall: boolean; onScrub(atM: number | null): void;
}) {
  const host = useRef<HTMLDivElement>(null), chart = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0), [cursor, setCursor] = useState<number | null>(null), [section, setSection] = useState<Section | null>(null);
  const height = tall ? FULL : HALF;
  useEffect(() => {
    const node = host.current;
    if (!node || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    let live = true;
    void loadSection().then(module => { if (live) setSection(module); });
    return () => { live = false; observer.disconnect(); };
  }, []);

  const { samples, values, cumulative } = profile, length = cumulative.at(-1) ?? 0;
  useEffect(() => {
    if (!chart.current || !section) return;
    if (width < 120) { chart.current.replaceChildren(); return; }
    const groundAt = (atM: number) => groundNear(profile.groundAt, profile.ground, atM);
    section.mountRouteSection(chart.current, {
      width, height, lengthM: length, system: units, southern: (profile.points[0]?.lat ?? 0) < 0,
      columns: samples.map((sample, i) => {
        const value = values[i];
        return {
          atM: sample.atM, groundM: groundAt(sample.atM), covered: !!value?.covered, liftTopM: value?.liftMslM ?? null,
          thermalTopM: value?.thermalTopM ?? null, lclM: value?.lclM ?? null, cloudBaseM: value?.cloudBaseM ?? null, overdeveloped: !!value?.overdeveloped,
          wStarMps: value?.wStarMps ?? null, windFromDeg: value?.windFromDeg ?? null, windMps: value?.windMps ?? null, hazard: isHazard(value),
          pending: !!profile.pending?.has(i)
        };
      }),
      ...(profile.winds ? { winds: profile.winds } : {}),
      sunsetAtM: sunsetAlong(profile),
      ground: profile.groundAt.map((atM, i) => ({ atM, m: profile.ground[i] ?? NaN })),
      turnpoints: profile.points.map((_, i) => ({ atM: cumulative[i]!, time: cardHour(profile.startMs + flightMs(cumulative, cumulative[i]!, profile.speedMps, profile.legSpeedMps), timeZone) }))
    });
  }, [section, profile, width, height, units, timeZone]);

  const margin = section?.ROUTE_SECTION_MARGIN ?? null, left = margin?.left ?? 0;
  const plotW = Math.max(1, width - left - (margin?.right ?? 0));
  const scrubIndex = cursor === null || !samples.length ? null : samples.reduce((best, sample, i) => Math.abs(sample.atM - cursor) < Math.abs(samples[best]!.atM - cursor) ? i : best, 0);
  const scrub = (event: PointerEvent) => {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const atM = Math.min(length, Math.max(0, (event.clientX - box.left - left) / plotW * length));
    if (margin) { setCursor(atM); onScrub(atM); }
  };
  const leave = () => { setCursor(null); onScrub(null); };

  return (
    <div class="route-profile" ref={host} style={margin ? { '--plot-left': `${margin.left}px`, '--plot-top': `${margin.top}px`, '--plot-bottom': `${margin.bottom}px` } : undefined} onPointerMove={scrub} onPointerDown={scrub} onPointerLeave={leave} onPointerCancel={leave}>
      <div class="route-section-host" ref={chart} />
      {cursor !== null && length > 0 ? <span class="route-cursor" style={{ '--cursor-x': `${left + cursor / length * plotW}px` }} /> : null}
      {scrubIndex !== null ? <p class="route-tile">{tile(samples[scrubIndex]!, values[scrubIndex] ?? null, groundNear(profile.groundAt, profile.ground, samples[scrubIndex]!.atM), units, reference, timeZone)}</p> : null}
    </div>
  );
}

/** Where along the route the pilot meets sunset, or null when the whole flight is in daylight (or none of it). */
function sunsetAlong({ samples, points, cumulative }: RouteProfile): number | null {
  const lit = (atM: number) => {
    const ms = etaAt(samples, atM), at = pointAlong(points, cumulative, atM);
    return ms !== null && solarPosition(at.lat, at.lon, ms).isDaylight;
  };
  const length = cumulative.at(-1) ?? 0;
  if (!samples.length || !lit(0) || lit(length)) return null;
  let lo = 0, hi = length;
  while (hi - lo > length / 200) { const mid = (lo + hi) / 2; if (lit(mid)) lo = mid; else hi = mid; }
  return hi;
}

/** `m` rounded to 100 m or 500 ft as shown, so axis labels read as round figures. */
export function roundShown(m: number, units: UnitSystem): number {
  const step = units === 'imperial' ? 500 * 0.3048 : 100;
  return Math.round(m / step) * step;
}

/** The scrub readout: time, then the hazard, or top of lift, climb and boundary-layer wind. */
function tile(sample: RouteSample, value: RouteSampleValues | null, groundM: number, units: UnitSystem, reference: AltitudeReference, timeZone: string): string {
  const parts = [cardHour(sample.etaMs, timeZone)];
  if (isHazard(value)) parts.push(`⚠ ${HAZARD_WORD[value!.hazard!] ?? 'Hazard'}`);
  if (!value || !value.covered) parts.push('—');
  else if (value.noLift) parts.push('▲ 0');
  else {
    const top = reference === 'msl' ? ceilingM(value) : (ceilingM(value) ?? NaN) - groundM;
    if (top !== null && Number.isFinite(top)) parts.push(`▲ ${formatAltitude(top, units)} ${reference.toUpperCase()}`);
    if (value.climbMps !== null) parts.push(`↑ ${formatClimbRate(value.climbMps, units)}`);
  }
  if (value?.windMps != null) parts.push(`${value.windFromDeg === null ? '' : `${compassPoint(value.windFromDeg)} `}${displayedWindSpeed(value.windMps, units) ?? 0} ${windSpeedUnitLabel(units)}`);
  return parts.join(' · ');
}
