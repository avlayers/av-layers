/** The current limits in words, for people who do not have the app. */
import { format } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';

export function limitsText(): string {
  const { wind, climb, up, units } = format();
  const limits = limitsNow();
  const winds = `wind ${wind(limits.wind)}, gusts ${wind(limits.gust)}, landing ${wind(limits.land)} ${units.wind}`;
  return `${winds}, climb ${climb(limits.climb)} ${units.climb}, cloud base +${up(limits.gap)} ${units.height}`;
}
