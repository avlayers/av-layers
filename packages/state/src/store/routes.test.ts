import { expect, it } from 'vitest';
import { encodePoints, xy } from '@av/pilot';
import { ROUTE_CONTROLLED_KEY, ROUTE_KEY, routeRecord } from '@av/versions';
import { reset, S } from '../state.ts';
import { restore, save, type Store } from './index.ts';

const line = [xy(47, 11), xy(47.1, 11.1)];
const text = encodePoints(line);

function phone(quota = Infinity) {
  const entries = new Map<string, string>();
  const store: Store = {
    getItem: key => entries.get(key) ?? null,
    removeItem: key => entries.delete(key),
    setItem(key, value) {
      const snapshot = new Map(entries).set(key, value);
      if ([...snapshot].reduce((n, [k, v]) => n + k.length + v.length, 0) > quota) throw new Error('quota');
      entries.set(key, value);
    }
  };
  const open = () => {
    reset();
    restore(store, { language: 'de-AT', zone: 'Europe/Vienna', now: 0 });
  };
  return { store, entries, open };
}

it('persists the open line and warning together when only one copy fits, preserving both after a failed edit', () => {
  const { store, open } = phone(ROUTE_KEY.length + text.length + 1);
  open();
  S.route.points = line;
  S.route.controlled = 'include';
  expect(save(store)).toBe(true);
  open();
  expect(S.route.controlled).toBe('include');
  expect(encodePoints(S.route.points)).toBe(text);
  S.route.points = [...line, xy(47.2, 11.2)];
  S.route.controlled = undefined;
  expect(save(store)).toBe(false);
  open();
  expect(S.route.controlled).toBe('include');
  expect(encodePoints(S.route.points)).toBe(text);
});

it('reads the legacy warning and replaces it only after a successful write', () => {
  const { store, entries, open } = phone();
  entries.set(ROUTE_KEY, text);
  entries.set(ROUTE_CONTROLLED_KEY, text);
  open();
  expect(S.route.controlled).toBe('include');
  S.route.controlled = undefined;
  expect(
    save({
      ...store,
      setItem: () => {
        throw new Error('quota');
      }
    })
  ).toBe(false);
  expect(entries.get(ROUTE_CONTROLLED_KEY)).toBe(text);
  expect(save(store)).toBe(true);
  expect(entries.has(ROUTE_CONTROLLED_KEY)).toBe(false);
  entries.set(ROUTE_CONTROLLED_KEY, text);
  open();
  expect(S.route.controlled).toBeUndefined();
});

it('keeps the committed route when a window saves mid-drag', () => {
  const { store, entries, open } = phone();
  open();
  S.route.points = line;
  S.route.controlled = 'include';
  S.route.beforeDrag = { ...S.route };
  S.route.points = [...line, xy(47.2, 11.2)];
  S.route.controlled = undefined;
  save(store);
  expect(entries.get(ROUTE_KEY)).toBe(routeRecord(text, true));
});

it.each([ROUTE_KEY, ROUTE_CONTROLLED_KEY])('keeps the warning after only %s fit in a legacy save', first => {
  const longer = encodePoints([...line, xy(47.2, 11.2)]);
  const { store, entries, open } = phone(ROUTE_KEY.length + ROUTE_CONTROLLED_KEY.length + text.length + longer.length);
  entries.set(ROUTE_KEY, text);
  entries.set(ROUTE_CONTROLLED_KEY, text);
  store.setItem(first, longer);
  const other = first === ROUTE_KEY ? ROUTE_CONTROLLED_KEY : ROUTE_KEY;
  expect(() => store.setItem(other, longer)).toThrow('quota');
  open();
  expect(S.route.controlled).toBe('include');
  expect(encodePoints(S.route.points)).toBe(entries.get(ROUTE_KEY));
});

it('asks for a check if the legacy warning cannot be read', () => {
  const { store, entries, open } = phone();
  entries.set(ROUTE_KEY, text);
  const get = store.getItem;
  store.getItem = key => {
    if (key === ROUTE_CONTROLLED_KEY) throw new Error('blocked');
    return get(key);
  };
  open();
  expect(S.route.controlled).toBe('include');
});
