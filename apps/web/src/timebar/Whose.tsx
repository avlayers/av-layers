/** The name of the launch that the hours are from while none is open. The map has an orange ring around it. */
import { representative } from '../core/bars.ts';

interface Place {
  readonly x: number;
  readonly y: number;
  /** The most that the name may take, px. */
  readonly width: number;
}
export function Whose({ x, y, width }: Place) {
  const name = representative()?.name;
  return name ? (
    <b class="whose" style={{ '--x': `${x}px`, '--y': `${y}px`, '--w': `${width}px` }}>
      {name}
    </b>
  ) : null;
}
