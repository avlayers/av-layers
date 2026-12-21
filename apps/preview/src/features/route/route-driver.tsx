import { checkedHour, formatAltitude, hasNativeProfiles, pointCardValues, shortTimeZoneNameAt, type PinnedBuild, type UnitSystem } from '@av/client';
import { baseUnits, compassPoint, displayedGustSpeed, displayedWindSpeed, formatPrecipitation, windSpeedUnitLabel } from '@av/contracts/units';
import { Glyph } from '../../ui/glyphs';
import { modelRunLabel } from '../controls/topbar-model';
import { googleMapsLink } from '../point/elsewhere';
import { useSurfaceSample } from '../point/use-surface-sample';
import { EdgeBadge, gustWindowLabel, verdictItems } from '../point/point-widgets';
import { nearestFrame, type RouteFrame, type Turnpoint } from './route-model';
import { clockText, roundedClockMs } from './route-profile';
import type { RouteActions } from './route-strip';
import type { RouteHost } from './route-types';
import type { verdictBadge } from './route-verdict';

export interface Finish {
  readonly build: PinnedBuild | null;
  readonly frames: readonly RouteFrame[];
  readonly api: RouteHost['api'];
}

interface DriverProps extends Finish {
  point: Turnpoint;
  ground?: number;
  timeZone: string;
  units: UnitSystem;
  speed: string;
  eta: number | null;
  coarse: boolean;
  end: string;
  status: string;
  warning: ReturnType<typeof verdictBadge> | null;
  failed: boolean;
  actions: RouteActions;
  onCopy(): void;
}

/** The destination stays in view even when the route cannot supply an arrival or a weather hour. */
export function Driver({ point, ground, timeZone, units, speed, eta, coarse, end, status, warning, failed, actions, onCopy, build, frames, api }: DriverProps) {
  const id = eta === null ? null : nearestFrame(frames, eta);
  const frame = frames.find(f => f.id === id);
  const shown = eta === null ? null : roundedClockMs(eta, coarse);
  const date = shown === null ? '' : new Date(shown).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone });
  const zone = shown === null ? '' : shortTimeZoneNameAt(shown, timeZone);
  const coords = `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
  return (
    <div class="route-driver">
      <header class="route-head">
        <b class="route-distance">Finish flag</b>
        <span>{modelRunLabel(build)} · {speed}</span>
        <button type="button" class="route-close" aria-label="Close the route" onClick={actions.close}><Glyph id="close" width={12} height={12} /></button>
      </header>
      <div class="route-stat"><b>{coords}</b>{ground != null && Number.isFinite(ground) && <span>{formatAltitude(ground, units)} MSL</span>}</div>
      <div class="route-row">
        <div>{date && `${date} ${zone} · `}ETA<br /><b class="route-distance">{end || status}</b></div>
        <div>Weather<br /><b class="route-distance">{frame ? clockText(frame.validMs, timeZone, shown!) : '—'}</b></div>
        {failed && <button type="button" class="route-close" aria-label="Retry" onClick={actions.retry}><Glyph id="retry" width={16} height={16} /></button>}
      </div>
      {warning && <div>Route <span class="route-verdict" data-tone={warning.tone} role="img" aria-label={warning.label} title={warning.label}><Glyph id={warning.glyph} width={14} height={14} />{warning.figure}</span></div>}
      {build && frame && <Weather key={`${build.manifest.buildId}/${frame.id}/${point.lat}/${point.lon}`} build={build} api={api} id={frame.id} point={point} units={units} />}
      <div class="route-row">
        <a class="route-ooh-action" href={googleMapsLink(point).url} target="_blank" rel="noopener noreferrer">Maps <Glyph id="external" width={14} height={14} /></a>
        <button type="button" aria-label="Copy driver link" onClick={onCopy}><Glyph id="copy" width={14} height={14} /> Driver link</button>
        <button type="button" onClick={() => actions.driver(false)}>Full task</button>
      </div>
    </div>
  );
}

/** Route packs carry boundary-layer winds. Use the point card’s precipitation source online and offline. */
function Weather({ api, build, id, point, units }: Pick<DriverProps, 'api' | 'point' | 'units'> & { build: PinnedBuild; id: string }) {
  const frame = useSurfaceSample(api, build, id, point, hasNativeProfiles(build));
  if (!frame) return <div role="status">{frame === null ? 'Weather unavailable' : '…'}</div>;
  const values = pointCardValues(frame, build);
  const { windFromDeg, windMps, gustMps, gustWindowH, precipWindowH, stars } = values;
  const from = windFromDeg === null ? '' : compassPoint(windFromDeg);
  const wind = windMps === null ? '—' : displayedWindSpeed(windMps, units);
  const gust = gustMps === null ? '—' : displayedGustSpeed(gustMps, units);
  const mm = frame.layers['precip-rate']?.status === 'valid' ? frame.layers['precip-rate'].value : null;
  const rain = mm === null ? '—' : `${formatPrecipitation(mm, units)} ${baseUnits(units) === 'imperial' ? 'in' : 'mm'}/h`;
  const support = precipWindowH == null ? '' : precipWindowH ? `${precipWindowH}h mean` : 'instant';
  const checked = stars && checkedHour(stars);
  return (
    <div role="status">
      <div class="route-row">
        <div>SFC · Gust {gustWindowLabel(gustWindowH)}<br /><b>{from} {wind} G{gust} {windSpeedUnitLabel(units)}</b></div>
        <div>Precip {support}<br /><b>{rain}</b></div>
      </div>
      {checked === 'warning' && stars
        ? verdictItems(stars).map(item => <span key={item.glyph} class="route-verdict" data-tone="hazard"><Glyph id={item.glyph} width={14} height={14} />{item.word}</span>)
        : checked === 'clear' ? stars?.text : 'Incomplete'}
      {stars?.boundaryIncomplete && <EdgeBadge />}
    </div>
  );
}
