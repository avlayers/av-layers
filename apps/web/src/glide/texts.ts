/** The glide in words, for its pane and for shared pictures. */
import { distance, heightCheck, REASONS, type Glide } from '@av/pilot';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import type { GlideNow } from './model.ts';

/** The reason of the verdict, with the name of the airspace if that is the reason. */
export function glideReason({ reason, zone }: Pick<GlideNow, 'reason' | 'zone'>): string {
  if (zone && reason === 'airspace') return `Through ${zone.name}`;
  return reason ? REASONS[reason].name : '';
}
/** The height at the goal, or why the glide does not reach it. */
export function arrivalText(line: Glide): string {
  const { verdict, reason } = heightCheck(line, S.glide.goalHeight);
  if (verdict === 'no' && reason) return REASONS[reason].name.toLowerCase();
  return `arrives ${format().altitude(line.arrivalHeight)} above the ground`;
}
/** Distance to the goal, or without one the area in reach. */
export function lengthText({ line, goal, start, map }: GlideNow): string {
  const { distance: far, area } = format();
  return goal ? far(line?.metres ?? distance(start.at, goal)) : area(map.reach.area);
}
