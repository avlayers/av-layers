/** Opening a cut, turning it, and going from zone to zone. */
import type { Pos } from '@av/pilot';
import { define, render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { cutNow, zoneIn } from './cut.ts';

function open(at: Pos, name = ''): void {
  S.zone = { at, azimuth: S.zone?.azimuth ?? 0, name };
  S.pane = 'zone';
  S.page = null;
  S.week = false;
  S.tall = false;
  S.relief = false;
}
const pick = (name: string): void => {
  if (S.zone) S.zone = { ...S.zone, name };
};
define({
  /** The cut through a zone over the open place, from a chip in its picture. */
  zone(name) {
    if (!S.site) return;
    open(S.site.at, name);
    S.map.airspace = true;
  },
  'zone-at'(text) {
    const [x = NaN, y = NaN] = text.split(',').map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) open([x, y]);
  },
  'zone-pick': pick,
  'zone-next'(by) {
    const cut = cutNow();
    const now = cut && zoneIn(cut);
    if (!now) return;
    const { zones } = cut;
    pick(zones[(zones.indexOf(now) + Number(by) + zones.length) % zones.length]!.zone.name);
  }
});
/** The needle turns in steps, degrees. */
const TURN = 15;
slider('azimuth', {
  move({ x, y }) {
    if (!S.zone) return;
    const degrees = (Math.atan2(x - 0.5, 0.5 - y) * 180) / Math.PI;
    S.zone = { ...S.zone, azimuth: (Math.round(degrees / TURN) * TURN + 360) % 360 };
    render();
  }
});
