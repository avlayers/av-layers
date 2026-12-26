/** Texts of the hours in a row. */
import { shapes } from '@av/sky';

/** Least free space between two texts, px. */
export const TEXT_GAP = 3;
/** Which texts are shown: all of them, or if there is no room every second or third one. */
export function spread(texts: readonly (string | null)[], hourWide: number): readonly boolean[] {
  const widest = Math.max(0, ...texts.map(text => (text ? shapes.widthOf(text, 'xs') : 0)));
  const every = Math.max(1, Math.ceil((widest + TEXT_GAP) / hourWide));
  const first = texts.findIndex(text => text !== null) % every;
  return texts.map((text, i) => text !== null && i % every === first);
}
