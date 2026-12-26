/** The lift over every launch, as a line up to its top in the colour of its climb rate. The open launch has the mast. */
import { line, type FrameContext } from '@av/map/relief';
import { isLifting, type Spot } from '@av/pilot';
import { liftColor, objects3d } from '@av/tokens';
import { launchesInView } from '../../map/launches.ts';
import { inked, type SceneObjects } from './shared.ts';

const { stem: look } = objects3d;
const HALO = inked(look.halo);

export function stems({ flat, marks }: SceneObjects, context: FrameContext, open: Spot | null): void {
  const { world } = context;
  for (const { spot, assessment } of launchesInView()) {
    const { facts } = assessment;
    if (spot.id === open?.id) continue;
    if (!facts || !isLifting(facts) || facts.top === null || !world.inside(...spot.at)) continue;
    const { climb, top } = facts;
    const foot = world.toPoint(...spot.at, spot.alt);
    const cap = world.toPoint(...spot.at, top);
    line(flat, foot, cap, HALO, context);
    line(flat, foot, cap, inked({ ...look.line, color: liftColor(climb) }), context);
    marks.push({ kind: 'cap', at: cap, z: top, climb, id: spot.id });
  }
}
