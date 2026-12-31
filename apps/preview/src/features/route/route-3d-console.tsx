/** V1's 3D console: the shared `@av/route3d/console` with v1 units and glyphs. */
import type { ComponentChildren } from 'preact';
import { formatAltitude, formatClimbRate, type DisplayUnits } from '@av/client';
import { compassPoint, displayedGustSpeed, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { Route3DConsole, type Route3DIcon, type Route3DReadout } from '@av/route3d/console';
import type { Route3DTelemetry } from '@av/route3d/contract';
import '@av/route3d/console.css';
import { Glyph, type GlyphId } from '../../ui/glyphs';
import type { AltitudeReference } from '../../layers/lift';
import { v1Format } from './route-3d-point';
import { clockText } from './route-profile';

const GLYPH: Readonly<Record<Route3DIcon, GlyphId>> = { play: 'play', pause: 'pause-bars', settings: 'settings', warn: 'warn' };
const icon = (id: Route3DIcon) => <Glyph id={GLYPH[id]} width={14} height={14} />;

/** `"1,234 m"` as `["1,234", "m"]`. */
const split = (text: string): readonly [string, string] => {
  const at = text.lastIndexOf(' ');
  return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
};

/** The telemetry in the pilot's units, the clock in the place's time zone. */
export function v1Readout(units: DisplayUnits, timeZone: string, reference: AltitudeReference, startMs?: number): (t: Route3DTelemetry) => Route3DReadout {
  return t => {
    const [alt, altUnit] = split(t.phase === 'point' ? v1Format(units, reference).top(t.altM, t.groundM) : formatAltitude(t.altM, units));
    const [vario, varioUnit] = split(formatClimbRate(t.varioMps ?? 0, units));
    return {
      clock: clockText(t.timeMs ?? Infinity, timeZone, startMs),
      speed: String(displayedWindSpeed(t.groundSpeedMps, units) ?? 0),
      speedUnit: windSpeedUnitLabel(units),
      course: compassPoint(t.courseDeg),
      vario: t.varioMps === null ? null : `${t.varioMps >= 0 ? '+' : ''}${vario}`,
      varioUnit,
      alt,
      altUnit,
      agl: split(formatAltitude(t.aglM, units))[0],
      wind: t.windSpeedMps === null ? null : String(displayedWindSpeed(t.windSpeedMps, units) ?? ''),
      windFrom: t.windFromDeg === null ? null : compassPoint(t.windFromDeg),
      gust: t.gustMps == null ? null : String(displayedGustSpeed(t.gustMps, units) ?? '')
    };
  };
}

type V1ConsoleProps = Omit<Parameters<typeof Route3DConsole>[0], 'icon' | 'children'> & { readonly children?: ComponentChildren };

export function V1FlightConsole(p: V1ConsoleProps) {
  return <Route3DConsole {...p} icon={icon} />;
}
