/** The forecast models that cover this place, with their hours on the open day. */
import { dayOf, feed, forecastPlace, middle, modelBars, noonOf, runAt, S } from '@av/state';
import { Blank } from '@av/ui';
import { ModelRows } from '../parts/ModelRows.tsx';

export function Models({ w }: { readonly w: number }) {
  const day = dayOf(S.t);
  const at = forecastPlace() ?? middle();
  const runs = feed().runs(at);
  if (runs.state !== 'ready') return <Blank icon="models" label="No model data" />;
  const best = runAt(at, noonOf(day))?.model;
  return <ModelRows runs={runs.value} best={best} day={day} barsFor={choice => modelBars(day, choice)} w={w} />;
}
