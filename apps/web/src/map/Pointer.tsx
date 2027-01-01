/** The values of the map below the mouse: of its layer, and the wind. Shown while the map pans and zooms under it too. */
import { useEffect, useState } from 'preact/hooks';
import { useBeat, useMouse } from '../parts/hooks.ts';
import { mapStage } from './MapView.tsx';
import { onDrawn } from './scene.tsx';
import { valuesAt } from './values.tsx';

/** Closer to the upper edge than this the values are below the mouse, px. */
const ROOM = 60;
export function Pointer() {
  useBeat();
  const stage = mapStage()!;
  // Kept through drags and wheel zooms, which hold the ground under the mouse: it reads there as the map moves.
  const mouse = useMouse(
    () => stage.el,
    target => !target.closest('[data-mark]'),
    true
  );
  /* a thrown map, a wheel or the keys move the ground under a still mouse */
  const [, redrawn] = useState(0);
  const isOver = mouse !== null;
  useEffect(() => (isOver ? onDrawn(() => redrawn(n => n + 1)) : undefined), [isOver]);
  if (!mouse) return null;
  const x = mouse.x * stage.size.w;
  const y = mouse.y * stage.size.h;
  const values = valuesAt(stage.toWorld(x, y));
  if (!values) return null;
  return (
    <div
      class="pointed"
      aria-hidden="true"
      data-side={y < ROOM ? 'below' : 'above'}
      style={{ '--x': `${x}px`, '--y': `${y}px` }}
    >
      {values}
    </div>
  );
}
