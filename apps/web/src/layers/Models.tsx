/** The forecast models that cover this place, with their hours. A tap selects a model for the whole app. */
import { Blank } from '@av/ui';
import { forecastPlace, viewBars } from '../core/bars.ts';
import { feed } from '../core/feed.ts';
import { runAt } from '../core/forecast.ts';
import { middle, S } from '../core/state.ts';
import { dayOf, noonOf } from '../core/time.ts';
import { HourRow } from '../parts/HourRow.tsx';

export function Models({ w }: { readonly w: number }) {
  const day = dayOf(S.t);
  const at = forecastPlace() ?? middle();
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
          bars={viewBars(day, { model })}
        />
      ))}
    </div>
  );
}
