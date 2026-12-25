/** Place: what does not change with the weather. Which way it faces, how high it is, where you land, how you get there. */
import type { ComponentChildren } from 'preact';
import { valueOf, type Landing } from '@av/feed';
import { distance, signed, type Spot } from '@av/pilot';
import { rose } from '@av/sky';
import { sunriseSunsetInRange } from '@av/solar';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { isDark, S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { clockNow, feed, landingAt, look, nowT, runOn, U } from '../core/world.ts';
import { nearest } from '../live/stations.ts';
import { SOFT, text } from '../paint/text.ts';
import { directions } from '../places/directions.ts';

/* ---- the compass ---- */
const SIZE = 112;
const MIDDLE = SIZE / 2;
/** Letters stand this far from the middle, px, and this much lower than their place, for the eye. */
const LETTERS = 32;
const DROP = 4.5;
const CARDINALS = [
  { name: 'N', x: 0, y: -1 },
  { name: 'E', x: 1, y: 0 },
  { name: 'S', x: 0, y: 1 },
  { name: 'W', x: -1, y: 0 }
] as const;
function compass(spot: Spot): string {
  const wind = look(spot, S.t).facts?.wind ?? null;
  const style = { align: 'middle', size: 13, weight: 720, color: SOFT } as const;
  const letters = CARDINALS.map(({ name, x, y }) =>
    text(MIDDLE + x * LETTERS, MIDDLE + DROP + y * LETTERS, name, style)
  );
  const art = rose(spot.sectors, wind, MIDDLE, MIDDLE, 46, isDark(), spot.guessed);
  return `<svg viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">${art}${letters.join('')}</svg>`;
}

/* ---- parts ---- */
interface FactProps {
  readonly icon: IconName;
  readonly name: string;
  /** null: nobody knows it here. */
  readonly value: string | null;
  readonly more?: string;
}
const Fact = ({ icon, name, value, more }: FactProps) => (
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
interface TileProps {
  readonly icon: IconName;
  readonly name: string;
  /** null: nobody knows it here. */
  readonly label: string | null;
  readonly act?: string;
  readonly href?: string;
}
/** A square that does one thing. Without `act` or `href` it only tells. */
function Tile({ icon, label, name, act, href }: TileProps) {
  const inside: ComponentChildren = (
    <>
      <Icon id={icon} size={25} weight={2} />
      {label === null ? <Icon id="off" size={18} weight={2} /> : <span>{label}</span>}
    </>
  );
  if (href)
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" aria-label={name}>
        {inside}
      </a>
    );
  if (act)
    return (
      <button data-act={act} aria-label={name}>
        {inside}
      </button>
    );
  return (
    <div role="img" aria-label={name} data-blank={label === null ? '' : undefined}>
      {inside}
    </div>
  );
}

/* ---- the page ---- */
interface Way {
  readonly landing: Landing;
  readonly metres: number;
  readonly drop: number;
  /** Glide that reaches it in still air. */
  readonly ratio: string;
}
function wayDown(spot: Spot, landing: Landing | null): Way | null {
  if (!landing) return null;
  const metres = distance(landing.at, spot.at);
  const drop = spot.alt - landing.alt;
  return { landing, metres, drop, ratio: (metres / Math.max(drop, 1)).toFixed(1) };
}
function WayFacts({ way: { landing, metres, drop, ratio } }: { readonly way: Way }) {
  const { altitude, distance: far, height } = U();
  return (
    <>
      <Fact icon="flag" name={`Landing ${landing.name}`} value={altitude(landing.alt)} more={landing.name} />
      <Fact
        icon="ang"
        name="Glide to reach the landing, in still air"
        value={ratio}
        more={`${far(metres)}, −${height(drop)}`}
      />
    </>
  );
}
/** The ground of the model beside the real one: a launch deep inside it, or high above it, has another wind. */
function GroundFact({ spot }: { readonly spot: Spot }) {
  const day = dayOf(S.t);
  const { altitude, height } = U();
  const ground = look(spot, day * 24 + 13).facts?.hour.ground ?? null;
  const model = runOn(day, spot)?.name ?? 'the model';
  return (
    <Fact
      icon="pyramid"
      name={`Ground at launch inside ${model}. Beside it: the difference to the real launch`}
      value={ground === null ? null : altitude(ground)}
      more={ground === null ? '' : signed(ground - spot.alt, height)}
    />
  );
}
function SunFact({ spot }: { readonly spot: Spot }) {
  const clock = clockNow();
  const midnight = dayOf(S.t) * 24;
  const sun = sunriseSunsetInRange(spot.lat, spot.lon, clock.ms(midnight), clock.ms(midnight + 24));
  const at = (ms: number): string => U().clock(clock.t(ms));
  return <Fact icon="sun" name="Sunrise and sunset" value={sun && `${at(sun.sunrise)}–${at(sun.sunset)}`} />;
}
function SourceFact({ spot }: { readonly spot: Spot }) {
  const run = runOn(dayOf(S.t), spot);
  const more = run ? `${run.gridKm} km, ${U().clock(clockNow().t(run.cycle))}` : '';
  return <Fact icon="models" name="Where every number here comes from" value={run?.name ?? null} more={more} />;
}

function LiftTile({ spot }: { readonly spot: Spot }) {
  const answer = feed().lift(spot);
  if (answer.state === 'blank') return <Tile icon="gondola" label={null} name="Lift station" />;
  const metres = valueOf(answer);
  if (metres === null) return null;
  return <Tile icon="gondola" label={U().distance(metres)} name="Lift station this far from launch" />;
}
function StationTile({ spot }: { readonly spot: Spot }) {
  const near = valueOf(nearest(spot, 1))?.[0];
  if (!near || nowT() < 0) return null;
  const { station, metres } = near;
  return <Tile icon="live" label={U().distance(metres)} name={`Measured wind, ${station.name}`} act="page:live" />;
}
const PLACES = 5;
export function PlacePage({ spot }: { readonly spot: Spot }) {
  const answer = landingAt(spot);
  const way = wayDown(spot, valueOf(answer));
  const { lat, lon, page, flat, guessed } = spot;
  return (
    <>
      <div class="place">
        <Svg
          of={compass(spot)}
          data-hold={guessed ? 'Launch direction guessed from the terrain' : 'Launch directions'}
        />
        <dl>
          <Fact icon="sock" name="Launch height" value={U().altitude(spot.alt)} />
          <GroundFact spot={spot} />
          {!flat && answer.state === 'blank' && <Fact icon="flag" name="Landing" value={null} />}
          {way && <WayFacts way={way} />}
          <SunFact spot={spot} />
          <SourceFact spot={spot} />
        </dl>
      </div>
      <div class="tiles">
        {way && <Tile icon="car" label="Drive" name="Directions to the landing" href={directions(way.landing.at)} />}
        <Tile icon="slope" label={way ? `${way.ratio}:1` : 'Glide'} name="Glide from here" act="glide" />
        <LiftTile spot={spot} />
        <StationTile spot={spot} />
        {page && <Tile icon="globe" label="Guide" name="ParaglidingEarth: rules, access, who to ask" href={page} />}
        <Tile
          icon="copy"
          label="GPS"
          name={`Copy ${lat.toFixed(4)}, ${lon.toFixed(4)}`}
          act={`copy:${lat.toFixed(PLACES)}, ${lon.toFixed(PLACES)}`}
        />
      </div>
    </>
  );
}
