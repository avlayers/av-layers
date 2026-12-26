/** The current limits in words, for people who do not have the app. */
import { format } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';

export function limitsText(): string {
  const { wind, units } = format();
  const { wind: mean, gust, land } = limitsNow();
  return `wind ${wind(mean)}, gusts ${wind(gust)}, landing ${wind(land)} ${units.wind}`;
}
