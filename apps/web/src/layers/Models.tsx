/** The forecast models that cover this place, with their hours. A tap selects a model for the whole app. */
import { Blank } from '@av/ui';
import { forecastPlace, viewBars } from '../core/bars.ts';
import { feed } from '../core/feed.ts';
import { runAt } from '../core/forecast.ts';
import { middle, S } from '../core/state.ts';
import { dayOf, noonOf } from '../core/time.ts';
import { HourRow } from '../parts/HourRow.tsx';
import { ModelName } from '../parts/ModelName.tsx';

export function Models({ w }: { readonly w: number }) {
  const day = dayOf(S.t);
  const at = forecastPlace() ?? middle();
  const runs = feed().runs(at);
  if (runs.state !== 'ready') return <Blank icon="models" label="No model data" />;
  const used = runAt(at, noonOf(day))?.model ?? S.model;
  return (
    <div class="rows">
      {runs.value.map(run => (
        <HourRow
          key={run.model}
          label={<ModelName run={run} />}
          w={w}
          act={`model:${run.model}`}
          state={run.model === used ? 'open' : 'dim'}
          name={`${run.name}, ${run.gridKm} km grid`}
          bars={viewBars(day, { model: run.model })}
        />
      ))}
    </div>
  );
}
