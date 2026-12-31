/** The providers of the satellite pictures in an area. */

type Area = readonly [west: number, south: number, east: number, north: number];
export interface Source {
  /** HTML. */
  readonly attribution: string;
  readonly minZoom?: number;
  readonly bounds?: readonly Area[];
  readonly seasons?: readonly string[];
}
export interface PhotoCredit {
  readonly name: string;
  readonly url?: string;
}
const SAFE_LINK = /<a\s+href="(https:\/\/[^"<>\s]+)"(?:\s+target="_blank")?(?:\s+rel="[^"]*")?\s*>([^<]{1,120})<\/a>/i;
/** The text of a credit without its markup. @internal */
export const wordsOf = (markup: string): string =>
  markup
    .replace(/<[^>]*>/g, '')
    .replaceAll('&copy;', '©')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim();
const safeUrl = (href: string): string | undefined => {
  try {
    const u = new URL(href);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
};
/** Plain text and optional safe https link from a tile-server HTML attribution. @internal */
export function creditOf(markup: string): PhotoCredit {
  const trimmed = markup.trim().slice(0, 400);
  const match = SAFE_LINK.exec(trimmed);
  const url = match ? safeUrl(match[1]!) : undefined;
  return { name: wordsOf(trimmed), ...(url ? { url } : {}) };
}
const overlaps = ([west, south, east, north]: Area, [w, s, e, n]: Area): boolean =>
  w < east && e > west && s < north && n > south;
export function creditsIn(sources: readonly Source[], area: Area, zoom: number): readonly PhotoCredit[] {
  const isHere = ({ minZoom = 0, bounds, seasons }: Source): boolean =>
    zoom >= minZoom && (seasons?.includes('base') ?? true) && (bounds?.some(box => overlaps(area, box)) ?? true);
  const seen = new Set<string>();
  const out: PhotoCredit[] = [];
  for (const source of sources) {
    if (!isHere(source)) continue;
    const credit = creditOf(source.attribution);
    if (!credit.name || seen.has(credit.name)) continue;
    seen.add(credit.name);
    out.push(credit);
  }
  return out;
}
