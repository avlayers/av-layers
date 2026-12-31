/** Rain and storms around the time of a landing. */
import { valueOf } from '@av/feed';
import { isWarning, latLon, NO_CALL, rainCall, REASONS, type Pos } from '@av/pilot';
import { HOUR_MS } from '@av/air/math';
import { clockNow, dayOf, format, lastHour, weekOf } from '@av/state';
import type { IconRef } from '@av/tokens/icons';
import { paneIcons } from '@av/tokens/pane-icons';

export interface Note {
  readonly icon: IconRef;
  readonly text: string;
  /** No rain and no storm: the icon is enough. */
  readonly isDry?: true;
}
/** Weather counts from this long before the landing. Until this long after it, it may end the flight early, h. */
const BEFORE = 3;
const AFTER = 1.5;
/** Rain intervals end at full UTC hours, including across a local clock change. */
export function weatherNote(at: Pos, t: number): Note | null {
  const week = valueOf(weekOf(latLon(at)));
  if (!week) return null;
  const zone = clockNow();
  // The clock resolves minutes. Keep the fraction for intervals just inside the window.
  const minute = Math.floor(t * 60) / 60;
  const arrival = zone.ms(minute) / HOUR_MS + (t - minute);
  const first = Math.ceil(arrival - BEFORE);
  const daylight = zone.ms(dayOf(t) * 24 + lastHour()) / HOUR_MS;
  const last = Math.ceil(Math.max(arrival + AFTER, daylight));
  const hours = Array.from({ length: last - first + 1 }, (_, i) => {
    const hour = first + i;
    const air = week.at(hour * HOUR_MS);
    return { hour, ...(air ? rainCall(air) : NO_CALL) };
  });
  const isKnown = hours.length > 0 && hours.every(({ soft }) => !soft);
  const wet = hours.filter(({ verdict }) => isWarning(verdict));
  const near = wet.filter(({ hour }) => hour - 1 < arrival + AFTER);
  const worst = near.find(({ verdict }) => verdict === 'no') ?? near[0];
  const clock = (hour: number) => format().clock(zone.t(hour * HOUR_MS));
  if (worst) {
    const { icon, name } = REASONS[worst.reason!];
    const before = hours.findLast(({ hour, reason }) => hour < worst.hour && reason !== worst.reason);
    const from = before ? ` from ${clock(before.hour)}` : '';
    return { icon, text: `${name}${from}, early or other landing possible` };
  }
  const [next] = wet;
  if (!next) return isKnown ? { icon: paneIcons.sun, text: 'No rain or storms', isDry: true } : null;
  const { icon, name } = REASONS[next.reason!];
  const from = clock(next.hour - 1);
  return { icon, text: isKnown ? `Dry until ${from}` : `${name} from ${from}` };
}
