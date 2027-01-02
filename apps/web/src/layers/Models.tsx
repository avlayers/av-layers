/** The forecast models that cover this place, with their hours on the open day. */
import { modelBars } from '@av/state/view';
import { ModelRows } from '../parts/ModelRows.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import { modelsHere } from './picker.ts';

export function Models({ w }: { readonly w: number }) {
  const models = modelsHere();
  if (models.state !== 'ready') return <Nothing of={models} isRow />;
  const { runs, best, day } = models.value;
  return <ModelRows runs={runs} best={best} day={day} barsFor={choice => modelBars(day, choice)} w={w} />;
}
