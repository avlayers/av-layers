/** A ruler for the height of the wind on the map, from launch height at the bottom to the top of the lift. */
import type { WindHeight as Height } from '@av/feed';
import { f } from '@av/sky/math';
import { drawing, path } from '@av/sky/svg';
import { Icon, Svg } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { isLandscape, isShort } from '../core/size.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { heightAbove, heightBeside, RANGE } from './height.ts';

/** Height of the ruler, px, and free space above its highest and below its lowest height. */
const HIGH = 190;
const SHORT = 118;
const HEAD = 14;
const FOOT = 46;
/** The ends of the ruler that select the top of the lift and launch height, px. */
const TOP_ZONE = 7;
const LAUNCH_ZONE = 26;
const rulerHeight = (): number => (isLandscape() || (isShort() && S.pane === 'layers') ? SHORT : HIGH);
const kindNow = (): keyof typeof RANGE => (S.above ? 'ground' : 'sea');
/** The position of a height on the ruler, px, and the height at a position. */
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

function heightLabel(height: Height): string {
  if ('metres' in height)
    return `${format().altitude(height.metres)}${height.kind === 'ground' ? ' above ground' : ''}`;
  return height.kind === 'top' ? 'Top of lift' : 'Launch height';
}
/** Distance of the arrow from the ends of the ruler, px. */
const AT_TOP = 4;
const AT_LAUNCH = 16;
function arrowAt(height: Height, h: number): number {
  if ('metres' in height) return placeOf(height.metres, height.kind, h);
  return height.kind === 'top' ? AT_TOP : h - AT_LAUNCH;
}
function Label({ of: height }: { readonly of: Height }) {
  if (!('metres' in height)) return <Icon id={height.kind === 'top' ? 'top' : 'flag'} size="sm" />;
  return (
    <>
      {height.kind === 'ground' ? '+' : ''}
      {format().height(height.metres)}
    </>
  );
}
function Ruler({ h }: { readonly h: number }) {
  const thousands = S.above ? [1000, 2000] : [1000, 2000, 3000];
  const ticks = thousands.map(z => `M15 ${f(placeOf(z, kindNow(), h))}h14`);
  const art =
    path('height-scale', `M22 14V${h - 20}`) +
    path('tick', ticks.join('')) +
    path('thumb-ground', `M4 ${h - 10}l12-15 8 8 7-6 9 13z`);
  return <Svg of={drawing('', { width: 44, height: h }, art)} />;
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
      aria-valuetext={heightLabel(height)}
      aria-valuenow={'metres' in height ? height.metres : 0}
      style={{ '--h': `${h}px`, '--y': `${f(arrowAt(height, h))}px` }}
    >
      <Ruler h={h} />
      <em>
        <Label of={height} />
        <Icon id="arr" size="sm" />
      </em>
    </div>
  );
}
