import { expect, it, vi } from 'vitest';
import { assess, S, runBeforeDraw } from '@av/state';
import { routeNow } from '../src/route/flight.ts';
import { RequestCache } from '../../../packages/feed/src/live/requests.ts';
import { noon } from '../../../packages/pilot/test/noon.ts';
import { changed, go, headText, nameOf, open, pass, settle, use } from './app.ts';
import { calmWeek } from './weather.ts';

const PAGES = ['saved', 'still', 'wind', 'route'] as const;
type Page = (typeof PAGES)[number];

async function show(page: Page, partial: boolean) {
  const requests = new RequestCache();
  const loads: AbortSignal[] = [];
  const storm = noon({ storm: 3 });
  const calm = noon({ speed: 0 });
  function delayed<T>(before: T, after: T) {
    return requests.read<T>('forecast', page, async (signal, publish) => {
      loads.push(signal);
      if (partial) publish(before);
      await new Promise(done => setTimeout(done, 1500));
      return after;
    });
  }
  use(
    changed(
      {
        beginDraw: () => requests.beginDraw(),
        endDraw: () => requests.endDraw(),
        subscribe: listen => requests.subscribe(listen),
        ...(page === 'saved'
          ? { hoursAt: () => delayed([calm], [storm]) }
          : { along: () => delayed({ at: () => calm }, { at: () => storm }) })
      },
      calmWeek()
    )
  );
  if (page === 'saved') await open('route', 'route-page:saved');
  else if (page === 'route') await open('route', 'route-load:stubai', 'route-ground');
  else {
    await open('open:elfer', 'glide');
    if (page === 'still') await go('glide-wind');
    await go('tap:195912,129480');
  }
  await settle();
  const text = () => (page === 'saved' ? nameOf('[data-act="route-load:stubai"]')! : headText());
  return { loads, text, requests };
}

it.each(PAGES)('keeps the %s request across redraws and displays the result', async page => {
  const { loads, text, requests } = await show(page, false);
  try {
    expect(text()).toContain('Loading');
    expect(loads.map(load => load.aborted)).toEqual([false]);
    await pass(2000);
    expect(text()).toContain('No-go');
    expect(loads).toHaveLength(1);
  } finally {
    requests.dispose();
  }
});
it.each(PAGES)('keeps the %s continuation while visible and drops it on close', async page => {
  const { loads, requests } = await show(page, true);
  try {
    expect(loads.map(load => load.aborted)).toEqual([false]);
    await go('back');
    expect(loads.map(load => load.aborted)).toEqual([true]);
  } finally {
    requests.dispose();
  }
});

it.each(['flight', 'assessment'])('retains a partial %s even when the map and bars do not read it', async feature => {
  await open('open:elfer', 'route', 'route-load:stubai');
  let now = 0;
  const requests = new RequestCache(
    () => true,
    () => now++
  );
  const hour = noon();
  const partial = { at: () => hour, run: () => null };
  const read = vi.fn(() =>
    requests.read<typeof partial>('forecast', feature, async (signal, publish) => {
      publish(partial);
      return new Promise<typeof partial>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    })
  );
  const check = feature === 'flight' ? () => routeNow()?.verdict : () => assess(S.site!, S.t).call.verdict;
  use(changed(feature === 'flight' ? { along: read } : { week: read }, calmWeek()));
  try {
    read();
    await Promise.resolve();
    for (let i = 0; i < 2; i++) {
      requests.beginDraw();
      runBeforeDraw();
      read.mockClear();
      expect(check()).toBeDefined();
      expect(check()).toBeDefined();
      if (feature === 'flight') expect(read).toHaveBeenCalledOnce();
      requests.endDraw();
      expect(requests.isLoadingVisible(), 'draw ' + i).toBe(true);
    }
    requests.beginDraw();
    requests.endDraw();
    expect(requests.isLoadingVisible()).toBe(false);
  } finally {
    requests.dispose();
  }
});
