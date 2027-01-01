/** On a phone, the values of the map at the centre of its free part, where a ring marks it: they follow the map as it pans and zooms. */
import { useEffect, useState } from 'preact/hooks';
import { inPane, isIn3d } from '@av/state/view';
import { isMapHidden } from '../parts/pane/index.ts';
import { mapStage } from './stage.ts';
import { onDrawn } from './scene.ts';
import { valuesAt } from './values.tsx';

/** Room the values take below the ring, px. */
const ROOM = 64;
/** Not while a place, a route or a glide reads its own point. */
const isFree = (): boolean => {
  const pane = inPane();
  return (!pane || pane === 'layers' || pane === 'board') && !isIn3d() && !isMapHidden();
};
export function Centre() {
  const [, redrawn] = useState(0);
  useEffect(() => onDrawn(() => redrawn(n => n + 1)), []);
  const stage = mapStage();
  if (!stage || !isFree()) return null;
  const { x: wx, y: wy } = stage.view;
  const [x, y] = stage.at(wx, wy);
  const values = valuesAt([wx, wy]);
  if (!values) return null;
  /* above the ring when the map's free part has no room for the values below it */
  const { h, below } = stage.size;
  return (
    <div class="centred" aria-hidden="true" style={{ '--x': `${x}px`, '--y': `${y}px` }}>
      <i />
      <div class="pointed" data-side={y + ROOM > h - below ? 'above' : 'below'}>
        {values}
      </div>
    </div>
  );
}
