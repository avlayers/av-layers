/** With nothing open every launch carries its lift: a stem as high as you get, as warm as it is strong. */
import { band, WHITE, type Kit } from '@av/map/relief';
import { liftTone, RULES } from '@av/sky';
import { launchesInView } from '../../map/launches.ts';
import { shade, type Things } from './shared.ts';

export function stems({ flat, marks }: Things, { world, axes, zoom }: Kit): void {
  const back = axes.z;
  for (const { spot, look } of launchesInView()) {
    const { climb = null, top = null, storm = null } = look.facts ?? {};
    const isLifting = climb !== null && climb >= RULES.climbMin && (storm ?? 0) < 2;
    if (!isLifting || top === null || !world.inside(...spot.at)) continue;
    const foot = world.at(...spot.at, spot.alt);
    const cap = world.at(...spot.at, top);
    band(flat, foot, cap, zoom * 0.0075, WHITE, 0.8, back, zoom * 0.011);
    band(flat, foot, cap, zoom * 0.0045, shade(liftTone(climb)), 1, back, zoom * 0.0085);
    marks.push({ kind: 'cap', at: cap, z: top, climb, id: spot.id });
  }
}
