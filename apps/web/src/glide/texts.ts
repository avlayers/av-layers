/** The glide in words, for its pane and for shared pictures. */
import { distance, heightCheck, nameOf, wayReason, type Glide } from '@av/pilot';
import { format } from '../core/format.ts';
import { glideWing, S } from '../core/state.ts';
import type { GlideNow } from './model.ts';

/** The reason of the verdict. One at the goal says so, because the launch in the title has a verdict of its own. */
export function glideReason(now: GlideNow): string {
  const { metres, line } = now;
  const isAtGoal = metres !== null && line !== null && metres >= line.metres;
  return (isAtGoal ? 'Goal: ' : '') + wayReason(now);
}
/** The height at the goal, or why the glide does not reach it. */
export function arrivalText(line: Glide): string {
  const { verdict, reason } = heightCheck(line, glideWing(S).goalHeight);
  if (verdict === 'no') return nameOf(reason).toLowerCase();
  return `arrival ${format().altitude(line.arrivalHeight)} AGL`;
}
interface Way extends Pick<GlideNow, 'line' | 'goal'> {
  readonly start: Pick<GlideNow['start'], 'at'>;
}
/** Distance to the goal, null without one. */
export const lengthText = ({ line, goal, start }: Way): string | null =>
  goal && format().distance(line?.metres ?? distance(start.at, goal));
