/** The saved areas, and their commands. */
import { valueOf, type Areas, type Reading } from '@av/feed';
import { define, feed } from '@av/state';

export const areasReading = (): Reading<Areas> => feed().areas();
/** Null while areas cannot be read. */
export const areasNow = (): Areas | null => valueOf(areasReading());
define({
  'area-refresh': id => areasNow()?.refresh(id),
  'area-stop': () => areasNow()?.stop(),
  'area-retry': () => areasNow()?.retry(),
  'area-drop': id => areasNow()?.drop(id),
  'area-policy': policy => areasNow()?.choose(policy)
});
