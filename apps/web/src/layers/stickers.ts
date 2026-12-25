/** Eight stickers for what lies on top of the map. Every one is 48 by 48. */
import { shapes, streamer } from '@av/sky';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import { markSvg } from '@av/ui';
import type { Look } from '../core/world.ts';
import { DEEP, edged } from './scenes/pieces.ts';

export type OverId = 'launches' | 'live' | 'wind' | 'rain' | 'cloud' | 'airspace' | 'meeting' | 'pressure';
const plain = (color: string): string => `<rect width="48" height="48" fill="${color}"/>`;
const MEADOW = plain('#dde6da');
const MEETING = '#c0427f';
/** The wind of the hour, or from the west where there is none. */
function windArt({ facts }: Look): string {
  const wind = facts?.wind;
  const turn = wind && wind.speed > 0.6 ? wind.from + 90 : 90;
  return `<g transform="rotate(${f(turn)} 24 24)"><path d="M2 14q11 -6 22 0t22 0M-2 25q12 6 26 0t24 0M4 36q10 -6 20 0t20 0" fill="none" stroke="${DEEP}" stroke-width="3" stroke-linecap="round"/></g>`;
}
const STICKERS: Readonly<Record<OverId, (look: Look) => string>> = {
  launches: () =>
    `${MEADOW}<path d="M-2 36c13-9 22-2 52-13" stroke="#fff" stroke-width="5" fill="none"/><g transform="translate(6 7)">${markSvg('ok', 21)}</g><g transform="translate(26 21)">${markSvg('care', 18)}</g>`,
  live: () =>
    MEADOW + streamer(14, 33, { speed: 7.5, gust: 11.5, from: 235 }, 'live', { size: 1.15, ink: DEEP, paper: '#fff' }),
  wind: look => MEADOW + windArt(look),
  rain: () =>
    `${plain('#cfe0ee')}<path d="M13 9l-3 8M24 7l-3 8M35 9l-3 8M18 20l-3 8M29 20l-3 8M40 20l-3 8M12 31l-3 8M23 31l-3 8M34 31l-3 8" stroke="#2469ae" stroke-width="3" stroke-linecap="round"/>`,
  cloud: () => plain('#a9c6df') + shapes.cloud(18, 23, 26, 11, { seed: 1 }) + shapes.cloud(29, 37, 32, 14, { seed: 2 }),
  airspace: () =>
    `${plain('#e4e0f0')}<path d="M10 14l17-5 13 11-5 17-19 3-7-13z" fill="${light.airspace}" fill-opacity=".22" stroke="${light.airspace}" stroke-width="3" stroke-linejoin="round"/>`,
  meeting: () =>
    MEADOW +
    edged('M4 32C14 22 30 30 44 14', MEETING, 5) +
    edged('M14 9v9M10.500 14.500L14 18l3.500-3.500M34 42v-9M30.500 36.500L34 33l3.500 3.500', DEEP, 2.2),
  pressure: () =>
    `${plain('#e9edf1')}<path d="M-2 15C10 6 20 8 28 15s14 6 24 0M-2 28c12-9 22-7 30 0s14 6 24 0M-2 41c12-9 22-7 30 0s14 6 24 0" fill="none" stroke="#33475c" stroke-width="2.400"/>`
};
export const stickerSvg = (id: OverId, look: Look): string =>
  `<svg viewBox="0 0 48 48" width="100%" height="100%" aria-hidden="true">${STICKERS[id](look)}</svg>`;
