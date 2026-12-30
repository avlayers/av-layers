/** The sounding of the current hour, on the same scale of heights as the day, with the wind beside it. */
import type { Spot } from '@av/pilot';
import { paintColumn, type Column } from '@av/sky';
import type { Air } from '@av/air';
import { clamp, f } from '@av/air/math';
import { drawing, path, placed, rect, words } from '@av/sky/svg';
import { iconAt } from '@av/ui';
import { cursorOver } from '../core/cursor.ts';
import { format, heightText } from '../core/format.ts';
import { beat } from '../core/frames.ts';
import { splitCommand } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf, wholeHour } from '../core/time.ts';
import { explain, slider } from '../core/touch.ts';
import { momentOf } from '../paint/moment.ts';
import { airOf, placeOf } from '../paint/place.ts';
import { GUTTER, ring } from '../paint/sheet.ts';
import { axisButton, emptySky, paperOf, touchedAt, winds } from '../paint/sky/index.ts';
import { wing } from '../paint/wing.ts';
import { explainedAt } from './finding.ts';

/** Width of the column of winds, and the space above and below it, px. */
const WINDS = 62;
const AROUND = { top: 10, bottom: 14 };

/** The top of the lift, with its height on the side that has room. */
function topArt(spot: Spot, { top }: NonNullable<Air['lift']>, x: number, y: number, isRight: boolean): string {
  const look = { size: 'base', anchor: isRight ? 'end' : undefined } as const;
  return (
    placed({ x, y: y - 6 }, wing(1.25)) + words('number', x + (isRight ? -22 : 22), y + 2, heightText(top, spot), look)
  );
}
/** Width of the trigger temperature with its sign, px. */
const TRIGGER_W = 48;
/** The temperature in the valley from which thermals reach launch, at the foot of the red line. */
function triggerArt({ temp, at: [x, y] }: NonNullable<Column['trigger']>, right: number): string {
  const left = Math.min(x - 8, right - TRIGGER_W);
  return (
    iconAt('thermo', left + 8, y - 13, 'sm') +
    words('number', left + 20, y - 8, format().degrees(temp), { size: 'base' }) +
    rect(
      'touch',
      { x: left - 4, y: y - 28, width: TRIGGER_W + 8, height: 30 },
      { hold: 'Trigger temperature in the valley' }
    )
  );
}

export function sounding(spot: Spot, w: number, h: number): string {
  const air = airOf(spot, S.t);
  const paper = paperOf(spot, w, h);
  const { y, scale } = paper;
  const right = w - WINDS;
  const { behind, before } = emptySky(paper, S.t, 'sounding', right);
  const { lo, hi } = scale;
  const { art, thermal, trigger } = paintColumn(air, placeOf(spot), {
    id: 'sounding',
    x0: GUTTER + 4,
    x1: right,
    y,
    lo,
    hi,
    isotherms: format().isotherms.filter(({ isMain }) => isMain)
  });
  const top =
    thermal !== null && air.lift
      ? topArt(spot, air.lift, thermal, y(Math.min(hi, air.lift.top)), thermal > (GUTTER + right) / 2)
      : '';
  const at = f(y(cursorOver(spot)));
  const line = path('cursor-line', `M${GUTTER} ${at}H${w}`);
  const label = `Sounding for ${spot.name}: temperature red, dew point blue. Vertical: dry-adiabatic`;
  const beside = winds(paper, { x: w, side: -1, t: S.t, now: momentOf(spot, S.t) }, AROUND);
  const parts = [behind, art, before, line, top, trigger ? triggerArt(trigger, right) : '', beside];
  /* the ring is over the button of the scale */
  return drawing(
    'sky-art',
    { width: w, height: h, label },
    parts.join('') + axisButton(paper, GUTTER) + ring(GUTTER, +at)
  );
}

/** The height at a position in the picture, 0 to 1. */
export const heightIn = (spot: Spot, y: number, h: number): number => touchedAt(spot, clamp(y) * h, h);
/* a drag up or down moves the height of the values above the picture */
/** What is at the height under a finger that is held, which moves nothing. */
explain('column', (_, clientY, el) => {
  const spot = S.site;
  const { top, height } = el.getBoundingClientRect();
  const [, h] = splitCommand(el.dataset['slide']!);
  if (!spot) return '';
  const t = wholeHour(S.t);
  return explainedAt(spot, dayOf(t), hourOf(t), heightIn(spot, (clientY - top) / height, Number(h)));
});
slider('column', {
  move({ y, arg }) {
    if (S.site) S.probe = heightIn(S.site, y, Number(arg));
    beat();
  }
});
