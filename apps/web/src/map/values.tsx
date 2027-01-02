/** The values of the map at a point: of its layer, the wind, and the altitudes there. Under the mouse on wide screens, at the centre on phones. */
import type { ComponentChildren } from 'preact';
import { valueOf } from '@av/feed';
import { signed, type Pos } from '@av/pilot';
import { polar } from '@av/air/math';
import { clockNow, format, isWindShown, S, shownLayer } from '@av/state/view';
import { Icon, Mark } from '@av/ui';
import { WindValue } from '@av/charts';
import { groundAt, layerAt, surfaceNow, valueReader, windNow, xcHour } from './fields.ts';
import { LAYERS, NOTHING, withUnit, xcHazardText } from './layers.ts';

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

function xcContent(at: Pos): ComponentChildren {
  const f = valueOf(layerAt('xc', xcHour()));
  if (!f) return null;
  if (f.hazardAt?.(...at))
    return (
      <span>
        <Mark kind="no" size="sm" /> {xcHazardText()}
      </span>
    );
  const v = f.at(...at);
  if (v == null || v < 1000) return null;
  const approx = f.approximateAt?.(...at) ?? f.approximate;
  const deg = S.xc.shape === 'open' && v >= 10_000 ? f.bearingAt?.(...at) : undefined;
  const peak = S.xc.window === 'day' ? f.peakAt?.(...at) : undefined;
  return `${S.xc.shape === 'triangle' ? 'Δ ' : ''}${approx ? '≈' : ''}${withUnit('xc', LAYERS.xc.step(v))}${deg != null ? ` · ${COMPASS[Math.round(deg / 45) & 7]}` : ''}${peak != null ? ` @ ${format().clock(clockNow().t(peak))}` : ''}`;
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
/** The altitude of the drawn wind at `at` that its slider does not tell: the top of the lift there, or the height above the ground of one above the sea. */
function windAltitude(at: Pos, ground: number | null): ComponentChildren {
  if (!isWindShown()) return null;
  const { height } = S.map;
  if (height.kind === 'sea')
    return ground === null ? null : `${signed(height.metres - ground, format().height)} ${format().units.height} AGL`;
  /* the Top of lift layer beside it has the same value */
  if (height.kind !== 'top' || shownLayer() === 'top') return null;
  const top = surfaceNow()(...at) ? NOTHING : valueReader('top')?.(...at);
  return (
    top != null && (
      <span>
        <Icon id="top" size="xs" />
        {typeof top === 'number' ? withUnit('top', LAYERS.top.step(top)) : top}
      </span>
    )
  );
}
/** The layer's value and the wind at `at`, and below them the ground and the altitude of the wind; null without any. */
export function valuesAt(at: Pos): ComponentChildren {
  const content = layerContent(at);
  const blow = isWindShown() ? windNow()?.(...at) : null;
  const ground = groundAt(at);
  const altitude = windAltitude(at, ground);
  if (!content && !blow && ground === null && !altitude) return null;
  return (
    <>
      {(content || blow) && (
        <span>
          {content}
          {blow && <WindValue format={format()} wind={polar(...blow)} />}
        </span>
      )}
      {(ground !== null || altitude) && (
        <small>
          {ground !== null && <span>▲ {`${format().height(ground)} ${format().units.height}`}</span>}
          {altitude}
        </small>
      )}
    </>
  );
}
