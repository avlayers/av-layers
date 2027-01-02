/** Pictures of the layers for the picker: the current hour at one place, with the value of the layer. */
import type { Spot } from '@av/pilot';
import { isStormy, UNKNOWN } from '@av/air';
import { drawingParts, words, type DrawingParts } from '@av/sky/svg';
import { shownLayer, type Assessment } from '@av/state';
import { skySheet } from '@av/charts';
import { textReader } from '../../map/fields.ts';
import { LAYERS, type Colour } from '../../map/layers.ts';
import { isMapHidden } from '../../parts/pane/index.ts';
import { baseThumb, capeThumb, coverThumb, gustThumb, sightThumb, speedThumb, windFor } from './air.ts';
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
  return facts && facts.light !== 'day' ? 'dusk' : null;
}
/** Pictures that need no number (also keeps XC free of eager tile downloads in the picker). */
const PLAIN: ReadonlySet<Colour> = new Set(['stars', 'ridge', 'vertical', 'xc']);
/** Value of a layer at `spot` from `assessment` alone, without fetching unselected map fields. */
function thumbValue(id: Colour, assessment: Assessment, spot: Spot): string | null {
  const { at, format, step } = LAYERS[id];
  if (at) return at(assessment, spot);
  if (id === 'speed') {
    const { speed } = windFor(assessment, spot);
    return speed === null ? null : step(speed);
  }
  if (!isMapHidden() && shownLayer() === id) return textReader(id)(assessment, spot);
  const { facts } = assessment;
  let value: number | null | undefined = null;
  if (id === 'cape') value = facts?.hour.cape;
  else if (id === 'cover') value = facts?.hour.cover.all;
  else if (id === 'sight') value = facts?.hour.sight;
  return value == null ? null : (format ?? step)(value);
}
function numberOf(id: Colour, assessment: Assessment, spot: Spot): string {
  if (PLAIN.has(id)) return '';
  const value = thumbValue(id, assessment, spot) ?? UNKNOWN;
  return words('thumb-value', 57, 37.5, value, { size: 'xs', anchor: 'end' });
}
/** The picture of a layer with its value at the place. */
export function layerThumb(id: Colour, assessment: Assessment, spot: Spot): DrawingParts {
  const art = THUMBS[id](assessment, spot) + numberOf(id, assessment, spot);
  const inside = skySheet(`thumb-${id}`, WIDE, HIGH) + art;
  return drawingParts('scene layer-thumb', { width: WIDE, height: HIGH }, inside, {
    light: lightOf(assessment)
  });
}
