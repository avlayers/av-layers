/** Texts of the hours in a row. */
import type { Format } from '@av/pilot';
import type { Hour } from '@av/air';
import { shapes } from '@av/sky';

/** Least free space between two texts, px. */
const GAP = 8;
/** Which texts are shown: all of them, or if there is no room every second or third one, with that of the hour `main` among them. */
export function spread(texts: readonly (string | null)[], hourWide: number, main = -1): readonly boolean[] {
  const widest = Math.max(0, ...texts.map(text => (text ? shapes.widthOf(text, 'xs') : 0)));
  const every = Math.max(1, Math.ceil((widest + GAP) / hourWide));
  const first = (main < 0 ? texts.findIndex(text => text !== null) : main) % every;
  return texts.map((text, i) => text !== null && i % every === first);
}

/** A climb rate, in coarse steps where the forecast is several days ahead. */
export const climbText = (format: Format, climb: number, { rough }: Pick<Hour, 'rough'>): string =>
  rough === 'outlook' ? format.roughClimb(climb) : format.climb(climb);
