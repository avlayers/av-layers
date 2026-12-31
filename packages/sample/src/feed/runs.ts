/** The two models of the sample, and the one for each day. */
import type { Choice, Run } from '@av/feed';
import { HOUR_MS } from '@av/air/math';
import type { Version } from '../weather/days.ts';
import type { Outside } from './outside.ts';

/** `reach` is the last day of a model. The finest comes first. */
const MODELS = {
  'icon-eu': { name: 'ICON-EU', gridKm: 7, reach: 2 },
  gfs: { name: 'GFS', gridKm: 28, reach: 6 }
} as const;
type ModelId = keyof typeof MODELS;
const IDS = Object.keys(MODELS) as readonly ModelId[];
/** The first day of the data, before today. */
const YESTERDAY = -1;
/** The last day with map data on the servers. */
export const LAST_MAP = 2;
/** Hours between runs, and the hour of the newest run on the first day. */
const EVERY = 6;
const NEWEST = 8;
/** Number of earlier runs with other weather. */
const MAX_BEFORE = 4;

export const isOutlook = (day: number): boolean => day > MODELS['icon-eu'].reach;
/** The model of a day for a choice: the selected one, and after its last day the best one. A single run has only its own days. */
export function modelOn(day: number, { model, before }: Choice): ModelId | null {
  const chosen = IDS.filter(id => id === model);
  const others = before === undefined || !chosen.length ? IDS : [];
  return [...chosen, ...others].find(id => day <= MODELS[id].reach) ?? null;
}
/** The version of the weather for a day of a model. GFS has other weather than ICON-EU on the days of both. */
export function versionOf(id: ModelId, day: number, { before = 0 }: Choice): Version {
  const model = id === 'gfs' && !isOutlook(day) ? 'gfs' : '';
  const run = before > 0 ? `run${Math.min(MAX_BEFORE, before)}` : '';
  return `${model} ${run}`.trim() as Version;
}

export function createRuns(outside: Outside) {
  const { clock } = outside;
  const run = (id: ModelId, before: number, late: boolean): Run => {
    const { name, gridKm, reach } = MODELS[id];
    const start = NEWEST - EVERY * (before + (late ? 1 : 0));
    const lastOf = (day: number): number => clock.ms(day * 24 + 23);
    const cycle = clock.ms(0) + start * HOUR_MS;
    return {
      model: id,
      buildId: 'sample',
      name,
      gridKm,
      cycle,
      forced: cycle,
      start: clock.ms(YESTERDAY * 24),
      end: lastOf(reach),
      get mapUntil() {
        return lastOf(outside.gaps ? Math.min(reach, LAST_MAP) : reach);
      },
      late
    };
  };
  const [onTime, late] = [false, true].map(isLate => IDS.map(id => run(id, 0, isLate)));
  return {
    all: (): readonly Run[] => (outside.net === 'late' ? late! : onTime!),
    on(day: number, choice: Choice): Run | null {
      const id = modelOn(day, choice);
      return id && day >= YESTERDAY ? run(id, choice.before ?? 0, outside.net === 'late') : null;
    }
  };
}
export type Runs = ReturnType<typeof createRuns>;
