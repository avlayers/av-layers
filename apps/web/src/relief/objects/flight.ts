/** The flight path in the colours of its verdicts, with an area down to the ground that shows its height. */
import { line, quad, type Corners, type FrameContext } from '@av/map/relief';
import type { Verdict } from '@av/pilot';
import { drawn, objects3d } from '@av/tokens';
import type { FlightPoint } from '../open.ts';
import { inked, type SceneObjects } from './shared.ts';

const { flight: look } = objects3d;
const HALO = inked(look.halo);
const lineOf = (verdict: Verdict) => {
  const color = drawn.verdict[verdict];
  return { line: inked({ ...look.line, color }), area: inked({ ...look.area, color }) };
};
const INK = { ok: lineOf('ok'), care: lineOf('care'), no: lineOf('no'), unknown: lineOf('unknown') };

export function flight({ flat }: SceneObjects, context: FrameContext, path: readonly FlightPoint[]): void {
  const { world } = context;
  const points = path.map(({ at, z, ground, verdict }) => ({
    air: world.toPoint(...at, z),
    foot: world.toPoint(...at, ground),
    ink: INK[verdict]
  }));
  /* the lines are drawn over the whole area, and the halo below the whole line */
  const halos: Corners = [];
  const lines: Corners = [];
  points.slice(1).forEach((to, i) => {
    const from = points[i]!;
    quad(flat, [from.foot, to.foot, from.air, to.air], to.ink.area);
    line(halos, from.air, to.air, HALO, context);
    line(lines, from.air, to.air, to.ink.line, context);
  });
  for (const value of [...halos, ...lines]) flat.push(value);
}
