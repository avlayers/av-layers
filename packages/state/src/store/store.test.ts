import { beforeEach, describe, expect, it } from 'vitest';
import { bareSpot, DEFAULT_LIMITS, encodePoints, IMPERIAL, kmh, METRIC, toKmh, xy } from '@av/pilot';
import { storedRoute } from '@av/versions';
import { LOOSE, STRICT } from '../../../pilot/test/limits.ts';
import { UNNAMED } from '../placename.ts';
import { reset, S } from '../state.ts';
import { choose } from './borrowed.ts';
import { borrowSettings, countVisit, isFirstVisit, restore, save, syncWindows, type Store } from './index.ts';
import { defaultUnits } from './units.ts';

const PLACES = 'av.places.v1';
const ROUTES = 'wm.routes.v1';
const PILOT = 'wm.pilot.v1';
const MAP = 'wm.map.v2';
const HOME = { language: 'de-AT', zone: 'Europe/Vienna', now: 0 };

/** A device with these entries in its storage. */
function phoneWith(entries: Readonly<Record<string, string>> = {}) {
  const own = new Map(Object.entries(entries));
  const written: string[] = [];
  const store: Store = {
    getItem: key => own.get(key) ?? null,
    setItem(key, value) {
      own.set(key, value);
      written.push(key);
    },
    removeItem(key) {
      own.delete(key);
    }
  };
  return { own, store, written, json: (key: string): unknown => JSON.parse(own.get(key)!) };
}
/** Opens the app in a new window. */
const open = (store: Store | null, home: Partial<typeof HOME> = {}): void => {
  reset();
  restore(store, { ...HOME, ...home });
};
const pin = (name: string, lat = 47) =>
  bareSpot({ id: `${lat.toFixed(5)},11.00000`, name, area: '', lat, lon: 11, kind: 'pin' });
beforeEach(() => {
  open(null);
});

describe('stored data', () => {
  it('restore the same state', () => {
    const { store } = phoneWith();
    open(store);
    const settings = {
      hasLimits: true,
      words: true,
      theme: 'slate',
      model: 'gfs',
      wing: { ratio: 10, speed: 12, sink: 0.2, goalHeight: 150 },
      xc: { shape: 'triangle', window: 'hour', polar: 'pg-comp', hatches: false, start: 'hour' }
    };
    const limits = { ...LOOSE, gust: kmh(23) };
    const map = { layer: 'climb', wind: true, marks: true, speeds: true, height: { kind: 'sea', metres: 2000 } };
    Object.assign(S, settings, { limits });
    Object.assign(S.map, map, { x: 196_100, y: 130_900, k: 2 });
    save(store);
    open(store);
    expect(S).toMatchObject({ ...settings, limits, map });
    expect(S.map.x).toBeCloseTo(196_100, 0);
    expect(S.map.y).toBeCloseTo(130_900, 0);
    expect(S.map.k).toBeCloseTo(2, 1);
  });
  it('have the speed of routes under the keys of v1, and that of a link only for its route', () => {
    const { store, own } = phoneWith({ 'av.route.speed': '31', 'av.route.speedMode': 'ground' });
    open(store);
    expect([toKmh(S.route.speed), S.route.overGround]).toEqual([expect.closeTo(31), true]);
    S.route = { ...S.route, speed: kmh(60), overGround: false, own: { speed: kmh(27), overGround: true } };
    save(store);
    expect([own.get('av.route.speed'), own.get('av.route.speedMode')]).toEqual(['27', 'ground']);
    open(phoneWith({ 'av.route.speed': '900' }).store);
    expect([S.route.speed, S.route.overGround]).toEqual([kmh(20), false]);
  });
  it('are not written without a change', () => {
    const places = JSON.stringify([
      { name: 'Elfer', lat: 47.0986, lon: 11.3243 },
      { name: 'Field', lat: 47.05, lon: 11.3, own: true, wind: 21 },
      { name: 'From a later app', where: 'elsewhere' }
    ]);
    const { store, own, written } = phoneWith({ [PLACES]: places });
    open(store);
    save(store);
    expect([own.get(PLACES), written]).toEqual([places, []]);
    /* entries that v2 cannot read are kept when it writes */
    S.saved = [...S.saved, pin('Mine')];
    save(store);
    expect(JSON.parse(own.get(PLACES)!)).toEqual([
      ...(JSON.parse(places) as unknown[]).slice(0, 2),
      { name: 'Mine', lat: 47, lon: 11, own: true },
      { name: 'From a later app', where: 'elsewhere' }
    ]);
  });
  it('keep a place without a name', () => {
    const { store, json } = phoneWith();
    open(store);
    S.saved = [pin(' ')];
    save(store);
    expect(json(PLACES)).toEqual([{ name: UNNAMED, lat: 47, lon: 11, own: true }]);
  });
  it('include the favourites of early versions until the list of places exists', () => {
    const favourites = JSON.stringify([{ name: 'Home hill', lat: 45, lon: 6 }]);
    const { store, json, written } = phoneWith({ 'preview-favorite-sites': favourites });
    open(store);
    save(store);
    expect([S.saved.map(({ name }) => name), written]).toEqual([['Home hill'], []]);
    S.saved = [pin('New one'), ...S.saved];
    save(store);
    expect(json(PLACES)).toMatchObject([{ name: 'New one' }, { name: 'Home hill' }]);
    S.saved = [];
    save(store);
    open(store);
    expect(S.saved).toEqual([]);
  });
  it('count visits and detect the first one', () => {
    const { store } = phoneWith();
    expect([isFirstVisit(store), countVisit(store), countVisit(store)]).toEqual([true, 0, 1]);
    open(store);
    S.map.x += 100;
    save(store);
    expect(isFirstVisit(store)).toBe(false);
  });
});

