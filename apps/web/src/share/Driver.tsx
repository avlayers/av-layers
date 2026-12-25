/** The page for the driver: one job, where and when. */
import { valueOf } from '@av/feed';
import { boxAround, distance, latLon, lengthOf, type Pos } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Button, Icon, Svg } from '@av/ui';
import { wetOf } from '../core/bar.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf, HOURS } from '../core/time.ts';
import { feed, hourAt, landingAt, U } from '../core/world.ts';
import { glideNow } from '../glide/model.ts';
import { miniMap } from '../map/mini.ts';
import { nameAround } from '../map/near.ts';
import { PageHead } from '../parts/Head.tsx';
import { directions } from '../places/directions.ts';
import { landsAt, routeNow } from '../route/flight.ts';

/** A landing field this close to the end gives it its name, m. */
const FIELD_M = 1500;
interface End {
  readonly at: Pos;
  /** When the flight is over; null where nobody planned that. */
  readonly t: number | null;
}
function nameOf(at: Pos): string {
  const fields = valueOf(feed().landings(boxAround(at, FIELD_M))) ?? [];
  const field = leastBy(fields, one => distance(one.at, at));
  if (field && distance(field.at, at) < FIELD_M) return field.name;
  return valueOf(feed().spot(latLon(at)))?.name || nameAround(at);
}
/** Where a route ends, and when: until it can be flown in its own air, at its average speed. */
function routeEnd(): End | null {
  const { points, speed } = S.route;
  if (S.pane !== 'route' || points.length < 2) return null;
  const flown = routeNow();
  return { at: points.at(-1)!, t: flown ? landsAt(flown) : S.t + lengthOf(points) / speed / 3600 };
}
function glideEnd(): End | null {
  const now = S.pane === 'glide' ? glideNow() : null;
  return now?.goal && now.line ? { at: now.goal, t: S.t + now.line.minutes / 60 } : null;
}
/** The landing of the open launch. How long somebody stays up nobody knows. */
function launchEnd(): End | null {
  const landing = S.site && valueOf(landingAt(S.site));
  return landing ? { at: landing.at, t: null } : null;
}

interface Note {
  readonly icon: IconName;
  readonly words: string;
}
/** Weather from this long before the landing matters, and up to this long after it may end the flight, h. */
const BEFORE = 3;
const AFTER = 1.5;
/** Rain or a storm at the landing around an hour, in the words of somebody who does not fly; null where the forecast leaves that open. */
function weatherNote(at: Pos, t: number): Note | null {
  const midnight = dayOf(t) * 24;
  const hours = HOURS.filter(hour => midnight + hour >= t - BEFORE).map(hour => ({
    hour,
    air: hourAt(latLon(at), midnight + hour) ?? null
  }));
  const isKnown = hours.every(({ air }) => air !== null && air.rain !== null);
  const wet = hours.find(({ air }) => wetOf(air) > 0);
  if (!wet) return isKnown ? { icon: 'sun', words: 'Dry all day' } : null;
  const isStorm = wetOf(wet.air) === 3;
  const from = U().clock(wet.hour);
  const falls = `${isStorm ? 'Storms' : 'Rain'} from ${from}`;
  const icon = isStorm ? 'storm' : 'rain';
  if (midnight + wet.hour < t + AFTER) return { icon, words: `${falls}. The flight may end earlier, somewhere else` };
  return { icon, words: isKnown ? `Dry until ${from}` : falls };
}

/** The driver comes a little earlier and waits a little longer, h. */
const EARLY = 0.35;
const LATE = 0.5;
/** To ten minutes. */
const tens = (t: number, round: (value: number) => number): string => U().clock(round(hourOf(t) * 6) / 6);
const When = ({ t }: { readonly t: number | null }) =>
  t === null ? (
    <p class="driver-when">
      after <b>{tens(S.t, Math.round)}</b>
    </p>
  ) : (
    <p class="driver-when">
      <b>{tens(t, Math.round)}</b>
      {tens(t - EARLY, Math.floor)} to {tens(t + LATE, Math.ceil)}
    </p>
  );
const MAP = { w: 358, h: 250 };
export function Driver() {
  const end = routeEnd() ?? glideEnd() ?? launchEnd();
  /* nobody lands on the launch: the pilot says where */
  if (!end)
    return (
      <>
        <PageHead title="Pick up" />
        <div class="driver">
          <p class="driver-note">
            <Icon id="flag" size={21} weight={2.1} />
            Where do you land?
          </p>
          <Button act="glide" label="Choose the landing on the map" tone="strong" wide>
            Choose on the map
          </Button>
        </div>
      </>
    );
  const { at, t } = end;
  const note = weatherNote(at, t ?? S.t);
  return (
    <>
      <PageHead title="Pick up" />
      <div class="driver" data-scroll>
        <h2>{nameOf(at)}</h2>
        <When t={t} />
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
        <p class="quiet">
          {t === null ? 'Wait for the call before you go.' : 'Planned landing. The time follows the forecast.'}
        </p>
      </div>
    </>
  );
}
