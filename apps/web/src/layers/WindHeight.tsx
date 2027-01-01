/** The altitude of the wind on the map, as a column of air from the surface to the top of the lift. */
import type { WindHeight as Height } from '@av/feed';
import { f } from '@av/air/math';
import { asSlider, drawing, path, placed, words } from '@av/sky/svg';
import { format, frame, isIn3d, isLandscape, isWindShown, S } from '@av/state';
import { Svg } from '@av/ui';
import { wing } from '@av/charts';
import { belowButtons } from '../map/camera.ts';
import { windReading } from '../map/fields.ts';
import { hasLegend, rests } from '../parts/pane/index.ts';
import { RANGE, reference } from './height.ts';
import { positionOf } from './heightslider.ts';

/** Size of the column, px. */
const WIDE = 44;
const HIGH = 236;
const SHORT = 146;
/** Least difference between two numbers, m, on columns at least `ROOMY` px high and on lower ones. */
const APART = 900;
const SHORT_APART = 1500;
const ROOMY = 200;
/** A number is under the line of the slider up to this distance, px. */
const UNDER = 9;
/** The space above it and the button below it, and the scale of the map, which is above the list button beside a legend, px. */
const AROUND = 90;
const SCALE = 48;
/** The switch between AGL and MSL below it, and the gap above the switch, px. */
const FOOT = 50;
/** As high as there is room on the map, and whether the switch fits below; null if there is no room. The switch comes before the last of the height. */
function columnHeight(): readonly [h: number, foot: boolean] | null {
  const room = frame.h - rests().below - belowButtons() - AROUND - (hasLegend() ? SCALE : 0);
  if (isLandscape()) return [SHORT, SHORT + FOOT <= room];
  const h = Math.min(HIGH, room - FOOT);
  if (h >= SHORT) return [h, true];
  return SHORT <= room ? [SHORT, false] : null;
}

const REFERENCE = { ground: 'AGL', sea: 'MSL' } as const;
const other = (): keyof typeof REFERENCE => (reference() === 'sea' ? 'ground' : 'sea');
function nameOf(height: Height): string {
  if (height.kind === 'top') return 'Top of lift';
  if (height.kind === 'surface') return 'Surface';
  return `${format().altitude(height.metres)} ${REFERENCE[height.kind]}`;
}
/** The altitudes between a hill and a wing. `line` is the position of the selected altitude, which covers a number there, px. */
function column(h: number, line: number): string {
  const kind = reference();
  const { from, to } = RANGE[kind];
  const { ticks, axis } = format();
  const numbers = ticks(from, to, h >= ROOMY ? APART : SHORT_APART).map(metres => {
    const y = positionOf({ kind, metres }, h);
    const isFree = Math.abs(y - line) > UNDER;
    return isFree ? words('height-number', WIDE / 2, y + 4, axis(metres), { size: 'xs', anchor: 'middle' }) : '';
  });
  return (
    path('height-ground', `M0 ${h - 22}l11-14 9 9 9-13 15 16V${h}H0z`) +
    placed({ x: WIDE / 2, y: 24 }, wing(1.35)) +
    numbers.join('')
  );
}
export function WindHeight() {
  const { height } = S.map;
  const fit = columnHeight();
  if (isIn3d() || !isWindShown() || S.full || fit === null || windReading().state === 'blank') return null;
  const [h, foot] = fit;
  const { from, to } = RANGE[reference()];
  const now = { surface: from, top: to };
  const line = positionOf(height, h);
  const isEnd = !('metres' in height);
  return (
    <div class="wind-altitude" style={{ '--h': `${h}px`, '--y': `${f(line)}px` }}>
      <div
        class="wind-height"
        data-slide="height"
        {...asSlider({
          label: 'Wind altitude',
          now: isEnd ? now[height.kind] : height.metres,
          range: [from, to],
          text: nameOf(height)
        })}
      >
        <Svg of={drawing('', { width: WIDE, height: h }, column(h, line))} />
        {/* the ends are drawn, so they have a name during a drag only */}
        {isEnd && <em>{nameOf(height)}</em>}
      </div>
      {!isEnd && (
        <button data-act="above" aria-label={`${nameOf(height)}. Tap: ${REFERENCE[other()]}`}>
          {nameOf(height)}
        </button>
      )}
      {foot && (
        <button
          class="fab wind-ref"
          data-act="above"
          aria-keyshortcuts="A"
          title="AGL or MSL (A)"
          aria-label={`Altitudes ${REFERENCE[reference()]}. Tap: ${REFERENCE[other()]}`}
        >
          {(['ground', 'sea'] as const).map(kind => (
            <b data-on={kind === reference() || undefined}>{REFERENCE[kind]}</b>
          ))}
        </button>
      )}
    </div>
  );
}
