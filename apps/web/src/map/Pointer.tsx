/** The values of the map below the mouse: of its layer, and the wind. */
import type { ComponentChildren } from 'preact';
import { valueOf } from '@av/feed';
import type { Pos } from '@av/pilot';
import { polar } from '@av/sky/math';
import { Mark } from '@av/ui';
import { clockNow } from '../core/clock.ts';
import { format } from '../core/format.ts';
import { S, shownLayer } from '../core/state.ts';
import { useBeat, useMouse } from '../parts/hooks.ts';
import { WindValue } from '../parts/Values.tsx';
import { layerAt, valueReader, windNow, xcHour } from './fields.ts';
import { LAYERS, withUnit, xcHazardText } from './layers.ts';
import { mapStage } from './MapView.tsx';

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const dirOf = (deg: number): string => COMPASS[Math.round(deg / 45) & 7]!;

function xcContent(at: Pos): ComponentChildren {
  const field = valueOf(layerAt('xc', xcHour()));
  if (!field) return null;
  if (field.hazardAt?.(...at))
    return (
      <span>
        <Mark kind="no" size="sm" /> {xcHazardText()}
      </span>
    );
  const value = field.at(...at);
  if (value == null || value < 1000) return null;
  const isApprox = field.approximateAt ? field.approximateAt(...at) : Boolean(field.approximate);
  const prefix = `${S.xc.shape === 'triangle' ? 'Δ ' : ''}${isApprox ? '≈' : ''}`;
  const dist = `${LAYERS.xc.format!(value)} ${LAYERS.xc.unit()}`;
  const deg = S.xc.shape === 'open' && value >= 10_000 ? (field.bearingAt?.(...at) ?? null) : null;
  const dir = deg !== null ? ` · ${dirOf(deg)}` : '';
  const peakMs = S.xc.window === 'day' ? (field.peakAt?.(...at) ?? null) : null;
  const peak = peakMs !== null ? ` @ ${format().clock(clockNow().t(peakMs))}` : '';
  return `${prefix}${dist}${dir}${peak}`;
}
/** The value of the layer with its unit. Null without one, and for the wind, which is beside it anyway. */
function layerContent(at: Pos): ComponentChildren {
  const id = shownLayer();
  if (!id || id === 'speed') return null;
  if (id === 'xc') return xcContent(at);
  const value = valueReader(id)?.(...at);
  if (value == null) return null;
  const { step, format: fmt = step } = LAYERS[id];
  return withUnit(id, fmt(value));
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
  const content = layerContent(at);
  const blow = S.map.wind || shownLayer() === 'speed' ? windNow()?.(...at) : null;
  if (!content && !blow) return null;
  return (
    <div
      class="pointed"
      aria-hidden="true"
      data-side={y < ROOM ? 'below' : 'above'}
      style={{ '--x': `${x}px`, '--y': `${y}px` }}
    >
      {content}
      {blow && <WindValue wind={polar(...blow)} />}
    </div>
  );
}
