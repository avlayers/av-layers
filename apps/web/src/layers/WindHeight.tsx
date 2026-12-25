/** The height of the wind on the map: drag the arrow up the hill. At its foot the wind at launch height, at its top the wind where lift ends. */
import type { WindHeight as Height } from '@av/feed';
import { f } from '@av/sky/math';
import { Icon, Svg } from '@av/ui';
import { render } from '../core/frames.ts';
import { isLow, isShort } from '../core/size.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { U } from '../core/world.ts';
import { heightAbove, heightBeside, RANGE } from './height.ts';

/** Height of the ruler, px, and the room on it over the highest and under the lowest height. */
const HIGH = 190;
const SHORT = 118;
const HEAD = 14;
const FOOT = 46;
/** Above this the arrow means the top of the lift, and below that the height of the launches, px from the ends. */
const TOP_ZONE = 7;
const LAUNCH_ZONE = 26;
const rulerHeight = (): number => (isLow() || (isShort() && S.pane === 'layers') ? SHORT : HIGH);
const kindNow = (): keyof typeof RANGE => (S.above ? 'ground' : 'sea');
/** Where a height is on the ruler, px, and back. */
function placeOf(metres: number, kind: keyof typeof RANGE, h: number): number {
  const { from, to } = RANGE[kind];
  return HEAD + (1 - (metres - from) / (to - from)) * (h - FOOT);
}
function heightOn(y: number, h: number): Height {
  if (y < TOP_ZONE) return { kind: 'top' };
  if (y > h - LAUNCH_ZONE) return { kind: 'launch' };
  const { from, to } = RANGE[kindNow()];
  return heightAbove(from + (1 - (y - HEAD) / (h - FOOT)) * (to - from));
}
slider('height', {
  move({ y }) {
    const h = rulerHeight();
    S.map.height = heightOn(y * h, h);
    render();
  },
  step: by => {
    S.map.height = heightBeside(S.map.height, by);
  }
});

function sayHeight(height: Height): string {
  if ('metres' in height) return `${U().altitude(height.metres)}${height.kind === 'ground' ? ' above ground' : ''}`;
  return height.kind === 'top' ? 'Top of lift' : 'Launch height';
}
/** The arrow at the ends of the ruler, px from them. */
const AT_TOP = 4;
const AT_LAUNCH = 16;
function arrowAt(height: Height, h: number): number {
  if ('metres' in height) return placeOf(height.metres, height.kind, h);
  return height.kind === 'top' ? AT_TOP : h - AT_LAUNCH;
}
/** The number on the arrow, or a sign. */
function Label({ of: height }: { readonly of: Height }) {
  if (!('metres' in height)) return <Icon id={height.kind === 'top' ? 'top' : 'flag'} size={17} weight={2.4} />;
  return (
    <>
      {height.kind === 'ground' ? '+' : ''}
      {U().height(height.metres)}
    </>
  );
}
function Ruler({ h }: { readonly h: number }) {
  const thousands = S.above ? [1000, 2000] : [1000, 2000, 3000];
  const ticks = thousands.map(
    z => `<path d="M15 ${f(placeOf(z, kindNow(), h))}h14" stroke="var(--wm-ink-soft)" stroke-width="2"/>`
  );
  return (
    <Svg
      of={`<svg width="44" height="${h}" viewBox="0 0 44 ${h}"><path d="M22 14V${h - 20}" stroke="var(--wm-line)" stroke-width="5" stroke-linecap="round"/>${ticks.join('')}<path d="M4 ${h - 10}l12-15 8 8 7-6 9 13z" fill="var(--wm-ground)"/></svg>`}
    />
  );
}
export function WindHeight() {
  const { wind, height } = S.map;
  if (!wind || S.full || S.tall) return null;
  const h = rulerHeight();
  return (
    <div
      class="wind-height"
      data-slide="height"
      role="slider"
      tabIndex={0}
      aria-label="Wind height"
      aria-valuetext={sayHeight(height)}
      aria-valuenow={'metres' in height ? height.metres : 0}
      style={{ '--h': `${h}px`, '--y': `${f(arrowAt(height, h))}px` }}
    >
      <Ruler h={h} />
      <em>
        <Label of={height} />
        <Icon id="arr" size={16} weight={2.4} />
      </em>
    </div>
  );
}
