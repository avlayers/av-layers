/** Sizes of files and areas as text. */
import { distance, type Box } from '@av/pilot';

const MB = 1_000_000;
export const sizeText = (bytes: number): string => `${Math.round(bytes / MB)} MB`;
/** Width and height across the middle of a box, for example `62 × 48 km`. */
export function sidesText([x0, y0, x1, y1]: Box): string {
  const [x, y] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const km = (metres: number): number => Math.round(metres / 1000);
  return `${km(distance([x0, y], [x1, y]))} × ${km(distance([x, y0], [x, y1]))} km`;
}
