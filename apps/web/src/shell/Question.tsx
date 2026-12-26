/** The question for the limits, for a pilot who has not chosen any. It is part of the settings, so it is loaded only when it is needed. */
import { lazy, loaded } from '../core/lazy.ts';
import { isWide } from '../core/size.ts';
import { isAside, isIn3d, S } from '../core/state.ts';
import { hasRoomForCard } from '../parts/pane/index.ts';

const ask = lazy(async () => (await import('../pages/you/Ask.tsx')).Ask);
/** It could not be loaded. The next visit asks. */
let isLater = false;
/** Whether something on the screen is checked against the limits, apart from the marks on the map. */
function isJudged(): boolean {
  const { pane, route, site } = S;
  if (pane === 'route') return route.points.length > 1 && !route.drawing;
  if (pane === 'glide') return true;
  /* the wide layout has the launch beside the map, unless another pane takes its place */
  return site !== null && (pane === 'launch' || (isWide() && !isAside(pane)));
}
export function Question() {
  if (S.hasLimits || !isJudged() || S.tall || S.naming || isIn3d() || isLater || !hasRoomForCard()) return null;
  const Ask = loaded(ask, () => {
    isLater = true;
  });
  return Ask && <Ask />;
}
