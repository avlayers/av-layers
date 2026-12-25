/** The lift over every launch, as a line up to its top in the colour of its climb rate. */
import { band, type FrameContext } from '@av/map/relief';
import { isLifting } from '@av/pilot';
import { liftColor } from '@av/tokens';
import { launchesInView } from '../../map/launches.ts';
import { HALO, shade, type SceneObjects } from './shared.ts';

export function stems({ flat, marks }: SceneObjects, { world, axes, zoom }: FrameContext): void {
  const back = axes.z;
  for (const { spot, assessment } of launchesInView()) {
    const { facts } = assessment;
    if (!facts || !isLifting(facts) || facts.top === null || !world.inside(...spot.at)) continue;
    const { climb, top } = facts;
    const foot = world.toPoint(...spot.at, spot.alt);
    const cap = world.toPoint(...spot.at, top);
    band(flat, foot, cap, zoom * 0.0075, HALO, 0.8, back, zoom * 0.011);
    band(flat, foot, cap, zoom * 0.0045, shade(liftColor(climb)), 1, back, zoom * 0.0085);
    marks.push({ kind: 'cap', at: cap, z: top, climb, id: spot.id });
  }
}
