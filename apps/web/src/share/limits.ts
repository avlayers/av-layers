/** The current limits in words, for people who do not have the app. */
import { format } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';

export function limitsText(): string {
  const { wind, units } = format();
  const limits = limitsNow();
  return `wind ${wind(limits.wind)}, gusts ${wind(limits.gust)} ${units.wind}`;
}
