/** A touch on the hours or the days of a time bar. */
import { TAP_PX } from '@av/map';
import { clamp } from '@av/air/math';
import {
  DAYS,
  S,
  endScrub,
  firstBarDay,
  holdDays,
  moveHours,
  named,
  pickDay,
  render,
  splitCommand,
  startScrub,
  stopPlay
} from '@av/state';
import { explain, rollback, slider, type Touch } from '../dom/touch.ts';
import { Rail } from './rail.ts';
import { dayWords } from './words.ts';

/** The bar below the pane, and the one on the page of a shared forecast over it. */
const NAMES = ['main', 'shared'] as const;
export type Name = (typeof NAMES)[number];
export const rails: Readonly<Record<Name, Rail>> = { main: new Rail('main'), shared: new Rail('shared') };
const railOf = ({ arg }: Pick<Touch, 'arg'>): Rail => rails[named(NAMES, arg)];
/** The words of a position on a part of the bar, with its share of the width. */
const explainOn = (part: string, textAt: (rail: Rail, share: number) => string): void =>
  explain(part, (clientX, _, el) => {
    const { left, width } = el.getBoundingClientRect();
    return textAt(railOf({ arg: splitCommand(el.dataset['slide']!)[1] }), (clientX - left) / width);
  });
explainOn('bar', (rail, share) => rail.wordsAt(share));
explainOn('days', (_, share) => dayWords(firstBarDay() + Math.floor(clamp(share, 0, 0.999) * DAYS)));

slider('bar', {
  snapshot: () => rollback(S, 't'),
  sideways: true,
  start(touch) {
    startScrub();
    railOf(touch).pull(touch);
  },
  move: touch => railOf(touch).pull(touch),
  end(touch) {
    railOf(touch).drop();
    endScrub();
  },
  step: moveHours
});

slider('days', {
  snapshot: () => rollback(S, 't'),
  start(touch) {
    stopPlay();
    holdDays(true);
    pickDay(touch.x);
  },
  move(touch) {
    pickDay(touch.x);
    if (Math.abs(touch.dx) > TAP_PX) railOf(touch).sayDay();
  },
  end(touch) {
    holdDays(false);
    railOf(touch).bubble = null;
    render();
  }
});