describe('two windows', () => {
  /** A change by another window. */
  const elsewhere = (store: Store, key: string, value: unknown): void => store.setItem(key, JSON.stringify(value));
  it('do not overwrite each other', () => {
    const { store, json } = phoneWith();
    open(store);
    elsewhere(store, PLACES, [{ name: 'Theirs', lat: 46, lon: 12 }]);
    S.map.x += 100;
    save(store);
    expect(json(PLACES)).toEqual([{ name: 'Theirs', lat: 46, lon: 12 }]);
    expect(syncWindows(store)).toBe(true);
    S.saved = [pin('Mine'), ...S.saved];
    save(store);
    expect((json(PLACES) as { name: string }[]).map(({ name }) => name)).toEqual(['Mine', 'Theirs']);
    expect(syncWindows(store)).toBe(false);
  });
  it('combine dirty additions with remote renames and deletions, preserving future fields', () => {
    const a = { name: 'A', lat: 45, lon: 11 };
    const b = { ...a, name: 'B', lat: 46 };
    const c = { ...a, name: 'C', lat: 47 };
    const { store, json } = phoneWith({ [PLACES]: JSON.stringify([a, b, c]) });
    open(store);
    S.saved = [pin('Mine', 48), ...S.saved.slice(1)];
    const other = [{ ...b, name: 'Renamed', future: 2 }, { ...b, lat: 49, name: 'New' }, { unknown: true }];
    elsewhere(store, PLACES, [a, ...other]);
    expect(syncWindows(store)).toBe(false);
    expect(save(store)).toBe(true);
    expect(json(PLACES)).toEqual([{ name: 'Mine', lat: 48, lon: 11, own: true }, ...other]);
    expect(S.saved.map(spot => spot.name)).toEqual(['Mine', 'Renamed', 'New']);
    expect(syncWindows(store)).toBe(false);
  });
  it('use the launch adopted by v1 and respect a later deletion during a rename', () => {
    const launch = { name: 'Launch', lat: 47, lon: 11 };
    const { store, json } = phoneWith({ [PLACES]: JSON.stringify([{ ...launch, own: true }]) });
    open(store);
    expect(S.saved[0]?.kind).toBe('pin');
    elsewhere(store, PLACES, [launch]);
    expect(syncWindows(store)).toBe(true);
    expect(S.saved[0]?.kind).toBe('launch');
    S.saved = [{ ...S.saved[0]!, name: 'Mine' }];
    elsewhere(store, PLACES, []);
    expect(save(store)).toBe(true);
    expect([json(PLACES), S.saved]).toEqual([[], []]);
  });
  it('keep a newer wind setting when renaming the same place', () => {
    const a = { name: 'A', lat: 47, lon: 11, own: true, wind: 300 };
    const { store, json } = phoneWith({ [PLACES]: JSON.stringify([a]) });
    open(store);
    S.saved = [pin('Mine')];
    elsewhere(store, PLACES, [{ ...a, wind: 762 }]);
    expect(save(store)).toBe(true);
    expect(json(PLACES)).toEqual([{ ...a, name: 'Mine', wind: 762 }]);
  });
  it('never interpret a failed read as a removal', () => {
    const { store } = phoneWith({ [PLACES]: JSON.stringify([{ name: 'A', lat: 47, lon: 11 }]) });
    open(store);
    const blocked = {
      ...store,
      getItem() {
        throw new Error('blocked');
      }
    };
    expect(syncWindows(blocked)).toBe(false);
    expect(S.saved[0]?.name).toBe('A');
    S.saved = [pin('Mine')];
    expect(save(blocked)).toBe(false);
    expect(save(store)).toBe(true);
  });
  it('retain both saved routes on retry after a failed concurrent write', () => {
    const { store, json } = phoneWith();
    open(store);
    const points = [xy(47, 11), xy(47.1, 11.1)];
    S.routes = [{ name: 'Mine', id: 'a', points, controlled: undefined }];
    const other = { name: 'New', id: 'b', route: encodePoints(points) };
    elsewhere(store, ROUTES, [other]);
    expect(
      save({
        ...store,
        setItem() {
          throw new Error('full');
        }
      })
    ).toBe(false);
    expect(S.routes).toHaveLength(1);
    expect(save(store)).toBe(true);
    expect(json(ROUTES)).toEqual([{ ...other, name: 'Mine', id: 'a' }, other]);
    expect(S.routes.map(route => route.id)).toEqual(['a', 'b']);
  });
  it('preserve each window’s changes to different pilot settings', () => {
    const { store, json } = phoneWith();
    open(store);
    S.hasNoLetterKeys = true;
    const other = { words: true, limits: STRICT, hasLimits: true };
    elsewhere(store, PILOT, other);
    expect(save(store)).toBe(true);
    expect(json(PILOT)).toEqual({ ...other, hasNoLetterKeys: true });
    expect([S.words, S.limits, S.hasLimits]).toEqual([true, STRICT, true]);
  });
  it('share limits but not the map', () => {
    const { store, json } = phoneWith();
    open(store);
    S.map.layer = 'climb';
    save(store);
    elsewhere(store, PILOT, { limits: STRICT });
    elsewhere(store, MAP, { ...(json(MAP) as object), layer: 'rain' });
    syncWindows(store);
    expect([S.limits, S.map.layer]).toEqual([STRICT, 'climb']);
  });
});

