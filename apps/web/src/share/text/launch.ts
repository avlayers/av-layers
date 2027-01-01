/** A launch at one hour, and its day, in words. */
import type { Spot } from '@av/pilot';
import { assess, dayOf, dayVerdictText, format, launchBars, timeText } from '@av/state';
import { limitsText } from '../limits.ts';
import { sentence } from './sentence.ts';

/** The name of a place, and the height of a wing over it. */
export const placeName = ({ name, aloft }: Spot): string =>
  aloft === undefined ? name : `${name}, ${format().height(aloft)} ${format().units.height}`;
export const launchText = (spot: Spot, t: number): string =>
  sentence({
    call: assess(spot, t).call,
    place: placeName(spot),
    time: timeText(t),
    facts: [dayVerdictText(launchBars(spot, dayOf(t))), `Limits: ${limitsText()}`]
  });
