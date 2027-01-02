/** The sounding of the current hour, on the same scale of heights as the day, with the wind beside it. */
import { NAMES, paintColumn, shapes, type Column } from '@av/sky';
import { RULES, type Air } from '@av/air';
import { f } from '@av/air/math';
import { drawingParts, group, path, placed, rect, words, type DrawingParts, type Hits } from '@av/sky/svg';
import { chartIcons } from '@av/tokens/icons';
import { artAt } from '@av/ui';
import { axisButton } from './axis.ts';
import { winds } from './ladder.ts';
import { momentOf } from './moment.ts';
import { paperOf } from './paper.ts';
import { ring } from './parts.ts';
import { GUTTER } from './sheet.ts';
import { emptySky } from './sky.ts';
import { heightText, type View } from './view.ts';
import { wing } from './wing.ts';

/** Width of the column of winds, and the space above and below it, px. */
const WINDS = 62;
const AROUND = { top: 10, bottom: 14 };

/** The top of the lift, with its height on the side that has room. */
function topArt(view: View, { hour, lift }: Air, x: number, y: number, isRight: boolean): string {
  const look = { size: 'base', anchor: isRight ? 'end' : undefined } as const;
  return (
    placed({ x, y: y - 6 }, wing(1.25)) +
    words('number', x + (isRight ? -22 : 22), y + 2, heightText(view, lift!.top, hour), look)
  );
}
/** The place of the lightning, beside the sign of the freezing level at the edge, px. */
const BOLT = { x: 48, y: 26, scale: 1.9 };
function stormArt(storm: Air['storm']): string {
  if (!storm) return '';
  const isDry = storm < RULES.storm;
  return group('', shapes.bolt(GUTTER + BOLT.x, BOLT.y, BOLT.scale, isDry), { hold: isDry ? NAMES.dry : NAMES.storm });
}
/** Width of the trigger temperature with its sign, px. */
const TRIGGER_W = 48;
/** The temperature on launch from which thermals rise well above it, at the height of launch. */
function triggerArt({ format }: View, { temp, at: [x, y] }: NonNullable<Column['trigger']>, right: number): string {
  const left = Math.min(x - 8, right - TRIGGER_W);
  return (
    artAt(chartIcons.thermo, left + 8, y - 13, 'sm') +
    words('number', left + 20, y - 8, format.degrees(temp), { size: 'base' }) +
    rect(
      'touch',
      { x: left - 4, y: y - 28, width: TRIGGER_W + 8, height: 30 },
      { hold: 'Trigger temperature at launch' }
    )
  );
}

interface SoundingStyle {
  readonly hits?: Hits;
  readonly t: number;
  /** Height of the values, m above the sea. */
  readonly z: number;
  readonly w: number;
  readonly h: number;
}
export function sounding(view: View, { t, z, w, h, hits }: SoundingStyle): DrawingParts {
  const { spot, place, format } = view;
  const air = view.airAt(t);
  const paper = paperOf(view, w, h, hits);
  const { y, scale } = paper;
  const right = w - WINDS;
  const { behind, before } = emptySky(paper, t, 'sounding', right);
  const { lo, hi } = scale;
  const { art, thermal, trigger } = paintColumn(air, place, {
    id: 'sounding',
    x0: GUTTER + 4,
    x1: right,
    y,
    lo,
    hi,
    isotherms: format.isotherms.filter(({ isMain }) => isMain)
  });
  const top =
    thermal !== null && air.lift
      ? topArt(view, air, thermal, y(Math.min(hi, air.lift.top)), thermal > (GUTTER + right) / 2)
      : '';
  const at = f(y(z));
  const line = path('cursor-line', `M${GUTTER} ${at}H${w}`);
  const label = `Sounding for ${spot.name}: temperature red, dew point blue. Vertical: dry-adiabatic`;
  const beside = winds(paper, { x: w, side: -1, t, now: momentOf(view, t) }, AROUND);
  const parts = [
    behind,
    art,
    before,
    line,
    top,
    trigger ? triggerArt(view, trigger, right) : '',
    stormArt(air.storm),
    beside
  ];
  /* the ring is over the button of the scale */
  return drawingParts(
    'sky-art',
    { width: w, height: h, label },
    parts.join('') + axisButton(paper) + ring(GUTTER, +at, hits)
  );
}
