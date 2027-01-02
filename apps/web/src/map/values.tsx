/** The values of the map at a point: of its layer, and the wind. Under the mouse on wide screens, at the centre on phones. */
import type { ComponentChildren } from 'preact';
import type { Pos } from '@av/pilot';
import { polar } from '@av/air/math';
import { clockNow, format, isWindShown, S, shownLayer } from '@av/state/view';
import { viewFeed, viewBox, viewScale } from '@av/state';
import { metresPerUnit, GROUND_CELL } from '@av/pilot';
import { valueOf, whole } from '@av/feed';
import { Mark } from '@av/ui';
import { WindValue } from '@av/charts';
import { layerAt, valueReader, windNow, windReading, xcHour } from './fields.ts';
import { LAYERS, withUnit, xcHazardText } from './layers.ts';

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
/** The layer's value and the wind at `at`, or null without either. */
/** PROTOTYPE: ground under the point, m MSL. */
function groundAt(at: Pos): number | null {
  const cell = Math.max(GROUND_CELL, metresPerUnit(at[1]) / viewScale() * 2);
  return valueOf(whole(viewFeed().relief(viewBox(), cell)))?.at(...at) ?? null;
}
/** PROTOTYPE: what height the drawn wind is at here, beyond what the slider says. */
function windHeightAt(at: Pos, ground: number | null): ComponentChildren {
  if (!isWindShown()) return null;
  const h = S.map.height;
  const f = format();
  if (h.kind === 'top') {
    if (shownLayer() === 'top') return null;
    if (valueOf(windReading())?.isAtSurface?.(...at)) return <span class="alt-top">⤒ –</span>;
    const top = valueReader('top')?.(...at);
    if (top == null) return null;
    return <span class="alt-top">⤒ {f.height(top)} {f.units.height} {S.above ? 'AGL' : 'MSL'}</span>;
  }
  if (h.kind === 'sea' && ground != null) {
    const clear = h.metres - ground;
    return clear <= 0 ? <span class="alt-under">below ground</span> : `${f.height(clear)} ${f.units.height} AGL`;
  }
  return null;
}
export function valuesAt(at: Pos): ComponentChildren {
  const content = layerContent(at);
  const blow = isWindShown() ? windNow()?.(...at) : null;
  const ground = groundAt(at);
  const wh = windHeightAt(at, ground);
  if (!content && !blow && ground == null) return null;
  return (
    <>
      <span class="alt-vals">
        {content}
        {blow && <WindValue format={format()} wind={polar(...blow)} />}
      </span>
      {(ground != null || wh) && (
        <span class="alt-row">
          {ground != null && <span>▲ {format().height(ground)} {format().units.height}</span>}
          {ground != null && wh && ' · '}
          {wh}
        </span>
      )}
    </>
  );
}