describe('the limits of the pilot', () => {
  const CHOSEN = { limits: STRICT, hasLimits: true };
  it('are the default ones again if the storage is cleared or a limit is damaged', () => {
    const { store, own } = phoneWith({ [PILOT]: JSON.stringify(CHOSEN) });
    open(store);
    expect([S.hasLimits, S.limits]).toEqual([true, CHOSEN.limits]);
    own.clear();
    syncWindows(store);
    expect([S.hasLimits, S.limits]).toEqual([false, DEFAULT_LIMITS]);
    open(phoneWith({ [PILOT]: JSON.stringify({ ...CHOSEN, limits: { ...CHOSEN.limits, wind: 'x' } }) }).store);
    expect([S.hasLimits, S.limits.wind, S.limits.gust]).toEqual([false, DEFAULT_LIMITS.wind, STRICT.gust]);
  });
});

describe('the last position of the device', () => {
  const NOW = Date.UTC(2026, 7, 13, 8);
  const at = (lat: number, atMs: number) => {
    open(phoneWith({ 'av.fix.v1': JSON.stringify({ lat, lon: 11, accuracy: 20, atMs }) }).store, { now: NOW });
    return S.me !== null;
  };
  it('is left out if it is old, from the future, or nowhere', () => {
    const HOUR = 3_600_000;
    expect([at(47, NOW - HOUR), at(47, NOW + 30_000)]).toEqual([true, true]);
    expect([at(47, NOW - 25 * HOUR), at(47, NOW + HOUR), at(123, NOW - HOUR)]).toEqual([false, false, false]);
  });
});

describe('settings from a link', () => {
  const KEPT = [xy(47, 11), xy(47.1, 11.1)];
  it('keeps the clearance warning on the stored line through borrowing and restores no search setting', () => {
    const { store, own } = phoneWith();
    open(store);
    S.route.points = KEPT;
    S.route.controlled = 'include';
    S.route.includeControlled = 'include';
    S.routes = [{ id: 'a', name: 'XC', points: KEPT, controlled: 'include' }];
    save(store);
    expect(storedRoute(own.get('av.route.v1')!, store)).toEqual({ line: encodePoints(KEPT), controlled: true });
    borrowSettings(() => {
      S.route.controlled = undefined;
    });
    save(store);
    open(store);
    expect([S.route.controlled, S.route.includeControlled, S.routes[0]?.controlled]).toEqual([
      'include',
      undefined,
      'include'
    ]);
    store.setItem('av.route.v1', encodePoints([xy(46, 10), xy(46.1, 10.1)]));
    open(store);
    expect(S.route.controlled).toBeUndefined();
  });

  it('apply to the visit and are not stored', () => {
    const { store } = phoneWith();
    open(store);
    S.route.points = KEPT;
    save(store);
    borrowSettings(() => {
      Object.assign(S, { theme: 'slate', model: 'gfs' });
      S.map.airspace = true;
      S.route.points = [xy(46, 10), xy(46.1, 10.1)];
    });
    /* a change by the reader */
    S.map.layer = 'base';
    save(store);
    open(store);
    expect([S.theme, S.model, S.map.airspace, S.map.layer]).toEqual(['stone', null, false, 'base']);
    expect(encodePoints(S.route.points)).toBe(encodePoints(KEPT));
  });
  it('are stored once the reader has chosen them, or has changed them in between', () => {
    const { store } = phoneWith();
    open(store);
    borrowSettings(() => {
      Object.assign(S, { theme: 'slate', model: 'gfs' });
      S.map.airspace = true;
    });
    choose('theme');
    S.map.airspace = false;
    save(store);
    S.map.airspace = true;
    save(store);
    open(store);
    expect([S.theme, S.model, S.map.airspace]).toEqual(['slate', null, true]);
  });
});

