/** The values of the map at a point: of its layer, the wind, and the altitudes there. Under the mouse on wide screens, at the centre on phones. */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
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
/** Least time between two readings of the values of a moving point, ms: they change about as fast as a glance can read them. */
export const STEADY_MS = 200;
/** Where the point is on the screen moves more than this from one draw to the next, it has jumped, px: a pan moves the map under it, not the point. */
const JUMP_PX = 48;
/**
 * The values at `at`, whose place on the screen is `on`, as they follow a moving point: read again at most every `STEADY_MS`, and
 * once more where it rests. A still point, or one that jumps, reads at once. The times and places it keeps are refs written in render.
 */
export function useSteadyValues(at: Pos | null, on: Pos): ComponentChildren {
  const read = useRef<{
    readonly at: Pos;
    readonly ms: number;
    readonly values: ComponentChildren;
    readonly isFirst: boolean;
  }>();
  const drawnOn = useRef(on);
  /* set by the wake: timers may fire a fraction of a ms before the reading is due */
  const woken = useRef(false);
  const [, wake] = useState(0);
  const ms = performance.now();
  const last = read.current;
  const isDue =
    !at ||
    !last?.values ||
    /* the map can still settle in the frames after the values first show */
    last.isFirst ||
    woken.current ||
    ms - last.ms >= STEADY_MS ||
    (at[0] === last.at[0] && at[1] === last.at[1]) ||
    Math.hypot(on[0] - drawnOn.current[0], on[1] - drawnOn.current[1]) > JUMP_PX;
  drawnOn.current = on;
  woken.current = false;
  /* one wake for each reading held back */
  const heldSince = isDue ? null : last!.ms;
  useEffect(() => {
    if (heldSince === null) return;
    const late = setTimeout(
      () => {
        woken.current = true;
        wake(n => n + 1);
      },
      heldSince + STEADY_MS - performance.now()
    );
    return () => clearTimeout(late);
  }, [heldSince]);
  if (!at) read.current = undefined;
  else if (isDue) read.current = { at, ms, values: valuesAt(at), isFirst: !last?.values };
  return read.current?.values ?? null;
}
