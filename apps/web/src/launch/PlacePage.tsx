/** Place: what does not change with the weather. Which way it faces, how high it is, where you land, how you get there. */
import { valueOf } from '@av/feed';
import { sunriseSunsetInRange } from '@av/solar';
import { distance, latLon, type Pos, type Spot } from '@av/pilot';
import { rose } from '@av/sky';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { clockNow, feed, landingAt, look, nowT, runOn, U } from '../core/world.ts';
import { isDark, S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { nearest } from '../live/live.ts';
import { SOFT, text } from '../paint/text.ts';

const CARDINAL = ['N', 'E', 'S', 'W'] as const;
const MIDDLE = 56;
const OUT = 32;
const compass = (spot: Spot): string => {
  const wind = look(spot, S.t).facts?.wind ?? null;
  const letters = CARDINAL.map((name, i) =>
    text(MIDDLE + [0, 1, 0, -1][i]! * OUT, 60.5 + [-1, 0, 1, 0][i]! * OUT, name, {
      align: 'middle',
      size: 13,
      weight: 720,
      color: SOFT
    })
  ).join('');
  return `<svg viewBox="0 0 112 112" width="112" height="112">${rose(spot.sectors, wind, MIDDLE, MIDDLE, 46, isDark(), spot.guessed)}${letters}</svg>`;
};
/** Directions in whatever map the phone has. */
const drive = (at: Pos): string => {
  const { lat, lon } = latLon(at);
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(5)}%2C${lon.toFixed(5)}`;
};

export function PlacePage({ spot }: { readonly spot: Spot }) {
  const format = U();
  const clock = clockNow();
  const day = dayOf(S.t);
  const sun = sunriseSunsetInRange(spot.lat, spot.lon, clock.ms(day * 24), clock.ms(day * 24 + 24));
  const answer = landingAt(spot);
  const landing = valueOf(answer);
  const run = runOn(day, spot);
  const ground = look(spot, day * 24 + 13).facts?.hour.ground ?? null;
  const away = landing ? distance(landing.at, spot.at) : 0;
  const drop = landing ? spot.alt - landing.alt : 0;
  const ratio = away / Math.max(drop, 1);
  const lift = feed().lift(spot);
  const metres = valueOf(lift);
  const station = valueOf(nearest(spot, 1))?.[0];
  const off = ground === null ? null : ground - spot.alt;
  return (
    <>
      <div class="place">
        <Svg
          of={compass(spot)}
          data-hold={spot.guessed ? 'Launch direction guessed from the terrain' : 'Launch directions'}
        />
        <dl>
          <Fact icon="sock" name="Launch height" value={format.altitude(spot.alt)} />
          <Fact
            icon="pyramid"
            name={`Ground at launch inside ${run?.name ?? 'the model'}. Beside it: the difference to the real launch`}
            value={ground === null ? null : format.altitude(ground)}
            more={off === null ? '' : `${off < 0 ? '−' : '+'}${format.height(Math.abs(off))}`}
          />
          {!spot.flat && answer.state === 'blank' && <Fact icon="flag" name="Landing" value={null} />}
          {landing && (
            <Fact
              icon="flag"
              name={`Landing ${landing.name}`}
              value={format.altitude(landing.alt)}
              more={landing.name}
            />
          )}
          {landing && (
            <Fact
              icon="ang"
              name="Glide to reach the landing, in still air"
              value={ratio.toFixed(1)}
              more={`${format.distance(away)}, −${format.height(drop)}`}
            />
          )}
          <Fact
            icon="sun"
            name="Sunrise and sunset"
            value={sun ? `${format.clock(clock.t(sun.sunrise))}–${format.clock(clock.t(sun.sunset))}` : null}
          />
          <Fact
            icon="models"
            name="Where every number here comes from"
            value={run?.name ?? null}
            more={run ? `${run.gridKm} km, ${format.clock(clock.t(run.cycle))}` : ''}
          />
        </dl>
      </div>
      <div class="tiles">
        {landing && <Tile icon="car" label="Drive" name="Directions to the landing" href={drive(landing.at)} />}
        <Tile icon="slope" label={landing ? `${ratio.toFixed(1)}:1` : 'Glide'} name="Glide from here" act="glide" />
        {lift.state === 'blank' ? (
          <Tile icon="gondola" label="" name="Lift station" blank />
        ) : (
          metres !== null && (
            <Tile icon="gondola" label={format.distance(metres)} name="Lift station this far from launch" />
          )
        )}
        {station && nowT() >= 0 && (
          <Tile
            icon="live"
            label={format.distance(station.metres)}
            name={`Measured wind, ${station.station.name}`}
            act="page:live"
          />
        )}
        {spot.page && (
          <Tile icon="globe" label="Guide" name="ParaglidingEarth: rules, access, who to ask" href={spot.page} />
        )}
        <Tile
          icon="copy"
          label="GPS"
          name={`Copy ${spot.lat.toFixed(4)}, ${spot.lon.toFixed(4)}`}
          act={`copy:${spot.lat.toFixed(5)}, ${spot.lon.toFixed(5)}`}
        />
      </div>
    </>
  );
}

function Fact({
  icon,
  name,
  value,
  more
}: {
  readonly icon: IconName;
  readonly name: string;
  readonly value: string | null;
  readonly more?: string;
}) {
  return (
    <>
      <dt aria-label={name}>
        <Icon id={icon} size={22} weight={2} />
      </dt>
      <dd data-hold={name}>
        {value ?? <Icon id="off" size={18} weight={2} />}
        {more && <small>{more}</small>}
      </dd>
    </>
  );
}
/** A square that does one thing. Without `act` or `href` it only tells. */
function Tile({
  icon,
  label,
  name,
  act,
  href,
  blank
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly name: string;
  readonly act?: string;
  readonly href?: string;
  readonly blank?: boolean;
}) {
  const inside = (
    <>
      <Icon id={icon} size={25} weight={2} />
      {blank ? <Icon id="off" size={18} weight={2} /> : <span>{label}</span>}
    </>
  );
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={name}>
      {inside}
    </a>
  ) : act ? (
    <button data-act={act} aria-label={name}>
      {inside}
    </button>
  ) : (
    <div role="img" aria-label={name} data-blank={blank ? '' : undefined}>
      {inside}
    </div>
  );
}
