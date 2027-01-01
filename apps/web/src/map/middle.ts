/** The values at the centre of a phone's map (`Centre.tsx`), loaded once the map has drawn what they read. A failure says nothing: it is tried again later. */
import { isWindShown, render, shownLayer } from '@av/state';
import { valueReader, windNow } from './fields.ts';

type Centre = typeof import('./Centre.tsx').Centre;
let loadedCentre: Centre | null = null;
let isAsked = false;
export function centreView(): Centre | null {
  const id = shownLayer();
  if (!loadedCentre && !isAsked && ((id && valueReader(id)) || (isWindShown() && windNow()))) {
    isAsked = true;
    import('./Centre.tsx').then(
      ({ Centre }) => {
        loadedCentre = Centre;
        render();
      },
      () => {
        isAsked = false;
      }
    );
  }
  return loadedCentre;
}
