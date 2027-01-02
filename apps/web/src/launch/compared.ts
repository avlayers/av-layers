/** The forecast models of a place, side by side for the open day. */
import { blank, mapReading, type Reading, type Run } from '@av/feed';
import type { Spot } from '@av/pilot';
import { assessDay, dayOf, feed, noonOf, runAt, S, type Assessment } from '@av/state';

export interface ModelRow {
  readonly run: Run;
  readonly assessments: readonly Assessment[];
  /** The model of the rest of the app. */
  readonly isUsed: boolean;
}
interface Compared {
  readonly runs: readonly Run[];
  readonly day: number;
  /** The model of the rest of the app at noon. */
  readonly used: string | undefined;
  /** The models with weather on this day. */
  readonly told: readonly ModelRow[];
}
/** The models of the place on the open day, side by side. With none, no model covers the place. */
export function comparedModels(spot: Spot): Reading<Compared> {
  const here = feed().runs(spot);
  if (here.state === 'ready' && !here.value.length) return here.rest ?? blank('outside');
  return mapReading(here, runs => {
    const day = dayOf(S.t);
    const used = runAt(spot, noonOf(day))?.model;
    const all = runs.map((run): ModelRow => {
      return { run, assessments: assessDay(spot, day, { model: run.model, before: 0 }), isUsed: run.model === used };
    });
    const told = all.filter(({ assessments }) => assessments.some(({ facts }) => facts));
    return { runs, day, used, told };
  });
}
