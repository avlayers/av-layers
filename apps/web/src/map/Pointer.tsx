/** The values of the map below the mouse: of its layer, and the wind. */
import type { Pos } from '@av/pilot';
import { polar } from '@av/sky/math';
import { S, shownLayer } from '../core/state.ts';
import { useBeat, useMouse } from '../parts/hooks.ts';
import { WindValue } from '../parts/Values.tsx';
import { valueReader, windNow } from './fields.ts';
import { LAYERS, NOTHING } from './layers.ts';
import { mapStage } from './MapView.tsx';

/** The value of the layer with its unit. Null without one, and for the wind, which is beside it anyway. */
function layerText(at: Pos): string | null {
  const id = shownLayer();
  const value = id && id !== 'speed' ? valueReader(id)?.(...at) : null;
  if (!id || value == null) return null;
  const { step, format = step, unit, hasUnit } = LAYERS[id];
  const text = format(value);
  return hasUnit || text === NOTHING ? text : `${text} ${unit()}`;
}
/** Closer to the upper edge than this the values are below the mouse, px. */
const ROOM = 60;
export function Pointer() {
  useBeat();
  const mouse = useMouse(
    () => mapStage()!.el,
    target => !target.closest('[data-mark]')
  );
  if (!mouse) return null;
  const { size } = mapStage()!;
  const [x, y] = [mouse.x * size.w, mouse.y * size.h];
  const at = mapStage()!.toWorld(x, y);
  const text = layerText(at);
  const blow = S.map.wind || shownLayer() === 'speed' ? windNow()?.(...at) : null;
  if (!text && !blow) return null;
  return (
    <div
      class="pointed"
      aria-hidden="true"
      data-side={y < ROOM ? 'below' : 'above'}
      style={{ '--x': `${x}px`, '--y': `${y}px` }}
    >
      {text}
      {blow && <WindValue wind={polar(...blow)} />}
    </div>
  );
}
