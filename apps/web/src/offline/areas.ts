/** The saved areas, and their commands. */
import { valueOf, type Areas } from '@av/feed';
import { define, feed } from '@av/state';

/** Null while areas cannot be saved. */
export const areasNow = (): Areas | null => valueOf(feed().areas());
define({
  'area-refresh': id => areasNow()?.refresh(id),
  'area-stop': id => areasNow()?.stop(id),
  'area-drop': id => areasNow()?.drop(id)
});
