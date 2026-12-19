/** The Ridge key: net climb on Climb's colours, then the four hatches as the map paints them (ridge-render.ts). */
import type { UnitSystem } from '@av/client';
import { displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { rgba } from '../../layers/bands';
import { scalarLayer } from '../../layers/registry';
import { sampleStops } from '../../themes/palette';
import { displayUnit, type LegendModel } from '../controls/legend-model';
import { HATCH, RELIEF_MIN_M, RidgeState, SINK_MPS, TOO_STRONG_MPS } from './ridge-rules';

/** Climb's record: Ridge draws net climb on its ramp and range. */
export const CLIMB = scalarLayer('thermal-velocity')!;
/** Net climb at each swatch's start (m/s); labelled at the first, third, fifth and last. */
const EDGES = [0.3, 0.6, 1, 1.5, 2.5, 3.5, 5] as const;

const wash = (state: number) => { const [r, g, b, a] = HATCH[state]!; return rgba([r, g, b, Math.round(a * 0.2)]); };
const ink = (state: number) => rgba(HATCH[state]!);
/** The map's diagonal: 2 px every 8 px along a row, which is 1.4 px every 5.66 px across it. */
const diagonal = (deg: number, colour: string, from = 0, width = 1.4) => `repeating-linear-gradient(${deg}deg, transparent 0 ${from}px, ${colour} ${from}px ${from + width}px, transparent ${from + width}px 5.66px)`;
const twoTone = (deg: number) => `${diagonal(deg, ink(RidgeState.TooStrong), 0, 0.7)}, ${diagonal(deg, 'rgb(255 255 255 / 0.9)', 0.7, 0.7)}`;

/** Swatches in the order the map paints over each other: too strong, lee, stable air, unknown. */
const marks = (tooStrong: string) => [
  { color: `${twoTone(45)}, ${twoTone(-45)}, ${wash(RidgeState.TooStrong)}`, label: tooStrong },
  { color: `${diagonal(45, ink(RidgeState.Lee))}, ${wash(RidgeState.Lee)}`, label: 'lee' },
  { color: `repeating-linear-gradient(0deg, ${ink(RidgeState.Stable)} 0 1px, transparent 1px 6px), ${wash(RidgeState.Stable)}`, label: 'inversion' },
  { color: `radial-gradient(circle at 1px 1px, ${ink(RidgeState.Unknown)} 1px, transparent 1.4px) 0 0 / 6px 6px, ${wash(RidgeState.Unknown)}`, label: 'unknown' }
];

export function ridgeLegend(units: UnitSystem): LegendModel {
  const shown = displayUnit('m/s', units), height = displayUnit('m', units), out = new Uint8Array(4);
  const text = (mps: number) => shown.digits < 0 ? String(Math.round(mps * shown.factor / 10) * 10) : String(mps);
  return {
    title: `Ridge (${shown.unit})`,
    stops: EDGES.map((edge, i) => {
      sampleStops(CLIMB.stops.stone, edge, out);
      return { color: rgba([out[0]!, out[1]!, out[2]!, Math.max(out[3]!, 40)]), label: i % 2 === 0 || i === EDGES.length - 1 ? text(edge) : '' };
    }),
    reference: `${Math.round(50 * height.factor / 10) * 10} ${height.unit} AGL · sink ${text(SINK_MPS)} ${shown.unit}`,
    noLift: `Relief < ${Math.round(RELIEF_MIN_M * height.factor / 10) * 10} ${height.unit} clear`,
    cutoff: '',
    marks: marks(`too strong ≥ ${displayedWindSpeed(TOO_STRONG_MPS, units)} ${windSpeedUnitLabel(units)}`)
  };
}
