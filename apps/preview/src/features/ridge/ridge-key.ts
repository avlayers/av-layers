/** The Ridge key: net climb on Climb's colours, then the four hatches as the map paints them (ridge-render.ts). */
import type { DisplayUnits } from '@av/client';
import { rgba } from '../../layers/bands';
import { displayUnit, type LegendModel } from '../controls/legend-model';
import { RIDGE_EXPERIMENTAL_NOTE, RIDGE_STOPS, ridgeHatchMarks } from './ridge-status';
import { RIDGE_WIND_AGL_M, SINK_MPS } from './ridge-rules';

export function ridgeLegend(units: DisplayUnits, hatches: boolean): LegendModel {
  const shown = displayUnit('m/s', units), height = displayUnit('m', units);
  const text = (value: number, unit = shown) => String(unit.digits < 0 ? Math.round(value * unit.factor / 10) * 10 : Number((value * unit.factor).toFixed(unit.digits)));
  return {
    title: `Ridge (${shown.unit})`,
    stops: RIDGE_STOPS.slice(1).map(({ at, r, g, b, a }, i) => ({ color: rgba([r, g, b, a]), label: i % 2 ? '' : text(at) })),
    reference: `${text(RIDGE_WIND_AGL_M, height)} ${height.unit} AGL · sink ${text(SINK_MPS)} ${shown.unit}`,
    note: RIDGE_EXPERIMENTAL_NOTE,
    noLift: '',
    cutoff: '',
    marks: ridgeHatchMarks(units, hatches),
    term: 'ridge'
  };
}
