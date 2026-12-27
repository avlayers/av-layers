/** Commands of the airspace page. */
import { valueOf } from '@av/feed';
import { compass } from '@av/sky/math';
import { render } from '../core/frames.ts';
import { openPane } from '../core/navigation.ts';
import { define, positionIn } from '../core/run.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { cutNow, zoneIn } from './cut.ts';

const pick = (id: string): void => {
  if (S.zone) S.zone = { ...S.zone, id };
};
define({
  /** `id;x,y`: opens the cut through a zone over a position, or without one over the open place. */
  zone(text) {
    const [id = '', place] = text.split(';');
    const at = place ? positionIn(place) : S.site?.at;
    if (!at) return;
    S.zone = { at, azimuth: S.zone?.azimuth ?? 0, id };
    openPane('zone');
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
export const turnTo = (degrees: number): void => {
  if (S.zone) S.zone = { ...S.zone, azimuth: (Math.round(degrees / TURN) * TURN + 360) % 360 };
};
slider('azimuth', {
  move({ x, y }) {
    turnTo(compass(x - 0.5, 0.5 - y));
    render();
  },
  step: by => turnTo((S.zone?.azimuth ?? 0) + by * TURN)
});
