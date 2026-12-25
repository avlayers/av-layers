import { beforeEach, describe, expect, it } from 'vitest';
import { bareSpot } from '@av/pilot';
import { reset, S } from '../state.ts';
import { keep, restore, unitsIn, UNNAMED, visit, wipe, type Shelf } from './index.ts';

const PLACES = 'av.places.v1';
const PACKS = 'av.packs';
const SETTINGS = 'wm.settings.v1';
const ALL = [SETTINGS, PLACES, 'av.view.v1', 'av.fix.v1', 'av.route.v1', 'wm.routes.v1'];

const shelfOf = (own: Map<string, string>): Shelf => ({
  getItem: key => own.get(key) ?? null,
  setItem: (key, value) => {
    own.set(key, value);
  },
  removeItem: key => {
    own.delete(key);
  }
});
/** A phone that holds some entries already. */
function phoneWith(entries: Readonly<Record<string, string>> = {}) {
  const own = new Map(Object.entries(entries));
  return { own, shelf: shelfOf(own), json: (key: string): unknown => JSON.parse(own.get(key)!) };
}
beforeEach(() => {
  reset();
});

describe('what the phone remembers', () => {
  it('comes back as it was', () => {
    const { shelf } = phoneWith();
    restore(shelf, 'de-AT', 0);
    const settings = {
      pilot: 'xc',
      words: true,
      theme: 'slate',
      model: 'gfs',
      wing: { ratio: 10, speed: 12, sink: 0.2 }
    };
    const map = { layer: 'climb', wind: true, marks: true, height: { kind: 'sea', metres: 2000 } };
    Object.assign(S, settings);
    Object.assign(S.map, map, { x: 196_100, y: 130_900, k: 2 });
    keep(shelf);
    reset();
    restore(shelf, 'de-AT', 0);
    expect(S).toMatchObject({ ...settings, map });
    expect(S.map.x).toBeCloseTo(196_100, 0);
    expect(S.map.y).toBeCloseTo(130_900, 0);
    expect(S.map.k).toBeCloseTo(2, 1);
  });
  it('is left alone where the old app keeps more', () => {
    const places = [
      { name: 'Elfer', lat: 47.0986, lon: 11.3243 },
      { name: 'Field', lat: 47.05, lon: 11.3, own: true, wind: 21 }
    ];
    const { shelf, own, json } = phoneWith({ [PLACES]: JSON.stringify(places), [PACKS]: 'theirs' });
    restore(shelf, 'en-GB', 0);
    keep(shelf);
    expect(json(PLACES)).toEqual(places);
    expect(own.get(PACKS)).toBe('theirs');
  });
  it('never loses a place because it has no name', () => {
    const { shelf, json } = phoneWith();
    S.saved = [bareSpot({ id: 'a', name: ' ', area: '', lat: 47, lon: 11, kind: 'pin' })];
    keep(shelf);
    expect(json(PLACES)).toEqual([{ name: UNNAMED, lat: 47, lon: 11, own: true }]);
  });
  it('speaks the units of the old app, and of the country at first', () => {
    const { shelf: used } = phoneWith({ 'av.units': 'imperial', 'av.climbUnit': 'm/s' });
    const { shelf: fresh } = phoneWith();
    expect(unitsIn(used, 'de')).toMatchObject({ height: 'ft', climb: 'm/s', wind: 'mph' });
    expect(unitsIn(fresh, 'en-US').height).toBe('ft');
    expect(unitsIn(fresh, 'en-GB').height).toBe('m');
  });
  it('counts visits and forgets everything of its own', () => {
    const { shelf, own } = phoneWith({ [PACKS]: 'theirs' });
    expect([visit(shelf), visit(shelf)]).toEqual([0, 1]);
    keep(shelf);
    wipe(shelf);
    expect([...own.keys()]).toEqual([PACKS]);
  });
});

describe('nonsense on the phone', () => {
  it.each(['{', 'null', '[]', '7', '{"map":7,"limits":"x","pilot":9}'])('%s is left out', nonsense => {
    const { shelf } = phoneWith(Object.fromEntries(ALL.map(key => [key, nonsense])));
    restore(shelf, 'en', 0);
    expect([S.pilot, S.saved, Number.isFinite(S.map.k)]).toEqual(['local', [], true]);
  });
  it.each(
    Object.entries({
      pilot: 'ace',
      theme: 'neon',
      limits: { wind: 5 },
      wing: { ratio: 'x' },
      wingId: '',
      units: { height: 'yd' },
      words: 1,
      map: { layer: 'magic', fade: 7, mark: 'x', height: { kind: 'sea' }, wind: 'yes' }
    })
  )('a setting that does not fit changes nothing: %s', (key, value) => {
    const before = structuredClone(S);
    restore(phoneWith({ [SETTINGS]: JSON.stringify({ [key]: value }) }).shelf, 'de', 0);
    expect(S).toEqual(before);
  });
  it('a full phone, a locked one and no phone at all stop nobody', () => {
    const locked: Shelf = {
      getItem() {
        throw new Error('blocked');
      },
      setItem() {
        throw new Error('full');
      },
      removeItem() {}
    };
    for (const shelf of [locked, null])
      expect(() => {
        restore(shelf, 'en', 0);
        keep(shelf);
      }).not.toThrow();
  });
});
