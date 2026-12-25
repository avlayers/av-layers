/** Commands of the airspace page. */
import { valueOf } from '@av/feed';
import { compass } from '@av/sky/math';
import { render } from '../core/frames.ts';
import { openPane } from '../core/navigation.ts';
import { define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { cutNow, zoneIn } from './cut.ts';

const pick = (id: string): void => {
  if (S.zone) S.zone = { ...S.zone, id };
};
define({
  /** Opens the cut through a zone over the open place. */
  zone(id) {
    if (!S.site) return;
    S.zone = { at: S.site.at, azimuth: S.zone?.azimuth ?? 0, id };
    openPane('zone', { over: true });
    S.relief = false;
    S.map.airspace = true;
  },
  'zone-pick': pick,
  'zone-next'(by) {
    const cut = valueOf(cutNow());
    const now = cut && zoneIn(cut);
    if (!now) return;
    const { zones } = cut;
    pick(zones[(zones.indexOf(now) + Number(by) + zones.length) % zones.length]!.zone.id);
  }
});
/** The cut turns in steps of this angle, degrees. */
const TURN = 15;
const turnTo = (degrees: number): void => {
  if (S.zone) S.zone = { ...S.zone, azimuth: (Math.round(degrees / TURN) * TURN + 360) % 360 };
};
slider('azimuth', {
  move({ x, y }) {
    turnTo(compass(x - 0.5, 0.5 - y));
    render();
  },
  step: by => turnTo((S.zone?.azimuth ?? 0) + by * TURN)
});
