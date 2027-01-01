/** What is requested, and when: first what the pilot looks at, then the rest. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, mapReading, ready, valueOf, type Feed } from '@av/feed';
import { WHOLE_WORLD } from '@av/map';
import { bareSpot, type Box } from '@av/pilot';
import { assessHour, clockNow, dayBars, firstHour, lastHour, launchHour, msOf, render, S, viewBox } from '@av/state';
import { readLink } from '@av/state/link';
import { glideStart } from '../src/glide/start.ts';
import { lookAhead, nextHour } from '../src/map/ahead.ts';
import { isTooWide, launchesInView, updateLaunches } from '../src/map/launches.ts';
import { mapStage } from '../src/map/MapView.tsx';
import { hidesMap, isMapHidden } from '../src/parts/pane/index.ts';
import { follow as followLink } from '../src/places/follow.ts';
import { requestPlace } from '../src/places/open.ts';
import { firstLook } from '../src/shell/firstlook.ts';
import { changed, DESKTOP, feed, go, NOON, open, pass, PHONE, resize, saveData, settle, use } from './app.ts';

describe('the first look', () => {
  /** Starts to wait. Returns whether the wait is over. */
  function look(isLaunchLinked: boolean): () => boolean {
    let isDone = false;
    void firstLook(isLaunchLinked).then(() => {
      isDone = true;
    });
    return () => isDone;
  }
  async function lookWith(doors: Partial<Feed>): Promise<() => boolean> {
    await open();
    use(changed(doors));
    await settle();
    const isDone = look(false);
    await settle();
    return isDone;
  }
  const UNKNOWN = { week: () => LOADING, launchHours: () => LOADING };
  it('is over when every launch in view has a verdict, or after 5 s', async () => {
    const isDone = await lookWith(UNKNOWN);
    expect(isDone()).toBe(false);
    use(feed);
    await settle();
    expect(isDone()).toBe(true);
    const isLate = await lookWith(UNKNOWN);
    await pass(5100, 500);
    expect(isLate()).toBe(true);
  });
  it('finishes at a wide zoom even when the catalogue has launches in the view', async () => {
    resize(PHONE);
    await open();
    /* Before the basemap loads, the sample sheet's zoom limits do not apply. */
    vi.spyOn(mapStage()!, 'range', 'get').mockReturnValue(WHOLE_WORLD);
    await go('?lat=47.1&lon=11.3&z=6');
    expect(isTooWide()).toBe(true);
    expect(valueOf(feed.launches(viewBox()))?.length).toBeGreaterThan(0);
    expect(launchesInView()).toHaveLength(0);
    const isDone = look(false);
    await settle();
    expect(isDone()).toBe(true);
  });
  it('waits for the layer', async () => {
    await open('layer:climb');
    use(changed({ field: () => LOADING }));
    await settle();
    const isDone = look(false);
    await settle();
    expect(isDone()).toBe(false);
    use(feed);
    await settle();
    expect(isDone()).toBe(true);
  });
  it('waits for the list of launches, but not where there are none', async () => {
    const isDone = [];
    for (const launches of [LOADING, ready([]), blank('failed')])
      isDone.push((await lookWith({ launches: () => launches }))());
    expect(isDone).toEqual([false, true, true]);
  });

  it('comes before the hours of the time bar', async () => {
    await lookWith({ launchHours: () => LOADING });
    expect(dayBars(0).state).toBe('loading');
    use(feed);
    await settle();
    expect(dayBars(0).state).toBe('ready');
  });
  it.each([LOADING, ready([], LOADING)])(
    'keeps pending airspace over a cached launch until it leaves the map (%j)',
    async pending => {
      await open('open:elfer');
      const spot = S.site!;
      const all = ready([spot]);
      const hour = launchHour(spot, S.t)!;
      const hours = ready(new Map([[spot.id, hour]]));
      const airspace = vi.fn(() => pending);
      use(changed({ launches: () => all, launchHours: () => hours, airspace }));
      S.site = null;
      S.pane = null;
      S.map.airspace = false;
      const [first] = updateLaunches(() => true);
      expect(first!.assessment.facts).toBeTruthy();
      airspace.mockClear();
      expect(updateLaunches(() => true)[0]).toBe(first);
      expect(airspace).toHaveBeenCalled();
      airspace.mockClear();
      assessHour(spot, hour);
      expect(airspace).toHaveBeenCalled();
      airspace.mockClear();
      updateLaunches(() => false);
      expect(airspace).not.toHaveBeenCalled();
    }
  );
  it('has the airspace of the launches with their hours, not after them', async () => {
    let isAsked = false;
    const airspace: Feed['airspace'] = view => {
      isAsked = true;
      return feed.airspace(view);
    };
    await lookWith({ ...UNKNOWN, airspace });
    expect(isAsked).toBe(true);
  });

  /** The box of the map, not the one of a single launch. */
  const isWide = ([west, , east]: Box): boolean => east - west > 10;
  /** Opens a link to a launch. Returns the data that were requested, and whether the wait is over. */
  async function follow(doors: Partial<Feed>) {
    await open('layer:climb');
    const source = changed(doors);
    const asked = new Set<string>();
    const watched = Object.fromEntries(
      (['launches', 'launchHours', 'field', 'week'] as const).map(door => [
        door,
        (...how: readonly unknown[]) => {
          if (door !== 'launches' || isWide(how[0] as Box)) asked.add(door);
          return (source[door] as (...own: readonly unknown[]) => unknown)(...how);
        }
      ])
    );
    const isDone = look(true);
    use(changed(watched as Partial<Feed>, source));
    requestPlace({ lat: 47.0986, lon: 11.3243 });
    await settle();
    return { asked: () => [...asked], isDone };
  }
  it('is the launch of a link with its forecast, then the map', async () => {
    const known = await follow({ week: () => LOADING });
    expect([S.site?.id, known.asked(), known.isDone()]).toEqual(['elfer', ['week'], false]);
    use(feed);
    await settle();
    expect(known.isDone()).toBe(true);
    /* also before its height is known */
    const bare = await follow({ launches: () => LOADING, spot: () => LOADING });
    expect([S.site, bare.asked()]).toEqual([null, ['week']]);
    use(feed);
    await settle();
  });
  it.each([false, true])('keeps a closed launch before and after terrain loads (saved: %s)', async saved => {
    await open('open:elfer');
    const listed = { ...S.site!, name: '6K - Haleakala Ranch (Closed)', alt: 1810, closed: true };
    const bare = bareSpot(listed);
    S.saved = saved ? [bare] : [];
    use(changed({ launches: () => ready([bare]) }));
    requestPlace({ lat: listed.lat, lon: listed.lon });
    await settle();
    expect(S.site).toMatchObject({ kind: 'launch', closed: true, alt: 1810, name: listed.name, sectors: [] });
    expect(assessHour(S.site!, undefined).call).toMatchObject({ verdict: 'no', reason: 'closed' });
    S.glide.from = { at: listed.at, spot: null };
    expect(glideStart()?.spot).toEqual(bare);
    use(changed({ launches: () => ready([listed]) }));
    await settle();
    expect(S.site).toEqual(listed);
    expect(glideStart()?.spot).toEqual(listed);
    expect(assessHour(S.site!, null).call).toMatchObject({ verdict: 'no', reason: 'closed' });
  });
  it('does not hold back the map if the launch, or only its ground, cannot be loaded', async () => {
    const withoutGround: Feed['launches'] = view => mapReading(feed.launches(view), all => all.map(bareSpot));
    for (const launches of [() => blank('failed'), withoutGround]) {
      const { asked } = await follow({ launches, spot: () => blank('failed') });
      await settle();
      expect(asked()).toContain('field');
    }
  });
  /** Records 5 s / 120 s `until()` timers scheduled during a check, and returns how many were scheduled and left uncleared. */
  function watchFirstLookTimers(): () => { readonly scheduled: number; readonly pending: number } {
    const setSpy = vi.spyOn(globalThis, 'setTimeout');
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    return () => {
      const ids = new Set<unknown>();
      for (let i = 0; i < setSpy.mock.calls.length; i++) {
        const ms = setSpy.mock.calls[i]?.[1];
        if (ms === 5000 || ms === 120_000) ids.add(setSpy.mock.results[i]?.value);
      }
      const scheduled = ids.size;
      for (const [id] of clearSpy.mock.calls) ids.delete(id);
      setSpy.mockRestore();
      clearSpy.mockRestore();
      return { scheduled, pending: ids.size };
    };
  }
  it.each([
    ['phone ?sent=', PHONE, '?site=47.09860,11.32430&sent=2026-08-13T06:00:00Z', true],
    ['phone ?driver=1', PHONE, '?driver=1', false],
    ['phone ?site=&full=1', PHONE, '?site=47.09860,11.32430&view=windgram&full=1', true],
    ['desktop ?site=&full=1', DESKTOP, '?site=47.09860,11.32430&view=windgram&full=1', true]
  ] as const)('does not stall or fetch the map when hidden (%s)', async (_label, size, link, isLaunchLinked) => {
    resize(size);
    await open('layer:climb');
    use(changed({ launches: () => ready([]) }));
    await settle();
    expect(launchesInView()).toEqual([]);

    await go(link);
    const asked = new Set<string>();
    let isDone = () => false;
    use(
      changed({
        launches(view, ...rest) {
          if (!isDone() && isWide(view)) asked.add('launches');
          return feed.launches(view, ...rest);
        },
        field: () => LOADING
      })
    );
    const timers = watchFirstLookTimers();
    isDone = look(isLaunchLinked);
    await settle();
    expect([isDone(), [...asked], timers()]).toEqual([true, [], { scheduled: isLaunchLinked ? 2 : 1, pending: 0 }]);
  });
  it('resolves during the spring animation on phone ?site=&full=1 via hidesMap', async () => {
    resize(PHONE);
    await open('layer:climb');
    use(changed({ launches: () => ready([]) }));
    await settle();
    expect(launchesInView()).toEqual([]);

    S.still = false;
    use(changed({ field: () => LOADING, launchHours: () => LOADING }));
    const timers = watchFirstLookTimers();
    const isDone = look(true);
    followLink(readLink('?site=47.09860,11.32430&view=windgram&full=1'));
    render();
    await pass(100);
    expect([isMapHidden(), hidesMap(), isDone(), timers()]).toEqual([false, true, true, { scheduled: 2, pending: 0 }]);
  });
  it('still waits on normal map-visible cold loads and non-full site links', async () => {
    for (const [size, link, isLaunchLinked] of [
      [PHONE, null, false],
      [PHONE, '?site=47.09860,11.32430&view=windgram', true],
      [DESKTOP, '?site=47.09860,11.32430&view=windgram', true]
    ] as const) {
      resize(size);
      await open('layer:climb');
      use(changed({ launches: () => ready([]) }));
      await settle();
      use(changed({ launchHours: () => LOADING, field: () => LOADING }));
      if (link) await go(link);
      const timers = watchFirstLookTimers();
      const isDone = look(isLaunchLinked);
      await settle();
      expect([isMapHidden(), hidesMap(), isDone()]).toEqual([false, false, false]);
      use(feed);
      await settle();
      expect([isDone(), timers()]).toEqual([true, { scheduled: isLaunchLinked ? 2 : 1, pending: 0 }]);
    }
  });
});

