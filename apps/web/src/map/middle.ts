/** The values at the centre of a phone's map (`Centre.tsx`), loaded once the map has drawn what they read. */
import { isWindShown, shownLayer } from '@av/state/view';
import { part, usePart } from '../parts/lazy.ts';
import { valueReader, windNow } from './fields.ts';

const centre = part(async () => (await import('./Centre.tsx')).Centre);
export function useCentre(): typeof centre.value {
  const id = shownLayer();
  return usePart(centre, !!centre.value || !!(id && valueReader(id)) || !!(isWindShown() && windNow()));
}
