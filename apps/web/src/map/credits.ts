/** The providers of the satellite pictures in an area. */

type Area = readonly [west: number, south: number, east: number, north: number];
export interface Source {
  /** HTML. */
  readonly attribution: string;
  readonly minZoom?: number;
  readonly bounds?: readonly Area[];
  readonly seasons?: readonly string[];
}
/** The text of a credit without its markup. @internal */
export const wordsOf = (markup: string): string =>
  markup
    .replace(/<[^>]*>/g, '')
    .replaceAll('&copy;', '©')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim();
const overlaps = ([west, south, east, north]: Area, [w, s, e, n]: Area): boolean =>
  w < east && e > west && s < north && n > south;
export function creditsIn(sources: readonly Source[], area: Area, zoom: number): readonly string[] {
  const isHere = ({ minZoom = 0, bounds, seasons }: Source): boolean =>
    zoom >= minZoom && (seasons?.includes('base') ?? true) && (bounds?.some(box => overlaps(area, box)) ?? true);
  const words = sources.filter(isHere).map(({ attribution }) => wordsOf(attribution));
  return [...new Set(words.filter(Boolean))];
}
