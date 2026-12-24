/** The two forecasts the site has for the Alps, and which of them speaks for a day. */
import type { Choice, Run } from '@av/feed';
import type { Version } from '../weather/days.ts';
import type { Outside } from './outside.ts';

/** `reach` is the last day of each. The finest comes first. */
const MODELS = {
  'icon-eu': { name: 'ICON-EU', gridKm: 7, reach: 2 },
  gfs: { name: 'GFS', gridKm: 25, reach: 6 }
} as const;
type ModelId = keyof typeof MODELS;
const IDS = Object.keys(MODELS) as readonly ModelId[];
/** The day the week begins before its first midnight. */
const YESTERDAY = -1;
/** Last day the servers draw maps for today. */
export const LAST_MAP = 2;
/** Hours between runs; the newest of the first day started at this one. */
const EVERY = 6;
const NEWEST = 8;
/** Runs back that the sample can tell apart. */
const MOST_BEFORE = 4;
const HOUR_MS = 3_600_000;

export const isOutlook = (day: number): boolean => day > MODELS['icon-eu'].reach;
/** Which model speaks for a day under a choice. */
export function modelOn(day: number, { model }: Choice): ModelId | null {
  const chosen = IDS.filter(id => id === model);
  return (chosen.length ? chosen : IDS).find(id => day <= MODELS[id].reach) ?? null;
}
/** Which telling of the weather a model and a choice stand for. */
export function versionOf(id: ModelId, { model, before = 0 }: Choice): Version {
  if (before > 0) return `run${Math.min(MOST_BEFORE, before)}` as Version;
  return model === 'gfs' && id === 'gfs' ? 'gfs' : '';
}

export function createRuns(outside: Outside) {
  const { clock } = outside;
  const run = (id: ModelId, before = 0): Run => {
    const { name, gridKm, reach } = MODELS[id];
    const isLate = outside.net === 'late';
    const start = NEWEST - EVERY * (before + (isLate ? 1 : 0));
    const lastHour = (day: number) => clock.ms(day * 24 + 23);
    return {
      model: id,
      name,
      gridKm,
      cycle: clock.ms(0) + start * HOUR_MS,
      mapEnd: lastHour(outside.gaps ? Math.min(reach, LAST_MAP) : reach),
      end: lastHour(reach),
      late: isLate
    };
  };
  return {
    all: (): readonly Run[] => IDS.map(id => run(id)),
    on(day: number, choice: Choice): Run | null {
      const id = modelOn(day, choice);
      return id && day >= YESTERDAY ? run(id, choice.before) : null;
    }
  };
}
export type Runs = ReturnType<typeof createRuns>;
