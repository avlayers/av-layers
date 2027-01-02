/** The layer picker: zero eager fetches for unselected layers/overlays while preserving availability badges and thumbnails. */
import { describe, expect, it, vi } from 'vitest';
import { blank, LOADING, preparing, ready, unserved, type Feed } from '@av/feed';
import { drawn } from '@av/tokens';
import { isScreenLoading } from '../src/map/loading.ts';
import { mapStage } from '../src/map/stage.ts';
import { inkOn } from './pens.ts';
import { fullHour, S, viewArea } from '@av/state/testing';
import { blow } from '../../../packages/pilot/test/noon.ts';
import { windArea } from '../src/map/fields.ts';
import { overlayLack } from '../src/map/overlays.ts';
import { changed, eachHour, feed, find, go, nameOf, open, saveData, settle, tap, textOf, textsOf, use } from './app.ts';
import { calm } from './weather.ts';

/** Wraps a feed to record every map-layer and overlay fetch initiated while active. */
function spyMapFetches(source: Feed = feed) {
  const field = vi.fn(source.field.bind(source));
  const wind = vi.fn(source.wind.bind(source));
  const lines = vi.fn(source.lines.bind(source));
  const xc = vi.fn(source.xc.bind(source));
  const airspace = vi.fn(source.airspace.bind(source));
  const launchHours = vi.fn(source.launchHours.bind(source));
  const viewportAirspace = () => airspace.mock.calls.filter(([box]) => box[2] - box[0] > 10);
  const clear = () => {
    field.mockClear();
    wind.mockClear();
    lines.mockClear();
    xc.mockClear();
    airspace.mockClear();
    launchHours.mockClear();
  };
  return {
    doors: { field, wind, lines, xc, airspace, launchHours } satisfies Partial<Feed>,
    field,
    wind,
    lines,
    xc,
    airspace,
    launchHours,
    viewportAirspace,
    clear
  };
}

const isBlank = (act: string): boolean => find(`.layers [data-act="${act}"]`).hasAttribute('data-blank');

