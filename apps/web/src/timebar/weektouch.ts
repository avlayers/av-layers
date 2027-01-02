/** A touch on the time bar of a wide screen: on a name it picks the day, below it the hour too. */
import { clamp } from '@av/air/math';
import {
  DAYS,
  S,
  endScrub,
  firstBarDay,
  holdDays,
  hourAtOffset,
  moveHours,
  pickDay,
  scrubAxis,
  scrubTo,
  startScrub
} from '@av/state';
import { explain, rollback, slider, type Touch } from '../dom/touch.ts';
import { GAP, HIGH, measuresOf, TOP } from './weekmeasures.ts';
import { dayWords, hourWords } from './words.ts';

/** The day and the hour at a position, 0 to 1, in a row that is `w` wide. */
function timeAt(share: number, w: number): readonly [day: number, hour: number] {
  const { day, hour, left } = measuresOf(w);
  const x = share * w;
  const page = clamp(Math.floor((x + GAP / 2) / (day + GAP)), 0, DAYS - 1);
  return [firstBarDay() + page, hourAtOffset((x - left(page)) / hour)];
}
const isName = (y: number): boolean => y * HIGH < TOP - 3;
/** The touch started on the names of the days: it picks a day and keeps the hour. */
const pull = (touch: Touch): void =>
  scrubAxis() === 'day' ? pickDay(touch.x) : scrubTo(...timeAt(touch.x, Number(touch.arg)));
slider('weekline', {
  snapshot: () => rollback(S, 't'),
  dragAfterHold: true,
  start(touch) {
    if (isName(touch.y)) holdDays(true);
    else startScrub();
    pull(touch);
  },
  move: pull,
  end() {
    if (scrubAxis() === 'day') holdDays(false);
    else endScrub();
  },
  step: moveHours
});
explain('weekline', (clientX, clientY, el) => {
  const { left, top, width, height } = el.getBoundingClientRect();
  const [day, hour] = timeAt((clientX - left) / width, width);
  return isName((clientY - top) / height) ? dayWords(day) : hourWords(day, hour);
});
