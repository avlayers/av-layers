/** Twelve small scenes for the picker, each drawn from the hour on the bar, with the number of its layer in the corner. */
import type { Spot } from '@av/pilot';
import { isStormy } from '@av/sky';
import type { LayerId } from '../../core/state.ts';
import type { Look } from '../../core/world.ts';
import { baseScene, capeScene, coverScene, gustScene, sightScene, speedScene } from './air.ts';
import { climbScene, ridgeScene, starsScene, topScene, verticalScene } from './lift.ts';
import type { Draw } from './pieces.ts';

/** The map without a colour. */
const plainScene: Draw = () => ({
  art: '<rect width="60" height="44" fill="#e6ebdf"/><path d="M-2 31C9 26 14 34 26 27s16-15 36-13M-2 38c12-4 19 0 31-6s17-12 33-11M-2 23c9-4 13 1 21-4S31 6 44 5" fill="none" stroke="#9db3a2" stroke-width="1.500"/><path d="M8 -2c3 13 15 14 17 26s-6 14-3 22" fill="none" stroke="#fff" stroke-width="4"/><path d="M8 -2c3 13 15 14 17 26s-6 14-3 22" fill="none" stroke="#c3bdb2" stroke-width="1"/>',
  number: ''
});
export type SceneId = Exclude<LayerId, 'rain' | 'storm' | 'low-cloud'>;
const SCENES: Readonly<Record<SceneId, Draw>> = {
  call: plainScene,
  climb: climbScene,
  top: topScene,
  base: baseScene,
  stars: starsScene,
  ridge: ridgeScene,
  vertical: verticalScene,
  speed: speedScene,
  gust: gustScene,
  cape: capeScene,
  cover: coverScene,
  sight: sightScene
};

type Sky = readonly [top: string, low: string];
/** Hours before the first and after the last are at dawn and at dusk. */
const DAWN = 7;
const DUSK = 19;
function skyOf({ facts }: Look): Sky {
  if (isStormy(facts?.storm)) return ['#5e6d7f', '#a9b6c4'];
  const hour = facts?.hour.hour ?? 12;
  if (hour < DAWN) return ['#f6cfa8', '#f8e9d8'];
  return hour > DUSK ? ['#8fa0c4', '#f0c7a6'] : ['var(--wm-sky-top)', 'var(--wm-sky-low)'];
}
export function sceneSvg(id: SceneId, look: Look, spot: Spot): string {
  const { art, number } = SCENES[id](look, spot);
  const [top, low] = skyOf(look);
  const words = `<text x="57" y="41.500" font-size="12" font-weight="800" text-anchor="end" fill="#fff" stroke="#2f4a40" stroke-width="2.600" paint-order="stroke" stroke-linejoin="round" letter-spacing="-.3">${number}</text>`;
  return (
    `<svg viewBox="0 0 60 44" width="100%" height="100%" preserveAspectRatio="xMidYMax slice" aria-hidden="true">` +
    `<defs><linearGradient id="scene-${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${low}"/></linearGradient></defs>` +
    `<rect width="60" height="44" fill="url(#scene-${id})"/>${art}${number && words}</svg>`
  );
}
