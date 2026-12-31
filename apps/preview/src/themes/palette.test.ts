import { expect, it } from 'vitest';
import { LIFT_EDGES } from '@av/contracts/layers';
import { MAX_LIFT_VAL, rampLutFor, STOP_RAMP_SIZE } from '../features/lift-map/palette-ramp';
import { themeLiftLegendColors } from './palette';
import { THEME_PICKER } from './registry';

it('draws every theme\'s Lift key from the map ramp at each band\'s middle (#2065)', () => {
  for (const { id } of THEME_PICKER) {
    const ramp = rampLutFor(id);
    themeLiftLegendColors(id).forEach((css, i) => {
      const lo = LIFT_EDGES[i]!, hi = LIFT_EDGES[i + 1] ?? lo + 300;
      const at = Math.round(((lo + hi) / 2 / MAX_LIFT_VAL) * (STOP_RAMP_SIZE - 1)) * 4;
      const got = css.startsWith('#') ? [1, 3, 5].map(c => parseInt(css.slice(c, c + 2), 16)) : css.match(/[\d.]+/g)!.slice(0, 3).map(Number), want = [...ramp.subarray(at, at + 3)];
      // RGB only: the key keeps the first faint bands visible with a minimum opacity.
      got.forEach((value, c) => expect(Math.abs(value! - want[c]!), `${id} band ${i} (${lo}-${hi} m) ${css} vs rgb(${want.join(', ')})`).toBeLessThanOrEqual(1));
    });
  }
});
