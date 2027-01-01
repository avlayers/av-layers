/** The slider for the altitude of the wind on the map. */
import type { WindHeight as Height } from '@av/feed';
import { clamp } from '@av/air/math';
import { render, S } from '@av/state';
import { rollback, slider } from '../dom/touch.ts';
import { heightAbove, heightBeside, RANGE, reference, setHeight } from './height.ts';

/** Height of its two ends, which select the top of the lift and the surface, px. */
const END = 44;
/** The position of an altitude, px, and the altitude at a position. */
export function positionOf(height: Height, h: number): number {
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
  snapshot() {
    const probe = rollback(S, 'probe');
    const height = rollback(S.map, 'height');
    return () => {
      height();
      probe();
    };
  },
  move({ y, el }) {
    const h = el.offsetHeight;
    setHeight(heightAt(y * h, h));
    render();
  },
  step: by => setHeight(heightBeside(S.map.height, by))
});
