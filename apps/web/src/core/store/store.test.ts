import { beforeEach, describe, expect, it } from 'vitest';
import { bareSpot, encodePoints, IMPERIAL, kmh, METRIC, PILOTS, xy } from '@av/pilot';
import { reset, S } from '../state.ts';
import { borrowSettings, countVisit, isFirstVisit, restore, save, syncWindows, UNNAMED, type Store } from './index.ts';
import { defaultUnits } from './units.ts';

const PLACES = 'av.places.v1';
const ROUTES = 'wm.routes.v1';
const PILOT = 'wm.pilot.v1';
const MAP = 'wm.map.v1';
const HOME = { language: 'de-AT', zone: 'Europe/Vienna', now: 0 };

/** A phone that holds some entries already. */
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
/** Opens the app on a phone, as a new window would. */
const open = (store: Store | null, home: Partial<typeof HOME> = {}): void => {
  reset();
  restore(store, { ...HOME, ...home });
};
const pin = (name: string, lat = 47) =>
  bareSpot({ id: `${lat.toFixed(5)},11.00000`, name, area: '', lat, lon: 11, kind: 'pin' });
beforeEach(() => {
  open(null);
});

describe('what the phone remembers', () => {
  it('comes back as it was', () => {
    const { store } = phoneWith();
    open(store);
    const settings = {
      pilot: 'xc',
      words: true,
      theme: 'slate',
      model: 'gfs',
      wing: { ratio: 10, speed: 12, sink: 0.2 }
    };
    const limits = { ...PILOTS.xc, gust: kmh(23) };
    const map = { layer: 'climb', wind: true, marks: true, height: { kind: 'sea', metres: 2000 } };
    Object.assign(S, settings, { limits });
    Object.assign(S.map, map, { x: 196_100, y: 130_900, k: 2 });
    save(store);
    open(store);
    expect(S).toMatchObject({ ...settings, limits, map });
    expect(S.map.x).toBeCloseTo(196_100, 0);
    expect(S.map.y).toBeCloseTo(130_900, 0);
    expect(S.map.k).toBeCloseTo(2, 1);
  });
  it('is not touched by an app that changes nothing', () => {
    const places = JSON.stringify([
      { name: 'Elfer', lat: 47.0986, lon: 11.3243 },
      { name: 'Field', lat: 47.05, lon: 11.3, own: true, wind: 21 },
      { name: 'From a later app', where: 'elsewhere' }
    ]);
    const { store, own, written } = phoneWith({ [PLACES]: places });
    open(store);
    save(store);
    expect([own.get(PLACES), written]).toEqual([places, []]);
    /* and what this app cannot read stays when it does write */
    S.saved = [...S.saved, pin('Mine')];
    save(store);
    expect(JSON.parse(own.get(PLACES)!)).toEqual([
      ...(JSON.parse(places) as unknown[]).slice(0, 2),
      { name: 'Mine', lat: 47, lon: 11, own: true },
      { name: 'From a later app', where: 'elsewhere' }
    ]);
  });
  it('never loses a place because it has no name', () => {
    const { store, json } = phoneWith();
    open(store);
    S.saved = [pin(' ')];
    save(store);
    expect(json(PLACES)).toEqual([{ name: UNNAMED, lat: 47, lon: 11, own: true }]);
  });
  it('reads the favourites of early versions until there is a list under the present key', () => {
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
  it('counts visits, and knows a phone nobody has used', () => {
    const { store } = phoneWith();
    expect([isFirstVisit(store), countVisit(store), countVisit(store)]).toEqual([true, 0, 1]);
    open(store);
    S.map.x += 100;
    save(store);
    expect(isFirstVisit(store)).toBe(false);
  });
});

describe('two windows', () => {
  /** What another window writes while this one is open. */
  const elsewhere = (store: Store, key: string, value: unknown): void => store.setItem(key, JSON.stringify(value));
  it('do not lose what the other has saved', () => {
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
  it('share limits, and each keeps its own map', () => {
    const { store, json } = phoneWith();
    open(store);
    S.map.layer = 'top';
    save(store);
    elsewhere(store, PILOT, { pilot: 'student', limits: PILOTS.student });
    elsewhere(store, MAP, { ...(json(MAP) as object), layer: 'rain' });
    syncWindows(store);
    expect([S.pilot, S.limits, S.map.layer]).toEqual(['student', PILOTS.student, 'top']);
  });
});

describe("somebody's link", () => {
  const KEPT = [xy(47, 11), xy(47.1, 11.1)];
  it('shows his settings and his route for the visit, and the phone keeps the own ones', () => {
    const { store } = phoneWith();
    open(store);
    S.route.points = KEPT;
    save(store);
    borrowSettings(() => {
      Object.assign(S, { theme: 'slate', model: 'gfs', limits: PILOTS.student });
      S.map.airspace = true;
      S.route.points = [xy(46, 10), xy(46.1, 10.1)];
    });
    /* one thing the reader changes himself */
    S.map.layer = 'base';
    save(store);
    open(store);
    expect([S.theme, S.model, S.limits, S.map.airspace, S.map.layer]).toEqual([
      'stone',
      null,
      PILOTS.local,
      false,
      'base'
    ]);
    expect(encodePoints(S.route.points)).toBe(encodePoints(KEPT));
  });
});

describe('units', () => {
  const picked = { 'av.units': 'imperial', 'av.climbUnit': 'm/s' };
  it('are those of the old app, and before anybody picks those of the country', () => {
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
  it('that only the new app has hold until the old one picks others', () => {
    const { store, own } = phoneWith(picked);
    open(store);
    S.units = { ...S.units, wind: 'kt', temp: '°C' };
    save(store);
    open(store);
    expect(S.units).toMatchObject({ height: 'ft', climb: 'm/s', wind: 'kt', temp: '°C' });
    own.set('av.windUnit', 'km/h');
    open(store);
    expect(S.units).toMatchObject({ wind: 'km/h', temp: '°F' });
  });
});

describe('nonsense on the phone', () => {
  it.each(['{', 'null', '[]', '7', '{"map":7,"limits":"x","pilot":9}'])('%s is left out', nonsense => {
    const keys = [PILOT, MAP, PLACES, ROUTES, 'av.view.v1', 'av.fix.v1', 'av.route.v1', 'wm.units.v1'];
    const { store } = phoneWith(Object.fromEntries(keys.map(key => [key, nonsense])));
    expect(() => open(store)).not.toThrow();
    expect([S.pilot, S.saved, S.routes, S.units, Number.isFinite(S.map.k)]).toEqual(['local', [], [], METRIC, true]);
  });
  it('takes one bad value out, and not all that is kept with it', () => {
    const limits = { wind: kmh(19), gust: 'x', land: kmh(18), climb: 2 };
    const map = { layer: 'magic', fade: 7, mark: 'arrow', height: { kind: 'sea' }, wind: 'yes', airspace: true };
    open(phoneWith({ [PILOT]: JSON.stringify({ pilot: 'xc', limits }), [MAP]: JSON.stringify(map) }).store);
    expect(S.limits).toEqual({ ...PILOTS.xc, wind: kmh(19), land: kmh(18), climb: 2 });
    expect(S.map).toMatchObject({ layer: 'call', fade: 1, mark: 'arrow', wind: false, airspace: true });
  });
  it('a full phone and a locked one stop nobody, and say what they did not keep', () => {
    const full: Store = {
      getItem: () => null,
      setItem() {
        throw new Error('full');
      },
      removeItem() {}
    };
    for (const store of [full, null]) {
      open(store);
      S.map.x += 100;
      expect(save(store)).toBe(true);
      S.saved = [pin('Mine')];
      expect([save(store), save(store)]).toEqual([false, true]);
    }
  });
});
