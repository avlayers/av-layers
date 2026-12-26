/** The question for the limits, for a pilot who has not chosen any. It is part of the settings, so it is loaded only when it is needed. */
import { lazy, loaded } from '../core/lazy.ts';
import { isIn3d, S } from '../core/state.ts';
import { hasRoomForCard } from '../parts/pane/index.ts';

const ask = lazy(async () => (await import('../pages/you/Ask.tsx')).Ask);
/** It could not be loaded. The next visit asks. */
let isLater = false;
export function Question() {
  if (S.hasLimits || S.tall || S.naming || isIn3d() || isLater || !hasRoomForCard()) return null;
  const Ask = loaded(ask, () => {
    isLater = true;
  });
  return Ask && <Ask />;
}
