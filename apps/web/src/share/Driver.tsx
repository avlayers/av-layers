/** The page for the driver: one job, where and when. */
import { useEffect, useState } from 'preact/hooks';
import { valueOf } from '@av/feed';
import { boxAround, distance, latLon, lengthOf, type Pos } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { wetOf } from '../core/bar.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf, HOURS } from '../core/time.ts';
import { feed, feedVersion, landingAt, U, weekOf } from '../core/world.ts';
import { miniMap } from '../map/mini.ts';
import { nameAround } from '../map/near.ts';
import { PageHead } from '../parts/Head.tsx';
import { directions } from '../places/directions.ts';

/** A landing field this close to the end gives it its name, m. */
const FIELD_M = 1500;
/** Without a route a flight is thought to take this long, h. */
const SHORT_FLIGHT = 0.5;
interface End {
  readonly at: Pos;
  readonly t: number;
}
function nameOf(at: Pos): string {
  const fields = valueOf(feed().landings(boxAround(at, FIELD_M))) ?? [];
  const field = leastBy(fields, one => distance(one.at, at));
  if (field && distance(field.at, at) < FIELD_M) return field.name;
  return valueOf(feed().spot(latLon(at)))?.name || nameAround(at);
}
/** Where a route ends, and when: until it can be flown in its own air, at its average speed. */
function useRouteEnd(): End | null {
  const [lands, set] = useState<number | null>(null);
  const { points, speed } = S.route;
  const isRoute = S.pane === 'route' && points.length > 1;
  const { t } = S;
  const version = feedVersion();
  useEffect(() => {
    if (!isRoute) return;
    void import('../route/flight.ts').then(({ landsAt, routeNow }) => {
      const flown = routeNow();
      set(flown && landsAt(flown));
    });
  }, [isRoute, t, version]);
  return isRoute ? { at: points.at(-1)!, t: lands ?? t + lengthOf(points) / speed / 3600 } : null;
}
/** Where a flight from the open launch ends: on its landing, else where it began. */
function launchEnd(): End | null {
  const { site, t } = S;
  return site && { at: valueOf(landingAt(site))?.at ?? site.at, t: t + SHORT_FLIGHT };
}

interface Note {
  readonly icon: IconName;
  readonly words: string;
}
/** Weather from this long before the landing matters, and up to this long after it may end the flight, h. */
const BEFORE = 3;
const AFTER = 1.5;
/** Rain or a storm at the landing, in the words of somebody who does not fly; null where the forecast leaves that open. */
function weatherNote({ at, t }: End): Note | null {
  const week = valueOf(weekOf(latLon(at)));
  const midnight = dayOf(t) * 24;
  const hours = HOURS.filter(hour => midnight + hour >= t - BEFORE).map(hour => ({
    hour,
    air: week?.at(midnight + hour) ?? null
  }));
  const wet = hours.find(({ air }) => wetOf(air) > 0);
  if (!wet) return hours.every(({ air }) => air && air.rain !== null) ? { icon: 'sun', words: 'Dry all day' } : null;
  const isStorm = wetOf(wet.air) === 3;
  const from = U().clock(wet.hour);
  const mayEndIt = midnight + wet.hour < t + AFTER;
  return {
    icon: isStorm ? 'storm' : 'rain',
    words: mayEndIt
      ? `${isStorm ? 'Storms' : 'Rain'} from ${from}. The flight may end earlier, somewhere else`
      : `Dry until ${from}`
  };
}

/** The driver comes a little earlier and waits a little longer, h. */
const EARLY = 0.35;
const LATE = 0.5;
/** To ten minutes. */
const tens = (t: number, round: (value: number) => number): string => U().clock(round(hourOf(t) * 6) / 6);
const MAP = { w: 358, h: 250 };
export function Driver() {
  const end = useRouteEnd() ?? launchEnd();
  if (!end) return <PageHead title="Pick up" />;
  const { at, t } = end;
  const note = weatherNote(end);
  return (
    <>
      <PageHead title="Pick up" />
      <div class="driver" data-scroll>
        <h2>{nameOf(at)}</h2>
        <p class="driver-when">
          <b>{tens(t, Math.round)}</b>
          {tens(t - EARLY, Math.floor)} to {tens(t + LATE, Math.ceil)}
        </p>
        <div class="driver-map">
          <Svg
            of={`<svg viewBox="0 0 ${MAP.w} ${MAP.h}" width="100%" role="img" aria-label="Map of the landing">${miniMap(at, MAP.w, MAP.h)}</svg>`}
          />
        </div>
        {note && (
          <p class="driver-note">
            <Icon id={note.icon} size={21} weight={2.1} />
            {note.words}
          </p>
        )}
        <a class="button" data-tone="plan" data-wide href={directions(at)} target="_blank" rel="noreferrer">
          <Icon id="car" size={26} weight={2.1} />
          Drive there
        </a>
        <p class="quiet">Planned landing. The time follows the forecast.</p>
      </div>
    </>
  );
}
