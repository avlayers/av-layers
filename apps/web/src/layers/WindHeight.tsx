/** The height of the wind on the map: drag the arrow up the hill. At its foot the wind at launch height, at its top the wind where lift ends. */
import { clamp, f } from '@av/sky/math';
import { Icon, Svg } from '@av/ui';
import { S } from '../core/state.ts';
import { render } from '../core/run.ts';
import { U } from '../core/world.ts';
import { isLow, isShort } from '../shell/size.ts';
import { slider } from '../shell/sliders.ts';

const LOWEST = 600;
const HIGHEST = 3800;
const ABOVE = 3000;
const FOOT = 46;
const HEAD = 14;
const tall = (): number => (isLow() || (isShort() && S.pane === 'layers') ? 118 : 190);
const share = (metres: number, ground: boolean): number =>
  ground ? 1 - metres / ABOVE : 1 - (metres - LOWEST) / (HIGHEST - LOWEST);

slider('height', {
  move({ y }) {
    const h = tall();
    const at = y * h;
    const k = 1 - (at - HEAD) / (h - FOOT);
    S.map.height =
      at < 7
        ? { kind: 'top' }
        : at > h - 26
          ? { kind: 'launch' }
          : S.above
            ? { kind: 'ground', metres: clamp(Math.round((k * ABOVE) / 50) * 50, 100, ABOVE) }
            : { kind: 'sea', metres: clamp(Math.round((LOWEST + k * (HIGHEST - LOWEST)) / 100) * 100, 800, HIGHEST) };
    render();
  }
});
export function WindHeight() {
  const { wind, height } = S.map;
  if (!wind || S.full || S.tall) return null;
  const h = tall();
  const metres = 'metres' in height ? height.metres : null;
  const ground = height.kind === 'ground';
  const at = (z: number) => HEAD + share(z, ground || S.above) * (h - FOOT);
  const y = metres !== null ? at(metres) : height.kind === 'top' ? 4 : h - 16;
  const said =
    metres !== null
      ? `${U().altitude(metres)}${ground ? ' above ground' : ''}`
      : height.kind === 'top'
        ? 'Top of lift'
        : 'Launch height';
  const ticks = (S.above ? [1000, 2000] : [1000, 2000, 3000])
    .map(z => `<path d="M15 ${f(at(z))}h14" stroke="var(--wm-ink-soft)" stroke-width="2"/>`)
    .join('');
  return (
    <div
      class="wind-height"
      data-slide="height"
      role="slider"
      tabIndex={0}
      aria-label="Wind height"
      aria-valuetext={said}
      aria-valuenow={metres ?? 0}
      style={{ '--h': `${h}px`, '--y': `${f(y)}px` }}
    >
      <Svg
        of={`<svg width="44" height="${h}" viewBox="0 0 44 ${h}"><path d="M22 14V${h - 20}" stroke="var(--wm-line)" stroke-width="5" stroke-linecap="round"/>${ticks}<path d="M4 ${h - 10}l12-15 8 8 7-6 9 13z" fill="var(--wm-ground)"/></svg>`}
      />
      <em>
        {metres !== null ? (
          `${ground ? '+' : ''}${U().height(metres)}`
        ) : (
          <Icon id={height.kind === 'top' ? 'top' : 'flag'} size={17} weight={2.4} />
        )}
        <Icon id="arr" size={16} weight={2.4} />
      </em>
    </div>
  );
}