describe('the next hour of the map', () => {
  /** What the map requests for an hour at noon, after an earlier one. */
  async function requested(doors: Partial<Feed> = {}): Promise<(t: number) => readonly string[]> {
    const asked = new Map<number, Set<string>>();
    const ask = (what: string, ms: number): void => {
      const t = clockNow().t(ms);
      asked.set(t, (asked.get(t) ?? new Set()).add(what));
    };
    const source = changed(doors);
    await open('layer:climb', 'over:wind', 'over:rain', 'over:meeting');
    S.t = NOON - 1;
    await settle();
    S.t = NOON;
    use(
      changed(
        {
          launchHours(view, ms, ...how) {
            ask('launches', ms);
            return source.launchHours(view, ms, ...how);
          },
          field(id, ms, ...how) {
            ask(id, ms);
            return source.field(id, ms, ...how);
          },
          wind(height, ms, ...how) {
            ask('wind', ms);
            return source.wind(height, ms, ...how);
          },
          lines(id, ms, ...how) {
            ask(id, ms);
            return source.lines(id, ms, ...how);
          }
        },
        source
      )
    );
    await settle();
    use(feed);
    return t => [...(asked.get(t) ?? [])].toSorted();
  }
  it('is the last one of the day before, or the first one of the day after, if the time bar has it', async () => {
    await open();
    const [first, last] = [firstHour(), lastHour()];
    expect([nextHour(13, 1), nextHour(10.25, 1)]).toEqual([14, 11]);
    expect([nextHour(last, 1), nextHour(24 + first, -1)]).toEqual([24 + first, last]);
    expect([nextHour(first, -1), nextHour(6 * 24 + last, 1)]).toEqual([null, null]);
  });
  it('is requested once the current one is complete, and not after a failure or with data saver', async () => {
    const all = ['climb', 'launches', 'meeting', 'rain', 'storm', 'wind'];
    const complete = await requested();
    expect([complete(NOON), complete(NOON + 1)]).toEqual([expect.arrayContaining(all), all]);
    const lacks: readonly Partial<Feed>[] = [
      { launchHours: () => LOADING },
      { field: () => LOADING },
      { week: () => LOADING },
      { launchHours: () => blank('offline') }
    ];
    for (const doors of lacks) expect((await requested(doors))(NOON + 1)).toEqual([]);
    saveData();
    expect((await requested())(NOON + 1)).toEqual([]);
  });
  it('is skipped while the map is moving', async () => {
    const asked = new Set<number>();
    await open('layer:climb');
    S.t = NOON - 1;
    await settle();
    S.t = NOON;
    use(
      changed({
        field(id, ms, ...how) {
          asked.add(clockNow().t(ms));
          return feed.field(id, ms, ...how);
        }
      })
    );
    S.returnsTo = { x: S.map.x + 10, y: S.map.y, k: S.map.k };
    lookAhead();
    expect(asked.has(NOON + 1)).toBe(false);
    S.returnsTo = null;
    lookAhead();
    expect(asked.has(NOON + 1)).toBe(true);
  });
});

