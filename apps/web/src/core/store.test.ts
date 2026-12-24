import { beforeEach, describe, expect, it } from 'vitest';
import { reset, S } from './state.ts';
import { keep, restore, UNNAMED, unitsIn, visit, wipe, type Shelf } from './store.ts';

const shelf = (start: Record<string, string> = {}): Shelf & { readonly own: Map<string, string> } => {
  const own = new Map(Object.entries(start));
  return {
    own,
    getItem: key => own.get(key) ?? null,
    setItem: (key, value) => {
      own.set(key, value);
    },
    removeItem: key => {
      own.delete(key);
    }
  };
};
beforeEach(() => {
  reset();
});

describe('what the phone remembers', () => {
  it('comes back as it was', () => {
    const phone = shelf();
    restore(phone, 'de-AT', 0);
    Object.assign(S, {
      pilot: 'xc',
      words: true,
      theme: 'slate',
      model: 'gfs',
      wing: { ratio: 10, speed: 12, sink: 0.2 }
    });
    Object.assign(S.map, {
      layer: 'climb',
      wind: true,
      marks: true,
      height: { kind: 'sea', metres: 2000 },
      x: 196_100,
      y: 130_900,
      k: 2
    });
    keep(phone);
    const saw = structuredClone({
      pilot: S.pilot,
      words: S.words,
      theme: S.theme,
      model: S.model,
      wing: S.wing,
      layer: S.map.layer,
      marks: S.map.marks,
      height: S.map.height
    });
    reset();
    restore(phone, 'de-AT', 0);
    expect({
      pilot: S.pilot,
      words: S.words,
      theme: S.theme,
      model: S.model,
      wing: S.wing,
      layer: S.map.layer,
      marks: S.map.marks,
      height: S.map.height
    }).toEqual(saw);
    expect([S.map.x, S.map.y, S.map.k]).toEqual([
      expect.closeTo(196_100, 0),
      expect.closeTo(130_900, 0),
      expect.closeTo(2, 1)
    ]);
  });
  it('is left alone where the old app keeps more', () => {
    const phone = shelf({
      'av.places.v1': JSON.stringify([
        { name: 'Elfer', lat: 47.0986, lon: 11.3243 },
        { name: 'Field', lat: 47.05, lon: 11.3, own: true, wind: 21 }
      ]),
      'av.packs': 'theirs'
    });
    restore(phone, 'en-GB', 0);
    keep(phone);
    expect(JSON.parse(phone.own.get('av.places.v1')!)).toEqual([
      { name: 'Elfer', lat: 47.0986, lon: 11.3243 },
      { name: 'Field', lat: 47.05, lon: 11.3, own: true, wind: 21 }
    ]);
    expect(phone.own.get('av.packs')).toBe('theirs');
  });
  it('never loses a place because it has no name', () => {
    const phone = shelf();
    S.saved = [
      {
        id: 'a',
        name: ' ',
        area: '',
        lat: 47,
        lon: 11,
        at: [0, 0],
        alt: 0,
        sectors: [],
        guessed: true,
        flat: false,
        faces: null,
        closed: false,
        kind: 'pin'
      }
    ];
    keep(phone);
    expect(JSON.parse(phone.own.get('av.places.v1')!)).toEqual([{ name: UNNAMED, lat: 47, lon: 11, own: true }]);
  });
  it('survives nonsense, a full phone and no phone at all', () => {
    for (const bad of ['{', 'null', '[]', '7', '{"map":7,"limits":"x","pilot":9}']) {
      reset();
      restore(
        shelf({
          'wm.settings.v1': bad,
          'av.places.v1': bad,
          'av.view.v1': bad,
          'av.fix.v1': bad,
          'av.route.v1': bad,
          'wm.routes.v1': bad
        }),
        'en',
        0
      );
      expect(S.pilot).toBe('local');
      expect(S.saved).toEqual([]);
      expect(Number.isFinite(S.map.k)).toBe(true);
    }
    for (const [key, bad] of Object.entries({
      pilot: 'ace',
      theme: 'neon',
      limits: { wind: 5 },
      wing: { ratio: 'x' },
      wingId: '',
      units: { height: 'yd' },
      words: 1,
      map: { layer: 'magic', fade: 7, mark: 'x', height: { kind: 'sea' }, wind: 'yes' }
    })) {
      reset();
      const { map, ...rest } = structuredClone({ ...S });
      restore(shelf({ 'wm.settings.v1': JSON.stringify({ [key]: bad }) }), 'de', 0);
      expect({ ...S, map }, key).toEqual({ ...rest, map });
      expect(S.map, key).toEqual(map);
    }
    const full: Shelf = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
      removeItem() {}
    };
    expect(() => {
      restore(full, 'en', 0);
      keep(full);
      restore(null, 'en', 0);
      keep(null);
    }).not.toThrow();
  });
  it('speaks the units of the old app, and of the country at first', () => {
    expect(unitsIn(shelf({ 'av.units': 'imperial', 'av.climbUnit': 'm/s' }), 'de')).toMatchObject({
      height: 'ft',
      climb: 'm/s',
      wind: 'mph'
    });
    expect([unitsIn(shelf(), 'en-US').height, unitsIn(shelf(), 'en-GB').height]).toEqual(['ft', 'm']);
  });
  it('counts visits and forgets everything of its own', () => {
    const phone = shelf({ 'av.packs': 'theirs' });
    expect([visit(phone), visit(phone)]).toEqual([0, 1]);
    keep(phone);
    wipe(phone);
    expect([...phone.own.keys()]).toEqual(['av.packs']);
  });
});
