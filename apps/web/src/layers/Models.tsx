/** The forecast models that cover this place, with their hours. A tap selects a model for the whole app. */
import { Blank } from '@av/ui';
import { forecastAt, mapBars } from '../core/bars.ts';
import { S } from '../core/state.ts';
import { dayOf, noonOf } from '../core/time.ts';
import { feed, middle, runAt } from '../core/world.ts';
import { HourRow } from '../parts/HourRow.tsx';

export function Models({ w }: { readonly w: number }) {
  const day = dayOf(S.t);
  const at = forecastAt() ?? middle();
  const runs = feed().runs(at);
  if (runs.state !== 'ready') return <Blank icon="models" label="Forecast models" />;
  const used = runAt(at, noonOf(day))?.model ?? S.model;
  return (
    <div class="rows">
      {runs.value.map(({ model, name, gridKm }) => (
        <HourRow
          key={model}
          label={gridKm}
          w={w}
          act={`model:${model}`}
          state={model === used ? 'open' : 'dim'}
          name={`${name}, ${gridKm} km grid`}
          blank="models"
          bars={mapBars(day, { model })}
        />
      ))}
    </div>
  );
}
