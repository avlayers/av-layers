/** XC reach layer, picker options, and legend/status/pointer/launch-marks. */
import { describe, expect, it, vi } from 'vitest';
import { blank, mapReading, preparing, ready, XC_POLARS_LIST, type Field, type XcEstimate } from '@av/feed';
import { clockNow, msOf, S, XC_WING_NAMES, XC_WING_OPTIONS } from '@av/state/testing';
import { scalesOf, xcHour } from '../src/map/fields.ts';
import { COLOURS } from '../src/map/layers.ts';
import { changed, feed, find, go, has, open, settle, textOf, use } from './app.ts';

describe('XC reach layer and picker', () => {
  it('asks for the chosen day when the picker checks XC in Day mode', async () => {
    const lackSpy = vi.fn(feed.layerLack.bind(feed));
    await open();
    use(changed({ layerLack: lackSpy }));
    await go('layers');
    expect(lackSpy.mock.calls.find(([what]) => what === 'xc')?.[6]).toEqual({
      date: Date.parse(clockNow().date(0)) / 86_400_000,
      noonMs: msOf(12)
    });
  });

  it('keeps 12 coloured layers in a 4×3 grid, moves None to layer-options, and does not eagerly load XC when opening Layers', async () => {
    const xcSpy = vi.fn(feed.xc.bind(feed));
    await open();
    use(changed({ xc: xcSpy }));
    expect(COLOURS).toHaveLength(12);
    expect(COLOURS.indexOf('base')).toBeLessThan(4);
    expect(COLOURS.indexOf('gust')).toBeLessThan(8);

    await go('layers');
    expect(xcSpy).not.toHaveBeenCalled();
    expect(document.querySelectorAll('.layer-grid button')).toHaveLength(12);
    expect(find('[data-act="layer:call"]').getAttribute('aria-label')).toBe('None: no coloured layer');
    expect(has('.xc-options')).toBe(false);

    /* Selecting XC loads XC and reveals Open/Triangle, Hour/Day, and Wing class controls */
    await go('layer:xc');
    expect(xcSpy).toHaveBeenCalled();
    expect(has('.xc-options')).toBe(true);
    expect(S.map.layer).toBe('xc');
    expect(S.xc.polar).toBe('pg-sport');

    const wingButtons = [...document.querySelectorAll('.xc-options [data-act^="xc-polar:"]')];
    expect(wingButtons.map(el => el.getAttribute('data-act'))).toEqual(XC_POLARS_LIST.map(id => `xc-polar:${id}`));
    expect(wingButtons.map(el => el.textContent?.trim())).toEqual(['Club', 'Sport', 'Comp', 'HG']);
    expect(XC_WING_OPTIONS.map(({ value, show }) => [value, show])).toEqual([
      ['pg-club', 'Club'],
      ['pg-sport', 'Sport'],
      ['pg-comp', 'Comp'],
      ['hang-glider', 'HG']
    ]);
    for (const id of XC_POLARS_LIST) {
      await go(`xc-polar:${id}`);
      expect(S.xc.polar).toBe(id);
      expect(find(`.xc-options [data-act="xc-polar:${id}"]`).getAttribute('aria-checked')).toBe('true');
      expect(textOf('.key-source')).toContain(XC_WING_NAMES[id]);
    }

    await go('xc-shape:triangle');
    await go('xc-win:hour');
    await go('xc-win:day');
    const { date, noonMs } = xcSpy.mock.lastCall![4];
    expect(new Date(date * 86_400_000).toISOString().slice(0, 10)).toBe(clockNow().date(0));
    expect(noonMs).toBe(msOf(12));
    await go('xc-polar:pg-comp');
    expect(S.xc).toEqual({ shape: 'triangle', window: 'day', polar: 'pg-comp', hatches: true, start: 'day' });
    expect(textOf('.key-source')).toContain('Δ Day · Comp');
    expect(textOf('.key-source')).toContain('Hazard');
    expect(document.querySelector('.key')?.getAttribute('aria-label')).toContain('hazard areas');

    /* Toggling hazard hatching hides visual legend swatch while keeping safety readouts active */
    await go('xc-haz');
    expect(S.xc.hatches).toBe(false);
    expect(textOf('.key-source')).not.toContain('Hazard');
    expect(document.querySelector('.key')?.getAttribute('aria-label')).not.toContain('hazard areas');
    await go('xc-haz');
    expect(S.xc.hatches).toBe(true);

    /* Hour mode shows Night in legend on dark solar frames */
    await go('xc-win:hour');
    S.t = 2;
    await settle();
    expect(textOf('.key-source')).toContain('Δ Night · Comp');
    S.t = 12;
    await go('xc-win:day');

    /* Day mode xcHour stays anchored to midday, clamps only within the same solar & calendar day at 12:00+ solar, and never leaks across days */
    S.t = 6;
    expect(xcHour()).toBe(13);
    const day0Ms = msOf(0);
    const partialRun = {
      model: 'icon-eu',
      name: 'ICON-EU',
      gridKm: 7,
      cycle: day0Ms,
      forced: day0Ms,
      start: day0Ms + 6 * 3_600_000,
      end: day0Ms + 5 * 24 * 3_600_000,
      mapUntil: day0Ms + 3 * 24 * 3_600_000 + 10 * 3_600_000,
      late: false
    };
    use(changed({ runs: () => ready([partialRun]) }));
    await settle();
    /* Pre-midday cutoff (Day 3 mapUntil at 10:00, before 12:00 solar) stays at noon (13) so viewAt reports outside */
    S.t = 3 * 24 + 8;
    expect(xcHour()).toBe(3 * 24 + 13);
    /* Post-midday cutoff (12:00 local at lon 30° / zone +2 in UTC+2 = 12:00 solar) clamps to 12 on Day 3 */
    const prevRequested = S.requested;
    S.requested = { lat: 47, lon: 30 };
    use(changed({ runs: () => ready([{ ...partialRun, mapUntil: day0Ms + 3 * 24 * 3_600_000 + 12 * 3_600_000 }]) }));
    await settle();
    expect(xcHour()).toBe(3 * 24 + 12);
    S.requested = { lat: 47, lon: 22.499 };
    expect(xcHour()).toBe(3 * 24 + 13);
    S.requested = { lat: 47, lon: 22.5 };
    expect(xcHour()).toBe(3 * 24 + 12);
    /* Uncovered Day 6 (beyond mapUntil/end) does NOT clamp back to Day 3/5 */
    S.t = 6 * 24 + 10;
    expect(xcHour()).toBe(6 * 24 + 13);
    /* Past day (Day -1) does NOT clamp forward to Day 0 */
    S.t = -24 + 12;
    expect(xcHour()).toBe(-24 + 13);
    /* Run ending at 04:00 CEST (02:00 UTC) on Day 4 at Annecy (lon 6.1°, zone 0) must NOT clamp onto Day 3's solar day */
    S.requested = { lat: 45.9, lon: 6.1 };
    use(changed({ runs: () => ready([{ ...partialRun, mapUntil: day0Ms + 4 * 24 * 3_600_000 + 4 * 3_600_000 }]) }));
    await settle();
    S.t = 4 * 24 + 10;
    expect(xcHour()).toBe(4 * 24 + 13);
    S.requested = prevRequested;
    use(changed({}));
    S.t = 12;

    /* None toggle clears coloured layer cleanly */
    await go('layer:call');
    expect(S.map.layer).toBe('call');
    expect(has('.key')).toBe(false);

    /* Linked wing selection populates the map key, Layers selector, and XcFinder selector from one label source */
    await open('?xc=1&xcWing=hang-glider');
    expect(S.xc.polar).toBe('hang-glider');
    expect(textOf('.key-source')).toContain(XC_WING_NAMES['hang-glider']);
    await go('layers');
    expect(find('.xc-options [data-act="xc-polar:hang-glider"]').getAttribute('aria-checked')).toBe('true');
    await go('route', 'route-page:xc');
    expect(find('.xc-wing [data-act="xc-polar:hang-glider"]').getAttribute('aria-checked')).toBe('true');
    await go('xc-polar:pg-club');
    expect(textOf('.key-source')).toContain(XC_WING_NAMES['pg-club']);
    expect(find('.xc-wing [data-act="xc-polar:pg-club"]').getAttribute('aria-checked')).toBe('true');
  });

  it('switches XC colour ramps between light and dark satellite maps and sets data-dark on the legend', async () => {
    await open();
    await go('layer:xc');
    const lightColors = scalesOf('xc').up.colors;
    expect(document.querySelector('.key-colours')?.hasAttribute('data-dark')).toBe(false);

    /* Slate keeps a light under-layer surface (#dde3e8), so XC stays on XC_LIGHT */
    await go('theme:slate');
    expect(scalesOf('xc').up.colors).toEqual(lightColors);
    expect(document.querySelector('.key-colours')?.hasAttribute('data-dark')).toBe(false);

    /* Satellite uses a dark surface (isDark: true), switching XC to XC_DARK + data-dark */
    await go('theme:sat');
    const darkColors = scalesOf('xc').up.colors;
    expect(darkColors).not.toEqual(lightColors);
    expect(document.querySelector('.key-colours')?.hasAttribute('data-dark')).toBe(true);
  });

  it('sets data-dark on the legend for top, climb, and base on satellite only', async () => {
    await open();
    for (const layer of ['top', 'climb', 'base'] as const) {
      await go(`layer:${layer}`);
      for (const theme of ['stone', 'slate', 'chart'] as const) {
        await go(`theme:${theme}`);
        expect(document.querySelector('.key-colours')?.hasAttribute('data-dark')).toBe(false);
      }
      await go('theme:sat');
      expect(document.querySelector('.key-colours')?.hasAttribute('data-dark')).toBe(true);
    }
  });

  it('shows honest preparing, offline, failed, and coarse-overview status chips without breaking the legend', async () => {
    await open();
    await go('layer:xc');

    /* Preparing XC (404 xc-not-ready) */
    use(changed({ xc: () => preparing() }));
    await settle();
    expect(document.querySelector('.key')?.hasAttribute('data-blank')).toBe(true);
    expect(textOf('.signal')).toContain('XC');
    expect(document.querySelector('.signal')?.hasAttribute('data-late')).toBe(true);

    /* Coarse overview with failed detail tile keeps unit & run and shows ≈ XC */
    const coarseField: Field = {
      from: { model: 'icon-d2', name: 'ICON-D2', cycle: 0, forced: 0 },
      approximate: true,
      at: () => 85_000,
      hazardAt: () => false
    };
    use(changed({ xc: () => ready(coarseField, blank('failed')) }));
    await settle();
    expect(document.querySelector('.key')?.hasAttribute('data-blank')).toBe(false);
    expect(textOf('.key b')).toContain('km');
    expect(textOf('.key-source')).toContain('≈→');
    expect(textOf('.signal')).toContain('≈ XC');
  });

  it('formats hazard at launches without appending km or mi', async () => {
    await open();
    await go('layer:xc');
    const hazField: Field = {
      from: { model: 'icon-d2', name: 'ICON-D2', cycle: 0, forced: 0 },
      at: () => null,
      hazardAt: () => true
    };
    use(changed({ xc: () => ready(hazField) }));
    S.map.numbers = true;
    await settle();
    const markTexts = [...document.querySelectorAll('.mark-pin')].map(el => el.getAttribute('aria-label') ?? '');
    expect(markTexts.some(label => /XC reach (?:day )?hazard/.test(label) && !label.includes('hazard km'))).toBe(true);
  });

  it('renders terse Windy note in XcFinder when windAdvisory is true and omits it when absent (#1597)', async () => {
    await open('route', 'route-page:xc');
    const patchWind = (est: XcEstimate) => ({
      ...est,
      routes: est.routes.map(r =>
        r.mode === 'open' ? { ...r, windAdvisory: true } : { ...r, windAdvisory: undefined }
      )
    });
    use(changed({ xcRoutes: (...args) => mapReading(feed.xcRoutes(...args), patchWind) }));
    await settle();
    const openRow = find('[data-act="route-xc:open"]');
    const faiRow = find('[data-act="route-xc:fai"]');
    expect(openRow.textContent).toContain('Windy');
    expect(openRow.getAttribute('aria-label')).toContain('Windy');
    expect(faiRow.textContent).not.toContain('Windy');
    expect(faiRow.getAttribute('aria-label')).not.toContain('Windy');
  });

  it('names where the forecast ends in place of Tight window and of a weak-day blank (#2370)', async () => {
    await open('route', 'route-page:xc');
    const cut = (est: XcEstimate): XcEstimate => ({
      ...est,
      forecastEndsMs: Math.ceil(est.routes[0]!.arrivalMs / 3_600_000) * 3_600_000,
      routes: est.routes.map(r => ({ ...r, robustLate30m: false }))
    });
    use(changed({ xcRoutes: (...args) => mapReading(feed.xcRoutes(...args), cut) }));
    await settle();
    const openRow = find('[data-act="route-xc:open"]');
    expect(openRow.textContent).toContain('Forecast ends 15:00');
    expect(openRow.textContent).not.toContain('Tight window');
    use(
      changed({
        xcRoutes: (...args) =>
          mapReading(feed.xcRoutes(...args), est => ({ ...cut(est), routes: [], unflyableReason: 'no-lift' }))
      })
    );
    await settle();
    expect(textOf('.wave-blank')).toContain('Forecast ends 15:00');
  });
});