describe('units', () => {
  const picked = { 'av.units': 'imperial', 'av.climbUnit': 'm/s' };
  it('are those of v1, or by default those of the country', () => {
    open(phoneWith(picked).store);
    expect(S.units).toMatchObject({ height: 'ft', climb: 'm/s', wind: 'mph' });
    expect([defaultUnits('en-US', 'America/Denver'), defaultUnits('en-US', 'Europe/Vienna')]).toEqual([
      IMPERIAL,
      METRIC
    ]);
    const { store, written } = phoneWith();
    open(store, { language: 'en-US', zone: 'America/Denver' });
    save(store);
    expect([S.units, written]).toEqual([IMPERIAL, []]);
  });
  it('are those of an early v1 only if they are imperial', () => {
    const { store, own } = phoneWith({ 'preview-units': 'imperial' });
    open(store);
    expect(S.units).toEqual(IMPERIAL);
    save(store);
    expect(own.get('preview-units')).toBe('imperial');
    own.set('av.units', 'metric');
    open(store);
    expect(S.units).toEqual(METRIC);
    open(phoneWith({ 'preview-units': 'metric' }).store, { language: 'en-US', zone: 'America/Denver' });
    expect(S.units).toEqual(IMPERIAL);
  });
  it('of v2 apply until others are selected in v1', () => {
    const { store, own } = phoneWith(picked);
    open(store);
    S.units = { ...S.units, wind: 'm/s', temp: '°C' };
    save(store);
    open(store);
    expect(S.units).toMatchObject({ height: 'ft', climb: 'm/s', wind: 'm/s', temp: '°C' });
    own.set('av.windUnit', 'km/h');
    open(store);
    expect(S.units).toMatchObject({ wind: 'km/h', temp: '°F' });
  });
});

describe('stored data that are not valid', () => {
  it.each(['{', 'null', '[]', '7', '{"map":7,"limits":"x","hasLimits":9}'])('are ignored: %s', nonsense => {
    const keys = [PILOT, MAP, PLACES, ROUTES, 'av.view.v1', 'av.fix.v1', 'av.route.v1', 'wm.units.v1'];
    const { store } = phoneWith(Object.fromEntries(keys.map(key => [key, nonsense])));
    expect(() => open(store)).not.toThrow();
    expect([S.hasLimits, S.limits, S.saved, S.routes, S.units, Number.isFinite(S.map.k)]).toEqual([
      false,
      DEFAULT_LIMITS,
      [],
      [],
      METRIC,
      true
    ]);
  });
  it('are ignored field by field', () => {
    const limits = { wind: kmh(19), gust: 'x' };
    const map = { layer: 'magic', opacity: 7, marks: true, height: { kind: 'sea' }, wind: 'yes', airspace: true };
    open(phoneWith({ [PILOT]: JSON.stringify({ limits }), [MAP]: JSON.stringify(map) }).store);
    expect(S.limits).toEqual({ ...DEFAULT_LIMITS, wind: kmh(19) });
    expect(S.map).toMatchObject({ layer: 'top', opacity: 1, marks: true, wind: true, airspace: true });
  });
  it('a full or blocked storage is reported once for each change, and causes no error', () => {
    const { store, own } = phoneWith();
    let isFull = true;
    const full: Store = {
      ...store,
      setItem(key, text) {
        if (isFull) throw new Error('full');
        store.setItem(key, text);
      }
    };
    for (const blocked of [null, full]) {
      open(blocked);
      S.map.x += 100;
      expect(save(blocked)).toBe(true);
      S.saved = [pin('First')];
      expect([save(blocked), save(blocked)]).toEqual([false, true]);
      S.saved = [pin('Mine')];
      expect([save(blocked), save(blocked)]).toEqual([false, true]);
      S.limits = { ...STRICT };
      expect([save(blocked), save(blocked)]).toEqual([false, true]);
    }
    /* stored once there is room again */
    isFull = false;
    expect([save(full), own.get(PLACES)]).toEqual([true, expect.stringContaining('Mine')]);
  });
});
