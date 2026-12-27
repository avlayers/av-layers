/** The altitude of the wind on the map, as a column of air from the surface to the top of the lift. */
import type { WindHeight as Height } from '@av/feed';
import { clamp, f } from '@av/sky/math';
import { asSlider, drawing, path, placed, rect, words } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { belowButtons, frame, isLandscape } from '../core/size.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { windReading } from '../map/fields.ts';
import { wing } from '../paint/wing.ts';
import { hasLegend, rests } from '../parts/pane/index.ts';
import { heightAbove, heightBeside, RANGE, reference, setHeight } from './height.ts';

/** Size of the column, and of its two ends, which select the top of the lift and the surface, px. */
const WIDE = 44;
const HIGH = 236;
const SHORT = 146;
const END = 44;
/** Least difference between two numbers, m. */
const APART = 900;
/** A number is under the line of the slider up to this distance, px. */
const UNDER = 9;
/** The space above it and the button below it, and the scale of the map, which is above the list button beside a legend, px. */
const AROUND = 90;
const SCALE = 48;
/** As high as there is room on the map; null if there is none. */
function columnHeight(): number | null {
  if (isLandscape()) return SHORT;
  const room = frame.h - rests().below - belowButtons() - AROUND - (hasLegend() ? SCALE : 0);
  return [HIGH, SHORT].find(h => h <= room) ?? null;
}
/** The position of an altitude, px, and the altitude at a position. */
function positionOf(height: Height, h: number): number {
  if (height.kind === 'top') return END / 2;
  if (height.kind === 'surface') return h - END / 2;
  const { from, to, power } = RANGE[height.kind];
  return END + (1 - clamp((height.metres - from) / (to - from)) ** power) * (h - 2 * END);
}
function heightAt(y: number, h: number): Height {
  if (y < END) return { kind: 'top' };
  if (y > h - END) return { kind: 'surface' };
  const { from, to, power } = RANGE[reference()];
  const share = 1 - (y - END) / (h - 2 * END);
  return heightAbove(from + share ** (1 / power) * (to - from));
}
slider('height', {
  move({ y, el }) {
    const h = el.offsetHeight;
    setHeight(heightAt(y * h, h));
    render();
  },
  step: by => setHeight(heightBeside(S.map.height, by))
});

const REFERENCE = { ground: 'AGL', sea: 'MSL' } as const;
function nameOf(height: Height): string {
  if (height.kind === 'top') return 'Top of lift';
  if (height.kind === 'surface') return 'Surface';
  return `${format().altitude(height.metres)} ${REFERENCE[height.kind]}`;
}
/** Lift that rises from the hills, with a wing at its top. `line` is the position of the selected altitude, which covers a number there, px. */
function column(h: number, line: number): string {
  const kind = reference();
  const { from, to } = RANGE[kind];
  const { ticks, axis } = format();
  const numbers = ticks(from, to, APART).map(metres => {
    const y = positionOf({ kind, metres }, h);
    const isFree = Math.abs(y - line) > UNDER;
    return isFree ? words('height-number', WIDE / 2, y + 4, axis(metres), { size: 'xs', anchor: 'middle' }) : '';
  });
  return (
    rect('height-lift', { x: 7, y: END - 10, width: WIDE - 14, height: h - END, round: 15 }) +
    path('height-ground', `M0 ${h - 22}l11-14 9 9 9-13 15 16V${h}H0z`) +
    placed({ x: WIDE / 2, y: 24 }, wing(1.35)) +
    numbers.join('')
  );
}
export function WindHeight() {
  const { wind, height } = S.map;
  const h = columnHeight();
  /* without wind on the map there is nothing to set */
  if (!wind || S.full || h === null || windReading().state === 'blank') return null;
  const { from, to } = RANGE[reference()];
  const now = { surface: from, top: to };
  const line = positionOf(height, h);
  return (
    <div class="wind-altitude">
      <div
        class="wind-height"
        data-slide="height"
        {...asSlider({
          label: 'Wind altitude',
          now: 'metres' in height ? height.metres : now[height.kind],
          range: [from, to],
          text: nameOf(height)
        })}
        style={{ '--h': `${h}px`, '--y': `${f(line)}px` }}
      >
        <Svg of={drawing('', { width: WIDE, height: h }, column(h, line))} />
        {/* the ends are drawn, so they have a name during a drag only */}
        <em data-end={'metres' in height ? undefined : ''}>{nameOf(height)}</em>
      </div>
      <button data-act="above" aria-label={`${REFERENCE[reference()]}, altitude reference`}>
        {REFERENCE[reference()]}
      </button>
    </div>
  );
}
