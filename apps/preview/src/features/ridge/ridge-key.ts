/** The Ridge key: net climb on Climb's colours, then the four hatches as the map paints them (ridge-render.ts). */
import type { UnitSystem } from '@av/client';
import { rgba } from '../../layers/bands';
import { scalarLayer } from '../../layers/registry';
import { sampleStops } from '../../themes/palette';
import { displayUnit, type LegendModel } from '../controls/legend-model';
import { HATCH, RidgeState, SINK_MPS } from './ridge-rules';

/** Net climb at each swatch's start (m/s); labelled at the first, third, fifth and last. */
const EDGES = [0.3, 0.6, 1, 1.5, 2.5, 3.5, 5] as const;

const hatch = (state: number, lines: (ink: string) => string) => {
  const colour = HATCH[state]!, ink = rgba(colour), wash = rgba([colour[0], colour[1], colour[2], Math.round(colour[3] * 0.2)]);
  return `${lines(ink)}, ${wash}`;
};
const diagonal = (deg: number) => (ink: string) => `repeating-linear-gradient(${deg}deg, ${ink} 0 1px, transparent 1px 5px)`;

/** Swatches the order the map paints over each other: too strong, lee, stable air, not modelled. */
const MARKS = [
  { color: hatch(RidgeState.TooStrong, ink => `${diagonal(45)(ink)}, ${diagonal(-45)(ink)}`), label: 'too strong' },
  { color: hatch(RidgeState.Lee, diagonal(45)), label: 'lee' },
  { color: hatch(RidgeState.Stable, ink => `repeating-linear-gradient(0deg, ${ink} 0 1px, transparent 1px 6px)`), label: 'stable air' },
  { color: hatch(RidgeState.NotModelled, ink => `radial-gradient(circle, ${ink} 1px, transparent 1.3px) 0 0 / 6px 6px`), label: 'not modelled' }
];

export function ridgeLegend(units: UnitSystem): LegendModel {
  const stops = scalarLayer('thermal-velocity')!.stops.stone, shown = displayUnit('m/s', units), out = new Uint8Array(4);
  const text = (mps: number) => shown.digits < 0 ? String(Math.round(mps * shown.factor / 10) * 10) : String(mps);
  return {
    title: `Ridge (${shown.unit})`,
    stops: EDGES.map((edge, i) => {
      sampleStops(stops, edge, out);
      return { color: rgba([out[0]!, out[1]!, out[2]!, Math.max(out[3]!, 40)]), label: i % 2 === 0 || i === EDGES.length - 1 ? text(edge) : '' };
    }),
    reference: `50 m AGL · sink ${text(SINK_MPS)} ${shown.unit}`,
    noLift: 'Relief under 30 m: clear',
    cutoff: '60 m terrain',
    marks: MARKS
  };
}
