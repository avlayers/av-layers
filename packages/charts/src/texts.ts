/** Texts of the hours in a row. */
import type { Format } from '@av/pilot';
import type { Hour, Wind } from '@av/air';
import { shapes } from '@av/sky';

/** Least free space between two texts, px. */
const GAP = 8;
function everyIn(texts: readonly (string | null)[], hourWide: number): number {
  const widest = Math.max(0, ...texts.map(text => (text ? shapes.widthOf(text, 'xs') : 0)));
  return Math.max(1, Math.ceil((widest + GAP) / hourWide));
}
/** Which texts are shown: all of them, or if there is no room every second or third one, with that of the hour `main` among them. */
export function spread(texts: readonly (string | null)[], hourWide: number, main = -1): readonly boolean[] {
  const every = everyIn(texts, hourWide);
  const first = (main < 0 ? texts.findIndex(text => text !== null) : main) % every;
  return texts.map((text, i) => text !== null && i % every === first);
}

/** The hours with a text of their own, and the least distance between two of them, h. A frame several days ahead stands for the hours around it and has one. */
export function ownTexts<T extends { readonly hour: Hour }>(
  airs: readonly T[]
): { readonly own: readonly T[]; readonly apart: number } {
  const own = airs.filter(({ hour }, i) => {
    if (hour.rough !== 'outlook') return true;
    const same = airs.flatMap((other, at) => (other.hour.validAt === hour.validAt ? [at] : []));
    return i === same[same.length >> 1];
  });
  const gaps = own.slice(1).map(({ hour }, i) => hour.hour - own[i]!.hour.hour);
  return { own, apart: Math.max(1, Math.min(airs.length, ...gaps)) };
}

/**
 * Which of some hours have a text in a row: that of the hour `now`, then those that the row of hours has too, then those of frames several hours
 * apart, each with room for the widest text to the ones before.
 */
export function onClock(
  own: readonly { readonly hour: Hour }[],
  texts: readonly (string | null)[],
  hourWide: number,
  now?: number
): readonly boolean[] {
  const every = everyIn(texts, hourWide);
  const hours = own.map(({ hour }) => hour.hour);
  const shown = new Set<number>();
  const show = (isMeant: (hour: number, i: number) => boolean): void =>
    hours.forEach((hour, i) => {
      const hasRoom = [...shown].every(other => Math.abs(hours[other]! - hour) >= every);
      if (texts[i] !== null && hasRoom && isMeant(hour, i)) shown.add(i);
    });
  if (now !== undefined) show(hour => hour === Math.round(now));
  show(hour => hour % every === 0);
  show((hour, i) => (hours[i + 1] ?? Infinity) - hour > 1 && hour - (hours[i - 1] ?? -Infinity) > 1);
  return texts.map((_, i) => shown.has(i));
}

/** The wind and its gusts as they are written: several days ahead in coarse steps and in one of eight directions. */
export function writtenWind<Gust extends number | null | undefined>(
  { roughStep }: Format,
  wind: Wind,
  gust: Gust,
  { rough }: Pick<Hour, 'rough'>
): { readonly wind: Wind; readonly gust: Gust | number } {
  if (rough !== 'outlook') return { wind, gust };
  const speed = Math.round(wind.speed / roughStep) * roughStep;
  return {
    wind: { speed, from: (Math.round(wind.from / 45) * 45) % 360 },
    gust: gust == null ? gust : Math.max(speed, Math.ceil(gust / roughStep - 1e-9) * roughStep)
  };
}

/** A climb rate, in coarse steps where the forecast is several days ahead. */
export const climbText = (format: Format, climb: number, { rough }: Pick<Hour, 'rough'>): string =>
  rough === 'outlook' ? format.roughClimb(climb) : format.climb(climb);
