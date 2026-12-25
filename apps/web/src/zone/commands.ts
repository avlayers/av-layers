/** Opening a cut, turning it, and going from zone to zone. */
import { valueOf } from '@av/feed';
import type { Pos } from '@av/pilot';
import { openPane } from '../core/cover.ts';
import { render } from '../core/frames.ts';
import { define, positionIn } from '../core/run.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { cutNow, zoneIn } from './cut.ts';

function open(at: Pos, id = ''): void {
  S.zone = { at, azimuth: S.zone?.azimuth ?? 0, id };
  openPane('zone');
  S.relief = false;
}
const pick = (id: string): void => {
  if (S.zone) S.zone = { ...S.zone, id };
};
define({
  /** The cut through a zone over the open place, from a chip in its picture. */
  zone(id) {
    if (!S.site) return;
    open(S.site.at, id);
    S.map.airspace = true;
  },
  'zone-at'(text) {
    const at = positionIn(text);
    if (at) open(at);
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
/** The needle turns in steps, degrees. */
const TURN = 15;
const turnTo = (degrees: number): void => {
  if (S.zone) S.zone = { ...S.zone, azimuth: (Math.round(degrees / TURN) * TURN + 360) % 360 };
};
slider('azimuth', {
  move({ x, y }) {
    turnTo((Math.atan2(x - 0.5, 0.5 - y) * 180) / Math.PI);
    render();
  },
  step: by => turnTo((S.zone?.azimuth ?? 0) + by * TURN)
});
