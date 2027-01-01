/** The values at the centre of a phone's map (`Centre.tsx`), loaded once the map has drawn what they read. */
import { isWindShown, lazyUntilLoaded, loaded, shownLayer } from '@av/state/view';
import { valueReader, windNow } from './fields.ts';

const centre = lazyUntilLoaded(async () => (await import('./Centre.tsx')).Centre);
export function centreView(): typeof centre.value {
  const id = shownLayer();
  return centre.value ?? ((id && valueReader(id)) || (isWindShown() && windNow()) ? loaded(centre) : null);
}
