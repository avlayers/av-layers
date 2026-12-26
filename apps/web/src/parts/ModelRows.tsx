/** The forecast models of a place with their hours. A tap selects one of them for the whole app, or the best one for every hour. */
import { blank, type Choice, type Reading, type Run } from '@av/feed';
import type { Bars } from '../core/bar.ts';
import { msOf } from '../core/clock.ts';
import { S } from '../core/state.ts';
import { firstHour } from '../core/time.ts';
import { HourRow } from './HourRow.tsx';
import { ModelName } from './ModelName.tsx';

interface ModelRowsProps {
  readonly runs: readonly Run[];
  /** Id of the model of this day, if the app selects it. */
  readonly best: string | undefined;
  readonly day: number;
  readonly barsFor: (choice: Choice) => Reading<Bars>;
  readonly w: number;
  readonly h?: number;
  readonly signs?: boolean;
}
export function ModelRows({ runs, best, day, barsFor, ...look }: ModelRowsProps) {
  const { model: chosen } = S;
  return (
    <div class="rows">
      <HourRow
        {...look}
        label={<b>Auto</b>}
        name="Auto: best model for every hour"
        act="model:"
        pressed={chosen === null}
        bars={barsFor({ model: null })}
      />
      {runs.map(run => {
        const { model, name, gridKm, end } = run;
        const isOver = end < msOf(day * 24 + firstHour());
        return (
          <HourRow
            {...look}
            key={model}
            label={<ModelName run={run} />}
            name={`${name}, ${gridKm} km grid${isOver ? ', ends before this day' : ''}`}
            act={`model:${model}`}
            pressed={model === chosen}
            isDim={model !== (chosen ?? best)}
            bars={isOver ? blank('outside') : barsFor({ model, before: 0 })}
          />
        );
      })}
    </div>
  );
}