describe('V2 Layer Picker without eager fetches', () => {
  it('fires zero field, wind, lines, xc, or viewport airspace fetches when opening Layers with no active layers/overlays', async () => {
    saveData();
    await open();
    S.map.launches = false;
    S.map.height = { kind: 'sea', metres: 3000 };
    const spy = spyMapFetches();
    use(changed(spy.doors));
    await settle();
    spy.clear();

    await go('layers');
    expect(spy.field).not.toHaveBeenCalled();
    expect(spy.wind).not.toHaveBeenCalled();
    expect(spy.lines).not.toHaveBeenCalled();
    expect(spy.xc).not.toHaveBeenCalled();
    expect(spy.viewportAirspace()).toEqual([]);

    /* Thumbnails still render values from here() assessment without fetching unselected tiles */
    for (const id of ['top', 'climb', 'base', 'speed', 'gust', 'cape', 'cover', 'sight'])
      expect(textOf(`[data-act="layer:${id}"] .thumb-value`), id).toMatch(/\S/);
  });

  it('fetches only the newly selected layer or toggled overlay when switching in the picker', async () => {
    await open('layer:climb');
    S.map.launches = false;
    const spy = spyMapFetches();
    use(changed(spy.doors));
    await settle();
    spy.clear();

    await go('layers');
    expect(new Set(spy.field.mock.calls.map(([id]) => id))).toEqual(new Set(['climb']));
    expect(spy.wind).not.toHaveBeenCalled();
    expect(spy.lines).not.toHaveBeenCalled();
    expect(spy.xc).not.toHaveBeenCalled();
    expect(spy.viewportAirspace()).toEqual([]);

    /* Switch coloured layer to gust: only gust fetches, not the other 11 layers */
    spy.clear();
    await go('layer:gust');
    expect(new Set(spy.field.mock.calls.map(([id]) => id))).toEqual(new Set(['gust']));
    expect(spy.wind).not.toHaveBeenCalled();
    expect(spy.lines).not.toHaveBeenCalled();
    expect(spy.xc).not.toHaveBeenCalled();

    /* Toggle pressure overlay on: only pressure fetches, not meeting/airspace/wind */
    spy.clear();
    await go('over:pressure');
    expect(new Set(spy.lines.mock.calls.map(([id]) => id))).toEqual(new Set(['pressure']));
    expect(spy.wind).not.toHaveBeenCalled();
    expect(spy.viewportAirspace()).toEqual([]);
  });

  it('shows accurate unavailable badges across models and beyond mapUntil with zero fetches', async () => {
    await open();
    S.map.launches = false;
    const spy = spyMapFetches();
    use(changed(spy.doors));
    await settle();
    spy.clear();

    /* Auto model: visibility substitutes from GFS and convergence uses ICON-EU -> both available */
    await go('layers');
    expect([isBlank('layer:sight'), isBlank('over:meeting'), isBlank('layer:climb')]).toEqual([false, false, false]);
    expect(spy.field).not.toHaveBeenCalled();
    expect(spy.lines).not.toHaveBeenCalled();

    /* Pinned ICON-EU: unselected visibility is unavailable, convergence is available */
    S.model = 'icon-eu';
    await settle();
    expect([isBlank('layer:sight'), nameOf('.layers [data-act="layer:sight"]'), isBlank('over:meeting')]).toEqual([
      true,
      'Visibility, no data',
      false
    ]);
    expect(spy.field).not.toHaveBeenCalled();
    expect(spy.lines).not.toHaveBeenCalled();

    /* Pinned GFS: visibility is available, unselected convergence is unavailable (coarse grid) */
    S.model = 'gfs';
    await settle();
    expect([isBlank('layer:sight'), isBlank('over:meeting'), nameOf('.layers [data-act="over:meeting"]')]).toEqual([
      false,
      true,
      'Convergence lines, beta, no data'
    ]);
    expect(spy.field).not.toHaveBeenCalled();
    expect(spy.lines).not.toHaveBeenCalled();

    /* Beyond mapUntil (Day 4): weather layers/overlays show unavailable, airspace remains available */
    S.model = null;
    await go('day:4');
    expect([
      isBlank('layer:climb'),
      isBlank('layer:speed'),
      isBlank('layer:xc'),
      isBlank('over:rain'),
      isBlank('over:pressure'),
      isBlank('over:airspace')
    ]).toEqual([true, true, true, true, true, false]);
    expect(spy.field).not.toHaveBeenCalled();
    expect(spy.wind).not.toHaveBeenCalled();
    expect(spy.lines).not.toHaveBeenCalled();
    expect(spy.xc).not.toHaveBeenCalled();
    expect(spy.viewportAirspace()).toEqual([]);
  });

  it('shows offline badges when offline while honoring cached-available layers without fetching', async () => {
    await open();
    S.map.launches = false;
    const spy = spyMapFetches();
    const cachedClimb: Feed['layerLack'] = (what, ...rest) =>
      what === 'climb' ? null : feed.layerLack.call({ online: false } as Feed, what, ...rest);
    use(changed({ ...spy.doors, online: false, layerLack: cachedClimb }));
    await settle();
    spy.clear();

    await go('layers');
    expect([
      isBlank('layer:climb'),
      isBlank('layer:top'),
      nameOf('.layers [data-act="layer:top"]'),
      isBlank('over:airspace'),
      nameOf('.layers [data-act="over:airspace"]'),
      isBlank('over:launches'),
      nameOf('.layers [data-act="over:launches"]')
    ]).toEqual([
      false,
      true,
      'Top of lift, no signal',
      true,
      'Airspace, no signal',
      true,
      'Launches with verdict, no signal'
    ]);
    expect(spy.field).not.toHaveBeenCalled();
    expect(spy.wind).not.toHaveBeenCalled();
    expect(spy.lines).not.toHaveBeenCalled();
    expect(spy.xc).not.toHaveBeenCalled();
    expect(spy.viewportAirspace()).toEqual([]);
  });

  it('preserves full live error and preparing badges for active layer and active overlays, and guards direct overlayLack', async () => {
    const lines = vi.fn(feed.lines.bind(feed));
    use(
      changed({
        lines,
        xc: () => preparing(),
        airspace: () => blank('outside'),
        layerLack: what => (what === 'cape' ? unserved('layer') : null)
      })
    );
    await open('layer:xc', 'over:airspace', 'layers');
    expect([
      isBlank('layer:xc'),
      nameOf('.layers [data-act="layer:xc"]'),
      isBlank('over:airspace'),
      isBlank('layer:cape')
    ]).toEqual([true, 'XC reach, preparing xc', true, true]);

    /* Direct overlayLack call on an inactive overlay does not fetch */
    lines.mockClear();
    expect(overlayLack('pressure')).toBeNull();
    expect(lines).not.toHaveBeenCalled();
  });

  it('does not fetch disabled flat overlays in 3D view when opening Layers', async () => {
    await open('over:meeting', 'over:pressure', 'relief');
    const spy = spyMapFetches();
    use(changed(spy.doors));
    await settle();
    spy.clear();

    await go('layers');
    expect(spy.lines).not.toHaveBeenCalled();
    expect(find('.layers [data-act="over:meeting"]').hasAttribute('disabled')).toBe(true);
    expect(find('.layers [data-act="over:pressure"]').hasAttribute('disabled')).toBe(true);
  });

  it('shows ? for underground MSL wind thumbnails without fetching, and forwards wind height, windArea step, and fullHour for lines', async () => {
    await open();
    S.map.launches = false;
    S.map.height = { kind: 'sea', metres: 200 };
    S.t = 13.4;
    const spy = spyMapFetches();
    const layerLackSpy = vi.fn(feed.layerLack.bind(feed));
    use(changed({ ...spy.doors, layerLack: layerLackSpy }));
    await settle();
    spy.clear();
    layerLackSpy.mockClear();

    await go('layers');
    expect(spy.wind).not.toHaveBeenCalled();
    expect(textOf('[data-act="layer:speed"] .thumb-value')).toBe('?');

    const windCalls = layerLackSpy.mock.calls.filter(([what]) => what === 'wind');
    expect(windCalls.map(([, , , , step, height]) => [step, height])).toEqual([
      [viewArea().step, { kind: 'sea', metres: 200 }],
      [windArea().step, { kind: 'sea', metres: 200 }]
    ]);
    const lineCalls = layerLackSpy.mock.calls.filter(([what]) => what === 'meeting' || what === 'pressure');
    expect(lineCalls.map(([what, ms]) => [what, ms])).toEqual([
      ['meeting', fullHour(13.4)],
      ['pressure', fullHour(13.4)]
    ]);
  });

  it('has the wind at the top of the lift in its picture, also of weak lift, and that at the launch without lift', async () => {
    const pictured = async (top: number | null, climb: number | null) => {
      const strongAloft = eachHour(hour => {
        const low = calm(hour, { speed: 34, lift: { top, climb, base: null, cloudTop: null, clouds: null } });
        return { ...low, levels: low.levels.map(level => (level.z < 2500 ? level : { ...level, ...blow(45, 60) })) };
      });
      use(strongAloft);
      await open();
      Object.assign(S.map, { launches: false, wind: false, height: { kind: 'top' } });
      await go('layers');
      const { verdict } = find('[data-act="layer:speed"] [data-verdict]:not(.halo)').dataset;
      return [textOf('[data-act="layer:speed"] .thumb-value'), verdict];
    };
    expect(await pictured(3500, 0.1)).toEqual(['60', 'no']);
    expect(await pictured(2000, 0.1)).toEqual(['34', 'ok']);
    expect(await pictured(null, 0)).toEqual(['34', 'no']);
    expect((await pictured(null, null))[0]).toBe('?');
  });
});

