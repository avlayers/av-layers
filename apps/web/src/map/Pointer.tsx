/** The values of the map below the mouse: of its layer, and the wind. Shown while the map pans and zooms under it too. */
import { useEffect, useState } from 'preact/hooks';
import { useBeat, useMouse } from '../parts/hooks.ts';
import { mapStage } from './stage.ts';
import { onDrawn } from './scene.ts';
import { valuesAt } from './values.tsx';

/** Closer to the upper edge than this the values are below the mouse, px. */
const ROOM = 60;
const isFree = (target: Element) => !target.closest('[data-mark]');
export function Pointer() {
  useBeat();
  const stage = mapStage()!;
  const mouse = useMouse(stage.el, isFree, true);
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
