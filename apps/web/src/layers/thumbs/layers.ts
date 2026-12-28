/** Pictures of the layers for the picker: the current hour at one place, with the value of the layer. */
import type { Spot } from '@av/pilot';
import { UNKNOWN, isStormy } from '@av/sky';
import { drawing, words } from '@av/sky/svg';
import type { Assessment } from '../../core/assessment.ts';
import { textReader } from '../../map/fields.ts';
import type { Colour } from '../../map/layers.ts';
import { skySheet } from '../../paint/sheet.ts';
import { baseThumb, capeThumb, coverThumb, gustThumb, sightThumb, speedThumb } from './air.ts';
import { climbThumb, ridgeThumb, starsThumb, topThumb, verticalThumb, xcThumb } from './lift.ts';
import type { Draw } from './pieces.ts';

const WIDE = 60;
const HIGH = 40;
const THUMBS: Readonly<Record<Colour, Draw>> = {
  climb: climbThumb,
  top: topThumb,
  base: baseThumb,
  stars: starsThumb,
  ridge: ridgeThumb,
  vertical: verticalThumb,
  xc: xcThumb,
  speed: speedThumb,
  gust: gustThumb,
  cape: capeThumb,
  cover: coverThumb,
  sight: sightThumb
};

function lightOf({ facts }: Assessment): 'storm' | 'dusk' | null {
  if (isStormy(facts?.storm)) return 'storm';
  return facts?.dark ? 'dusk' : null;
}
/** Pictures that need no number (also keeps XC free of eager tile downloads in the picker). */
const PLAIN: ReadonlySet<Colour> = new Set(['stars', 'ridge', 'vertical', 'xc']);
function numberOf(id: Colour, assessment: Assessment, spot: Spot): string {
  if (PLAIN.has(id)) return '';
  const value = textReader(id)(assessment, spot) ?? UNKNOWN;
  return words('thumb-value', 57, 37.5, value, { size: 'xs', anchor: 'end' });
}
/** The picture of a layer with its value at the place. */
export function layerThumb(id: Colour, assessment: Assessment, spot: Spot): string {
  const art = THUMBS[id](assessment, spot) + numberOf(id, assessment, spot);
  const inside = skySheet(`thumb-${id}`, WIDE, HIGH) + art;
  return drawing('scene layer-thumb', { width: WIDE, height: HIGH }, inside, {
    light: lightOf(assessment)
  });
}