it('paints convergence on its own without loading other weather', async () => {
  saveData();
  await open();
  const { x, y } = S.map;
  const spy = spyMapFetches();
  spy.lines.mockReturnValue(
    ready({
      lines: [
        {
          value: 1,
          points: [
            [x, y],
            [x + 10, y + 10]
          ]
        }
      ]
    })
  );
  use(changed(spy.doors));
  const visible = () =>
    inkOn(mapStage()!.sheet('lines').canvas).some(line => line.color === drawn.convergence.strong.color);
  await go('over:meeting');
  expect(visible()).toBe(true);
  await go('over:meeting');
  expect(visible()).toBe(false);
  await go('over:meeting');
  expect(visible()).toBe(true);
  expect(isScreenLoading()).toBe(false);
  expect(spy.field).not.toHaveBeenCalled();
  expect(spy.wind).not.toHaveBeenCalled();
  expect(new Set(spy.lines.mock.calls.map(([id]) => id))).toEqual(new Set(['meeting']));
});
it('the models fold tells loading and failed models from no models, and retries a failure', async () => {
  const retry = vi.fn();
  await open('layers', 'more:models');
  const shows = async (runs: Feed['runs']): Promise<readonly (string | null)[]> => {
    use({ ...changed({ runs }), retry });
    await settle();
    return [textOf('.layers .loading') ?? null, ...textsOf('.layers .blank')];
  };
  expect(await shows(() => LOADING)).toEqual(['Loading']);
  expect(await shows(() => blank('failed'))).toEqual([null, 'Not loaded']);
  await tap('.layers .blank[data-act=retry]');
  expect(retry).toHaveBeenCalledOnce();
  expect(await shows(() => ready([], LOADING))).toEqual(['Loading']);
  expect(await shows(() => ready([], blank('failed')))).toEqual([null, 'Not loaded']);
  for (const none of [blank('outside'), ready([])])
    expect(await shows(() => none)).toEqual([null, expect.stringMatching(/^No forecast for this location/)]);
  expect(await shows(feed.runs.bind(feed))).toEqual([null]);
  expect(textsOf('.layers .hour-row .model-name')).toEqual(['ICON7 km', 'GFS28 km']);
});
