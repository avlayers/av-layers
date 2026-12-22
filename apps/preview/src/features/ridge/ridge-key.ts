/** The Ridge key: net climb on Climb's colours, then the four hatches as the map paints them (ridge-render.ts). */
import type { DisplayUnits } from '@av/client';
import { displayedGustSpeed, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { rgba } from '../../layers/bands';
import { displayUnit, type LegendModel } from '../controls/legend-model';
import { RIDGE_EXPERIMENTAL_NOTE, RIDGE_STOPS } from './ridge-status';
import { HATCH, HATCH_GROUND, RidgeState, SINK_MPS, TOO_STRONG_GUST_MPS, TOO_STRONG_MPS } from './ridge-rules';

const ink = (state: RidgeState) => rgba(HATCH[state]!);
const ground = rgba(HATCH_GROUND);
/** The map's diagonal: 2 px every 8 px along a row, which is 1.4 px every 5.66 px across it. */
const stripe = (deg: number, bands: string, period = 5.66) => `repeating-linear-gradient(${deg}deg, ${bands}, transparent 0 ${period}px)`;
// A narrower dark stroke drops out at 1× on a light key.
const twoTone = (deg: number) => stripe(deg, `${ink(RidgeState.TooStrong)} 0 1.4px, #ffffffe6 0 2.1px`);

export function ridgeLegend(units: DisplayUnits, hatches: boolean): LegendModel {
  const shown = displayUnit('m/s', units), height = displayUnit('m', units);
  const text = (value: number, unit = shown) => String(unit.digits < 0 ? Math.round(value * unit.factor / 10) * 10 : Number((value * unit.factor).toFixed(unit.digits)));
  return {
    title: `Ridge (${shown.unit})`,
    stops: RIDGE_STOPS.slice(1).map(({ at, r, g, b, a }, i) => ({ color: rgba([r, g, b, a]), label: i % 2 ? '' : text(at) })),
    reference: `${text(50, height)} ${height.unit} AGL · sink ${text(SINK_MPS)} ${shown.unit}`,
    note: RIDGE_EXPERIMENTAL_NOTE,
    noLift: '',
    cutoff: '',
    marks: [
      { color: `${twoTone(45)}, ${twoTone(-45)}, ${ground}`, label: `too strong ≥ ${displayedWindSpeed(TOO_STRONG_MPS, units)} ${windSpeedUnitLabel(units)} · gust ${displayedGustSpeed(TOO_STRONG_GUST_MPS, units)}` },
      { color: `${stripe(45, `${ink(RidgeState.Lee)} 0 1.4px`)}, ${ground}`, label: 'lee' },
      { color: `${stripe(0, `${ink(RidgeState.Stable)} 0 1px`, 6)}, ${ground}`, label: 'inversion', term: 'inversion' as const },
      { color: `radial-gradient(circle at 1px 1px, ${ink(RidgeState.Unknown)} 1px, transparent 1.4px) 0 0 / 6px 6px, ${ground}`, label: 'unknown' }
    ].slice(hatches ? 0 : -1),
    term: 'ridge'
  };
}