it('the open layer list loads only what is on the map, not the other layers or overlays', async () => {
  const askedFields = new Set<string>();
  const askedOther: string[] = [];
  await open('layer:climb', 'over:rain');
  const field: Feed['field'] = (id, ...how) => {
    askedFields.add(id);
    return feed.field(id, ...how);
  };
  const wind: Feed['wind'] = (...how) => {
    askedOther.push('wind');
    return feed.wind(...how);
  };
  const lines: Feed['lines'] = (id, ...how) => {
    askedOther.push(`lines:${id}`);
    return feed.lines(id, ...how);
  };
  const xc: Feed['xc'] = (...how) => {
    askedOther.push('xc');
    return feed.xc(...how);
  };
  const airspace: Feed['airspace'] = view => {
    if (view[2] - view[0] > 10) askedOther.push('airspace');
    return feed.airspace(view);
  };
  use(changed({ field, wind, lines, xc, airspace }));
  await settle();
  askedFields.clear();
  askedOther.length = 0;
  await go('layers');
  expect([[...askedFields].toSorted(), askedOther]).toEqual([['climb', 'rain', 'storm'], []]);
});
it('a draw asks once for the launches in view, and at once for another model', async () => {
  await open('open:elfer');
  const spot = S.site!;
  const asked: (string | null)[] = [];
  use(
    changed({
      launchHours(view, ms, choice, step) {
        if (ms === msOf(NOON)) asked.push(choice.model);
        return feed.launchHours(view, ms, choice, step);
      }
    })
  );
  for (const model of [null, 'gfs']) {
    S.model = model;
    launchHour(spot, NOON);
    launchHour(spot, NOON);
  }
  expect(asked).toEqual([null, 'gfs']);
  /* a launch beside the view is not one without a forecast */
  expect(launchHour({ ...spot, id: 'beside' }, NOON)).toBeUndefined();
});
it('a route needs no forecast of the middle of the map', async () => {
  const places = new Set<string>();
  const week: Feed['week'] = (place, ...how) => {
    places.add(`${place.lat},${place.lon}`);
    return feed.week(place, ...how);
  };
  use(changed({ week }));
  await open('route', 'route-load:stubai');
  const before = places.size;
  mapStage()!.drag(25, 10);
  await pass(300);
  expect(places.size).toBe(before);
});
it('the 3D view needs the forecast of only a few places', async () => {
  const places = new Set<string>();
  const week: Feed['week'] = (place, ...how) => {
    places.add(`${place.lat.toFixed(3)},${place.lon.toFixed(3)}`);
    return feed.week(place, ...how);
  };
  use(changed({ week }));
  await open('open:elfer', 'relief', 'over:wind');
  S.map.height = { kind: 'top' };
  await settle();
  expect([S.relief, places.size < 8]).toEqual(['open', true]);
});
