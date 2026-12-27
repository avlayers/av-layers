/** The forecast models of a place with their hours. A tap selects one of them for the whole app, or the best one for every hour. */
import { blank, type Choice, type Reading, type Run } from '@av/feed';
import type { Bars } from '../core/bar.ts';
import { msOf } from '../core/clock.ts';
import { S } from '../core/state.ts';
import { firstHour, lastHour } from '../core/time.ts';
import { HourRow, HourRows } from './HourRow.tsx';
import { ModelName } from './ModelName.tsx';

/** Why a run has nothing for a day. Empty if it has something. */
function lackOn({ start, end }: Run, day: number): string {
  if (end < msOf(day * 24 + firstHour())) return ', ends before this day';
  return start > msOf(day * 24 + lastHour()) ? ', starts after this day' : '';
}
interface ModelRowsProps {
  readonly runs: readonly Run[];
  /** Id of the model of this day, if the app selects it. */
  readonly best: string | undefined;
  readonly day: number;
  readonly barsFor: (choice: Choice) => Reading<Bars>;
  readonly w: number;
  readonly signs?: boolean;
}
export function ModelRows({ runs, best, day, barsFor, ...look }: ModelRowsProps) {
  const { model: chosen } = S;
  return (
    <HourRows w={look.w} areButtons>
      <HourRow
        {...look}
        label={<b>Auto</b>}
        name="Auto: best model for every hour"
        act="model:"
        pressed={chosen === null}
        bars={barsFor({ model: null })}
      />
      {runs.map(run => {
        const { model, name, gridKm } = run;
        const lack = lackOn(run, day);
        return (
          <HourRow
            {...look}
            key={model}
            label={<ModelName run={run} />}
            name={`${name}, ${gridKm} km grid${lack}`}
            act={`model:${model}`}
            pressed={model === chosen}
            isDim={model !== (chosen ?? best)}
            bars={lack ? blank('outside') : barsFor({ model, before: 0 })}
          />
        );
      })}
    </HourRows>
  );
}
