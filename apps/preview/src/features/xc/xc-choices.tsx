import { baseUnitSystem, formatNumber, type DisplayUnits } from '@av/client';
import type { XcPolarId } from '@av/contracts/layers';
import {
  displayedGustSpeed, displayedWindSpeed, KPH_PER_MPS, METRES_PER_FOOT, METRES_PER_MILE, windSpeedUnitLabel
} from '@av/contracts/units';
import type { RouteEstimateResponse, SuggestedXcRoute, UnflyableCause, XcWindowMode } from '@av/contracts/xc-route';
import type { GlyphId } from '../../ui/glyphs';
import { cardHour } from '../point/point-widgets';

export const WING_CHOICES: readonly (readonly [XcPolarId, string, string])[] = [
  ['pg-club', 'Club', 'Club paraglider'],
  ['pg-sport', 'Sport', 'Sport paraglider'],
  ['pg-comp', 'Comp', 'Comp paraglider'],
  ['hang-glider', 'HG', 'Hang glider']
];

export const WINDOW_CHOICES: readonly (readonly [XcWindowMode, string])[] = [
  ['hour', 'From hour'],
  ['day', 'Day peak']
];

type CauseEntry = readonly [GlyphId | null, string, string?, 1?];
const CAUSE_META: Readonly<Record<UnflyableCause, CauseEntry>> = {
  'airspace-surface': ['no-go', 'Airspace', 'Airspace nearby', 1],
  'airspace-ceiling': ['airspace', 'Airspace', 'Airspace nearby', 1],
  storm: ['storm', 'Storm', 'Storm nearby', 1],
  rain: ['rain', 'Precip', 'Precip nearby', 1],
  'low-cloud': ['clouds', 'Low cloud', 'Low cloud nearby', 1],
  gusts: ['gust', 'Gusts', 'Gusts nearby', 1],
  'wind-aloft': ['wind-aloft', 'Wind aloft', 'Wind aloft nearby', 1],
  hazard: ['warn', 'Hazard at start', 'Hazard nearby', 1],
  'low-top': ['lift', 'Low ceiling'],
  'no-lift': ['climb', 'No lift'],
  'no-route': ['xc-distance', 'No XC route'],
  unavailable: ['info', 'No forecast'],
  'outside-domain': ['info', 'Outside coverage'],
  'no-daylight': [null, 'Night']
};

const hourAt = (ms: number, timeZone?: string) => timeZone ? cardHour(ms, timeZone) : `${new Date(ms).toISOString().slice(11, 16)} UTC`;
/** Where the run's forecast ends in daylight (#2370), or nothing. */
const forecastEnds = (at: string | undefined, timeZone?: string) => {
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? `Forecast ends ${hourAt(ms, timeZone)}` : null;
};
/** Causes a cut forecast explains better than they do. */
const CUT_CAUSES: ReadonlySet<UnflyableCause> = new Set(['no-lift', 'no-route', 'low-top']);

export function formatUnflyable(
  summary: Pick<RouteEstimateResponse['summary'], 'unflyableReason' | 'unflyableDetail' | 'forecastEndsAt'>,
  units: DisplayUnits,
  timeZone?: string
): { readonly glyph: GlyphId | null; readonly label: string; readonly text: string; readonly tone: 'hazard' | 'muted' } {
  const d = summary.unflyableDetail;
  const cause: UnflyableCause = d?.cause ?? summary.unflyableReason ?? 'unavailable';
  const ends = CUT_CAUSES.has(cause) ? forecastEnds(summary.forecastEndsAt, timeZone) : null;
  if (ends) return { glyph: null, label: ends, text: ends, tone: 'muted' };
  const [glyph, base, near, haz] = CAUSE_META[cause];
  let label = d?.scope === 'corridor' && near ? near : base;
  if (d && d.scope !== 'corridor') {
    if (cause === 'airspace-ceiling') {
      if (d.flightLevel !== undefined) label = `Airspace FL${d.flightLevel}`;
      else if (d.ceilingM !== undefined) {
        const imp = baseUnitSystem(units) === 'imperial';
        const q = imp ? Math.round(d.ceilingM / METRES_PER_FOOT / 50) * 50 : Math.round(d.ceilingM / 10) * 10;
        label = `Airspace ${formatNumber(q)} ${imp ? 'ft' : 'm'}${d.ceilingDatum === 'AGL' ? ' AGL' : ''}`;
      }
    } else if (d.windKmh !== undefined && d.windKmh > 0) {
      if (cause === 'gusts') {
        const s = displayedGustSpeed(d.windKmh / KPH_PER_MPS, units);
        if (s !== null && s > 0) label = `Gusts ${s} ${windSpeedUnitLabel(units)}`;
      } else if (cause === 'wind-aloft') {
        const s = displayedWindSpeed(d.windKmh / KPH_PER_MPS, units);
        if (s !== null && s > 0) label = `Wind aloft ${s} ${windSpeedUnitLabel(units)}`;
      }
    }
  }
  const ms = d?.validTime ? Date.parse(d.validTime) : NaN;
  const when = Number.isFinite(ms) ? hourAt(ms, timeZone) : '';
  return { glyph, label, text: when ? `${label} · ${when}` : label, tone: haz ? 'hazard' : 'muted' };
}

export function xcTaskCue(found: SuggestedXcRoute, forecastEndsAt?: string, timeZone?: string): readonly ['grid-edge' | 'warn', string] | null {
  if (found.domainClipped) return ['grid-edge', 'Model edge'];
  const ends = forecastEnds(forecastEndsAt, timeZone);
  if (ends) return ['warn', ends];
  return found.robustLate30m ? null : ['warn', 'Tight window'];
}

export const dispDist = (km: number, imp: boolean) => Math.round(imp ? (km * 1000) / METRES_PER_MILE : km);

export function xcChoiceRow<T extends string>(
  label: string,
  cur: T,
  items: readonly (readonly [id: T, text: string, tip?: string, sym?: string])[],
  pick: (v: T) => void,
  route = false
) {
  return (
    <div class={route ? 'route-speed-head' : 'more-row'} role="group" aria-label={label}>
      <span class={route ? 'route-pop-label' : 'more-row-label'}>{label}</span>
      <span class={route ? 'route-wing-choices route-speed-mode' : 'more-choices'}>
        {items.map(([id, text, tip, sym]) => (
          <button key={id} id={route ? undefined : `xc-${id}`} type="button" aria-pressed={cur === id} aria-label={text === 'HG' && tip ? `HG: ${tip}` : tip ?? text} title={tip} onClick={() => pick(id)}>
            {sym ? <><span aria-hidden="true">{`${sym} `}</span>{text}</> : text}
          </button>
        ))}
      </span>
    </div>
  );
}
