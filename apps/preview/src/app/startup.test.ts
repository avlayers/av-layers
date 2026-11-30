import { describe, expect, it } from 'vitest';
import { previewQuery } from '../features/navigation/url-state';
import { WIND_STORAGE_KEY } from '../features/wind/wind-model';
import { createStartup, resolveDisplay } from './startup';

function memoryStorage(entries: Record<string, string>) {
  const map = new Map(Object.entries(entries));
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
}

const stored = memoryStorage({
  'preview-units': 'imperial',
  'preview-lift-opacity': '0.4',
  'preview-layer-opacity': JSON.stringify({ 'slate:lift': 0.4, 'slate:nope': 0.2, 'chart:lift': 3 }),
  'preview-theme': 'slate',
  [WIND_STORAGE_KEY]: JSON.stringify({ style: 'barbs', visible: false, height: 'surface', fixedHeight: 500 })
});

describe('resolveDisplay', () => {
  it('prefers the URL, then the stored preference, then the default', () => {
    const { preferences } = createStartup('', stored, true);
    expect(resolveDisplay(previewQuery('?units=metric&wstyle=hybrid', true), preferences)).toMatchObject({ units: 'metric', windStyle: 'hybrid' });
    expect(resolveDisplay(previewQuery('', true), preferences)).toMatchObject({ units: 'imperial', opacityChoices: { 'slate:lift': 0.4 }, theme: 'slate', windStyle: 'barbs', windVisible: false });
    const { preferences: empty } = createStartup('', memoryStorage({}), true);
    expect(resolveDisplay(previewQuery('', true), empty)).toMatchObject({ units: 'metric', opacityChoices: {}, windStyle: 'trails', windVisible: true, windHeight: 'surface' });
  });

  it('holds a linked opacity for the linked theme and field only', () => {
    const { preferences } = createStartup('', stored, true);
    expect(resolveDisplay(previewQuery('?theme=classic&layer=thermal-velocity&opacity=0.6', true), preferences).opacityChoices)
      .toEqual({ 'slate:lift': 0.4, 'classic:thermal-velocity': 0.6 });
    expect(createStartup('?opacity=0.6', stored, true).initial.intent.opacityChoices).toEqual({ 'slate:lift': 0.6 });
  });

  it('gives history restore the same display a fresh load of that URL gets', () => {
    for (const search of ['', '?units=metric', '?wstyle=hybrid&isobars=1']) {
      const startup = createStartup(search, stored, true);
      const restored = resolveDisplay(previewQuery(search, true), startup.preferences);
      for (const [key, value] of Object.entries(restored)) {
        expect(startup.initial.intent[key as keyof typeof restored], `${search} ${key}`).toEqual(value);
      }
    }
  });
});
