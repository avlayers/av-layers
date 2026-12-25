/** Pictures of the layers for the picker: the current hour at one place, with the value of the layer. */
import type { Spot } from '@av/pilot';
import { isStormy } from '@av/sky';
import { drawing, path, words } from '@av/sky/svg';
import type { Assessment } from '../../core/assessment.ts';
import type { LayerId } from '../../core/state.ts';
import { textReader } from '../../map/fields.ts';
import { skySheet } from '../../paint/sheet.ts';
import { baseThumb, capeThumb, coverThumb, gustThumb, sightThumb, speedThumb } from './air.ts';
import { climbThumb, ridgeThumb, starsThumb, topThumb, verticalThumb } from './lift.ts';
import type { Draw } from './pieces.ts';

const WIDE = 60;
const HIGH = 40;
const RIVER = 'M8 -6c3 13 15 14 17 26s-6 14-3 22';
const emptyThumb: Draw = () =>
  path('thumb-map', `M0 0h${WIDE}v${HIGH}H0z`) +
  path(
    'thumb-contours',
    'M-2 27C9 22 14 30 26 23s16-15 36-13M-2 34c12-4 19 0 31-6s17-12 33-11M-2 19c9-4 13 1 21-4S31 2 44 1'
  ) +
  path('thumb-road halo', RIVER) +
  path('thumb-road', RIVER);
/** Rain, storms and low cloud are overlays and have no picture here. */
export type PickedLayer = Exclude<LayerId, 'rain' | 'storm' | 'low-cloud'>;
const THUMBS: Readonly<Record<PickedLayer, Draw>> = {
  call: emptyThumb,
  climb: climbThumb,
  top: topThumb,
  base: baseThumb,
  stars: starsThumb,
  ridge: ridgeThumb,
  vertical: verticalThumb,
  speed: speedThumb,
  gust: gustThumb,
  cape: capeThumb,
  cover: coverThumb,
  sight: sightThumb
};

/** The light is low before the first of these hours and after the second. */
const MORNING = 7;
const EVENING = 19;
function lightOf({ facts }: Assessment): 'storm' | 'dusk' | null {
  if (isStormy(facts?.storm)) return 'storm';
  const hour = facts?.hour.hour ?? 12;
  return hour < MORNING || hour > EVENING ? 'dusk' : null;
}
/** Pictures that need no number. */
const PLAIN: ReadonlySet<PickedLayer> = new Set(['stars', 'ridge', 'vertical']);
function numberOf(id: PickedLayer, assessment: Assessment, spot: Spot): string {
  if (id === 'call' || PLAIN.has(id)) return '';
  const value = textReader(id)(assessment, spot) ?? '?';
  return words('thumb-value', 57, 37.5, value, { size: 'xs', anchor: 'end' });
}
/** The picture of a layer with its value at the place. */
export function layerThumb(id: PickedLayer, assessment: Assessment, spot: Spot): string {
  const art = THUMBS[id](assessment, spot) + numberOf(id, assessment, spot);
  const inside = skySheet(`thumb-${id}`, WIDE, HIGH) + art;
  return drawing('scene layer-thumb', { width: WIDE, height: HIGH }, inside, {
    light: lightOf(assessment)
  });
}
