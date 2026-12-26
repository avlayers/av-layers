/** The glide in words, for its pane and for shared pictures. */
import { distance, REASONS, type Glide } from '@av/pilot';
import { format } from '../core/format.ts';
import type { GlideNow } from './model.ts';

/** The reason of the verdict, with the name of the airspace if that is the reason. */
export function glideReason({ reason, zone }: Pick<GlideNow, 'reason' | 'zone'>): string {
  if (zone && reason === 'airspace') return `Through ${zone.name}`;
  return reason ? REASONS[reason].name : '';
}
export const arrivalText = ({ ok, arrivalHeight }: Glide): string =>
  ok ? `arrives ${format().altitude(arrivalHeight)} above the ground` : 'too low';
/** Distance to the goal, or without one the area in reach. */
export function lengthText({ line, goal, start, map }: GlideNow): string {
  const { distance: far, area } = format();
  return goal ? far(line?.metres ?? distance(start.at, goal)) : area(map.reach.area);
}
