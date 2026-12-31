/** Loads the example skies with the first visit to the guide. */
import { blank, LOADING, ready, type Reading } from '@av/feed';
import type { Day, Place } from '@av/air';
import { render, watch } from '@av/state';
import { skyDay, skyPlace, type Sky } from '@av/charts/skies';
import file from '@av/charts/skies.json?url';

let all: ReadonlyMap<string, Sky> = new Map();
let state: Reading<readonly Sky[]> | null = null;
async function load(): Promise<void> {
  try {
    const response = await fetch(file);
    const list = (await response.json()) as readonly Sky[];
    all = new Map(list.map(sky => [sky.id, sky]));
    state = ready(list);
  } catch {
    state = blank('failed');
  }
  render();
}
/** Loads them on first use, and again after a failure and a retry. */
export function skies(): Reading<readonly Sky[]> {
  if (!state) {
    state = LOADING;
    void load();
  }
  return state;
}
watch(name => {
  if (name === 'retry' && state?.state === 'blank') state = null;
});

export const dayOf = (id: string): Day => skyDay(all.get(id)!);
export const groundOf = (id: string): number => dayOf(id).airs[0]!.hour.ground;
export const placeOf = (id: string): Place => skyPlace(all.get(id)!);
