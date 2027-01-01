/** The forecast models that cover this place, with their hours on the open day. */
import { modelBars } from '@av/state/view';
import { Blank } from '@av/ui';
import { ModelRows } from '../parts/ModelRows.tsx';
import { modelsHere } from './picker.ts';

export function Models({ w }: { readonly w: number }) {
  const models = modelsHere();
  if (!models) return <Blank icon="models" label="No model data" />;
  const { runs, best, day } = models;
  return <ModelRows runs={runs} best={best} day={day} barsFor={choice => modelBars(day, choice)} w={w} />;
}
