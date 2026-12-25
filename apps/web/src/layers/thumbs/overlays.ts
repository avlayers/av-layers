/** Round pictures of the overlays for the picker, 48 by 48. */
import { shapes, streamer } from '@av/sky';
import { drawing, path, placed } from '@av/sky/svg';
import { markAt } from '@av/ui';
import type { Assessment } from '../../core/assessment.ts';
import type { Overlay } from '../../core/state.ts';
import { line } from './pieces.ts';

const SIZE = 48;
/** Weaker wind has no direction, m/s. */
const CALM = 0.6;
const WEST = 270;
function windThumb({ facts }: Assessment): string {
  const wind = facts?.wind;
  const from = wind && wind.speed > CALM ? wind.from : WEST;
  const lines = path('thumb-trails', 'M-22 -10q11 -6 22 0t22 0M-26 1q12 6 26 0t24 0M-20 12q10 -6 20 0t20 0');
  return placed({ x: SIZE / 2, y: SIZE / 2, turn: from + 90 }, lines);
}
const THUMBS: Readonly<Record<Overlay, (assessment: Assessment) => string>> = {
  launches: () =>
    path('thumb-road', 'M-2 36c13-9 22-2 52-13') + markAt('ok', 16.5, 17.5) + markAt('care', 35, 30, 'sm'),
  live: () => streamer(14, 33, { speed: 7.5, gust: 11.5, from: 235 }, 'live', { size: 1.15 }),
  wind: windThumb,
  rain: () =>
    path(
      'thumb-rain',
      'M13 9l-3 8M24 7l-3 8M35 9l-3 8M18 20l-3 8M29 20l-3 8M40 20l-3 8M12 31l-3 8M23 31l-3 8M34 31l-3 8'
    ),
  cloud: () => shapes.cloud(18, 23, 26, 11, { seed: 1 }) + shapes.cloud(29, 37, 32, 14, { seed: 2 }),
  airspace: () => path('thumb-zone', 'M10 14l17-5 13 11-5 17-19 3-7-13z', { zone: 'ctl' }),
  meeting: () =>
    line('convergence', 'M4 32C14 22 30 30 44 14') +
    line('wind', 'M14 9v9M10.5 14.5L14 18l3.5-3.5M34 42v-9M30.5 36.5L34 33l3.5 3.5'),
  pressure: () =>
    path(
      'thumb-isobars',
      'M-2 15C10 6 20 8 28 15s14 6 24 0M-2 28c12-9 22-7 30 0s14 6 24 0M-2 41c12-9 22-7 30 0s14 6 24 0'
    )
};
export const overlayThumb = (id: Overlay, assessment: Assessment): string =>
  drawing('layer-thumb', { width: SIZE, height: SIZE }, THUMBS[id](assessment), { overlay: id, look: 'light' });
