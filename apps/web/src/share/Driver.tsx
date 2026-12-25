/** The page for the driver: where and when to pick up the pilot. */
import { valueOf } from '@av/feed';
import { boxAround, distance, isWarning, latLon, lengthOf, NO_CALL, rainCall, REASONS, type Pos } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { drawing } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Button, Icon, Svg } from '@av/ui';
import { feed } from '../core/feed.ts';
import { hourAt, landingAt } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf, HOURS } from '../core/time.ts';
import { glideNow } from '../glide/model.ts';
import { miniMap } from '../map/mini.ts';
import { nameAround } from '../map/near.ts';
import { PageHead } from '../parts/Head.tsx';
import { directions } from '../places/directions.ts';
import { landsAt, routeNow } from '../route/flight.ts';

/** The end of a flight has the name of a landing field this close to it, m. */
const FIELD_M = 1500;
interface End {
  readonly at: Pos;
  /** Time of the landing; null if it is not planned. */
  readonly t: number | null;
}
function nameOf(at: Pos): string {
  const fields = valueOf(feed().landings(boxAround(at, FIELD_M))) ?? [];
  const field = minBy(fields, one => distance(one.at, at));
  if (field && distance(field.at, at) < FIELD_M) return field.name;
  return valueOf(feed().spot(latLon(at)))?.name || nameAround(at);
}
/** The end of a route. While the forecast is loading its time follows from the mean speed. */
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
/** The landing of the open launch, without a time. */
function launchEnd(): End | null {
  const landing = S.site && valueOf(landingAt(S.site));
  return landing ? { at: landing.at, t: null } : null;
}

interface Note {
  readonly icon: IconName;
  readonly text: string;
}
/** Weather counts from this long before the landing. Until this long after it, it may end the flight early, h. */
const BEFORE = 3;
const AFTER = 1.5;
/** Rain or storms at the landing on that day; null if the forecast is incomplete. */
function weatherNote(at: Pos, t: number): Note | null {
  const midnight = dayOf(t) * 24;
  const hours = HOURS.filter(hour => midnight + hour >= t - BEFORE).map(hour => {
    const air = hourAt(latLon(at), midnight + hour);
    return { hour, call: air ? rainCall(air) : NO_CALL };
  });
  const isKnown = hours.every(({ call }) => !call.soft);
  const wet = hours.find(({ call }) => isWarning(call.verdict));
  if (!wet) return isKnown ? { icon: 'sun', text: 'Dry all day' } : null;
  const { icon, name } = REASONS[wet.call.reason!];
  /* the rain of an hour falls before it */
  const start = wet.hour - 1;
  const from = format().clock(start);
  const falls = `${name} from ${from}`;
  if (midnight + start < t + AFTER) return { icon, text: `${falls}. The flight may end earlier and elsewhere` };
  return { icon, text: isKnown ? `Dry until ${from}` : falls };
}

/** The driver arrives this much before the landing and waits this much after it, h. */
const EARLY = 0.35;
const LATE = 0.5;
/** The time rounded to ten minutes. */
const tenMinutes = (t: number, round: (value: number) => number): string => format().clock(round(hourOf(t) * 6) / 6);
const When = ({ t }: { readonly t: number | null }) =>
  t === null ? (
    <p class="driver-when">
      after <b>{tenMinutes(S.t, Math.round)}</b>
    </p>
  ) : (
    <p class="driver-when">
      <b>{tenMinutes(t, Math.round)}</b> {tenMinutes(t - EARLY, Math.floor)} to {tenMinutes(t + LATE, Math.ceil)}
    </p>
  );
const MAP = { width: 358, height: 250 };
export function Driver() {
  const end = routeEnd() ?? glideEnd() ?? launchEnd();
  if (!end)
    return (
      <>
        <PageHead title="Pick up" />
        <div class="driver">
          <p class="driver-note">
            <Icon id="flag" />
            Choose a landing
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
          <Svg of={drawing('', { ...MAP, label: 'Map of the landing' }, miniMap(at, MAP.width, MAP.height))} />
        </div>
        {note && (
          <p class="driver-note">
            <Icon id={note.icon} />
            {note.text}
          </p>
        )}
        <a class="button" data-tone="plan" data-wide href={directions(at)} target="_blank" rel="noreferrer">
          <Icon id="car" size="lg" />
          Directions
        </a>
        <p class="quiet">
          {t === null ? 'Wait for a call from the pilot.' : 'Planned landing. The time is from the forecast.'}
        </p>
      </div>
    </>
  );
}
