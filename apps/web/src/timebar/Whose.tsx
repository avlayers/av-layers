/** The name of the launch that the hours are from while none is open. The map has an orange ring around it. */
import { widthOf } from '@av/sky/svg';
import { representative } from '../core/bars.ts';

interface Place {
  readonly x: number;
  readonly y: number;
  /** The most that the name may take, px. */
  readonly width: number;
}
/** The most that a name takes of the hours of a day that are `w` px wide, and what the open one takes, px. */
export const nameRoom = (w: number): number => w * 0.4;
export function nameWidth(w: number): number {
  const name = representative()?.name ?? '';
  return Math.min(nameRoom(w), widthOf(name, '2xs'));
}
export function Whose({ x, y, width }: Place) {
  const name = representative()?.name;
  return name ? (
    <b class="whose" style={{ '--x': `${x}px`, '--y': `${y}px`, '--w': `${width}px` }}>
      {name}
    </b>
  ) : null;
}
