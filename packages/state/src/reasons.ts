/** The reason of a verdict in words, for the sign that stands for it. */
import { nameOf, type Check, type Settled } from '@av/pilot';
import { format } from './format.ts';

/** The value that failed a check: a speed, a visibility, or the height of a cloud. */
function valueText({ id, value }: Check): string | null {
  if (value === undefined) return null;
  const { altitude, sight, units, wind, gust } = format();
  if (id === 'cloud') return `${altitude(value)} MSL`;
  if (id === 'sight') return `${sight(value)} ${units.distance}`;
  return `${id === 'gust' ? gust(value) : wind(value)} ${units.wind}`;
}
/** `Gusts over limit, 37 km/h`. */
export function reasonWithValue(call: Settled & { readonly checks?: readonly Check[] }): string {
  const { reason, checks = [] } = call;
  const failed = checks.find(check => check.reason === reason);
  return [nameOf(reason), failed && valueText(failed)].filter(Boolean).join(', ');
}
