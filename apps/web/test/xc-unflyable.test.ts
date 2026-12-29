/** Unflyable XC route detail rendering, hazard verdict styling, and mixed-unit parity (#1803). */
import { describe, expect, it } from 'vitest';
import { ready } from '@av/feed';
import { METRIC } from '@av/pilot';
import { S } from '../src/core/state.ts';
import { UNFLYABLE_CASES, UNFLYABLE_DETAIL_CASES, unflyableEstimate } from './xc-crossing.ts';
import * as app from './app.ts';

const { changed, open, PHONE, resize, settle, textOf, use } = app;

describe('XC unflyable detail in Route pane', () => {
  it('renders all 14 causes with hazard verdict and unit parity across metric, imperial, and NZ mixed units', async () => {
    resize(PHONE);
    await open('route', 'route-page:xc');
    for (const [reason, detail, units, label, verdict] of UNFLYABLE_DETAIL_CASES) {
      S.units = units;
      use(changed({ xcRoutes: () => ready(unflyableEstimate(reason, detail)) }));
      await settle();
      expect(textOf('.wave-blank')).toContain(label);
      expect(document.querySelector('.wave-blank')?.getAttribute('role')).toBe('status');
      expect(document.querySelector('.wave-blank .blank')?.getAttribute('data-verdict')).toBe(verdict);
    }
    // AGL mode (including tow fields) explicitly appends MSL on MSL airspace ceilings.
    S.above = true;
    S.units = METRIC;
    use(
      changed({
        xcRoutes: () =>
          ready(
            unflyableEstimate('hazard', {
              cause: 'airspace-ceiling',
              scope: 'start',
              ceilingM: 1981,
              ceilingDatum: 'MSL'
            })
          )
      })
    );
    await settle();
    expect(textOf('.wave-blank')).toContain('Airspace 1980 m MSL');
    S.above = false;
    S.units = METRIC;
    for (const [reason, label] of UNFLYABLE_CASES) {
      use(changed({ xcRoutes: () => ready(unflyableEstimate(reason)) }));
      await settle();
      expect(textOf('.wave-blank')).toContain(label);
      expect(document.querySelector('.wave-blank .blank')?.getAttribute('data-verdict')).toBe(
        reason === 'hazard' ? 'no' : null
      );
    }
    use(changed({ xcRoutes: () => ready(unflyableEstimate('unavailable')) }));
    await settle();
    expect([textOf('.wave-blank'), document.querySelector('.wave-blank .blank')?.getAttribute('data-verdict')]).toEqual(
      [expect.stringContaining('No forecast'), null]
    );
  });
});
