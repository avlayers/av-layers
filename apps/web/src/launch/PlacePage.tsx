/** Facts about a launch that do not change with the weather: directions, height, landing, access. */
import type { ComponentChildren } from 'preact';
import { valueOf, type Landing } from '@av/feed';
import { distance, signed, type Spot } from '@av/pilot';
import { rose } from '@av/sky';
import { drawing, words } from '@av/sky/svg';
import { sunriseSunsetInRange } from '@av/solar';
import type { IconName } from '@av/tokens/icons';
import { Icon, spoken, Svg } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { clockNow, momentText, nowT } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { hourAt, landingAt, runAt } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { nearest } from '../live/stations.ts';
import { directions } from '../places/directions.ts';

/* ---- the compass ---- */
const SIZE = 112;
const MIDDLE = SIZE / 2;
/** Distance of the letters from the centre, and from the middle of a letter to its baseline, px. */
const LETTERS = 32;
const DROP = 4.5;
const CARDINALS = [
  { name: 'N', x: 0, y: -1 },
  { name: 'E', x: 1, y: 0 },
  { name: 'S', x: 0, y: 1 },
  { name: 'W', x: -1, y: 0 }
] as const;
function compass(spot: Spot): string {
  const wind = assess(spot, S.t).facts?.wind ?? null;
  const letters = CARDINALS.map(({ name, x, y }) =>
    words('label', MIDDLE + x * LETTERS, MIDDLE + DROP + y * LETTERS, name, { size: 'sm', anchor: 'middle' })
  );
  const { sectors, guessed } = spot;
  const art = rose(MIDDLE, MIDDLE, 46, { sectors, guessed, wind }) + letters.join('');
  return drawing('', { width: SIZE, height: SIZE }, art);
}

/* ---- parts ---- */
interface FactProps {
  readonly icon: IconName;
  readonly name: string;
  /** Null: not known. */
  readonly value: string | null;
  readonly more?: string;
}
const Fact = ({ icon, name, value, more }: FactProps) => (
  <>
    <dt aria-label={name}>
      <Icon id={icon} />
    </dt>
    <dd data-hold={name}>
      {value ?? <Icon id="off" size="sm" />}
      {more && <small>{more}</small>}
    </dd>
  </>
);
interface TileProps {
  readonly icon: IconName;
  readonly name: string;
  /** Null: not known. */
  readonly label: string | null;
  readonly act?: string;
  readonly href?: string;
}
/** A tile with one action, or only a fact without `act` and `href`. */
function Tile({ icon, label, name: long, act, href }: TileProps) {
  const name = spoken(label ?? '', long);
  const inside: ComponentChildren = (
    <>
      <Icon id={icon} size="lg" />
      {label === null ? <Icon id="off" size="sm" /> : <span>{label}</span>}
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
interface LandingPath {
  readonly landing: Landing;
  readonly metres: number;
  readonly drop: number;
  /** Glide ratio to reach it in still air. */
  readonly ratio: string;
}
function landingPath(spot: Spot, landing: Landing | null): LandingPath | null {
  if (!landing) return null;
  const metres = distance(landing.at, spot.at);
  const drop = spot.alt - landing.alt;
  return { landing, metres, drop, ratio: (metres / Math.max(drop, 1)).toFixed(1) };
}
function WayFacts({ way: { landing, metres, drop, ratio } }: { readonly way: LandingPath }) {
  const { altitude, distance: far, height } = format();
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
/** The ground of the model at launch. If it is far from the real one, the forecast wind is less reliable. */
function GroundFact({ spot }: { readonly spot: Spot }) {
  const { altitude, height } = format();
  const ground = hourAt(spot, S.t)?.ground ?? null;
  const model = runAt(spot, S.t)?.name ?? 'the model';
  return (
    <Fact
      icon="pyramid"
      name={`How high ${model} has the ground here, and how far that is from the real launch`}
      value={ground === null ? null : altitude(ground)}
      more={ground === null ? '' : signed(ground - spot.alt, height)}
    />
  );
}
function SunFact({ spot }: { readonly spot: Spot }) {
  const clock = clockNow();
  const midnight = dayOf(S.t) * 24;
  const sun = sunriseSunsetInRange(spot.lat, spot.lon, clock.ms(midnight), clock.ms(midnight + 24));
  const at = (ms: number): string => format().clock(clock.t(ms));
  return <Fact icon="sun" name="Sunrise and sunset" value={sun && `${at(sun.sunrise)}–${at(sun.sunset)}`} />;
}
function SourceFact({ spot }: { readonly spot: Spot }) {
  const run = runAt(spot, S.t);
  const more = run ? `${run.gridKm} km, ${momentText(run.cycle)}` : '';
  return <Fact icon="models" name="Forecast model" value={run?.name ?? null} more={more} />;
}

function LiftTile({ spot }: { readonly spot: Spot }) {
  const reading = feed().lift(spot);
  if (reading.state === 'blank') return <Tile icon="gondola" label={null} name="Lift station" />;
  const metres = valueOf(reading);
  if (metres === null) return null;
  return <Tile icon="gondola" label={format().distance(metres)} name="Distance to the lift station" />;
}
function StationTile({ spot }: { readonly spot: Spot }) {
  const near = valueOf(nearest(spot, 1))?.[0];
  if (!near || nowT() < 0) return null;
  const { station, metres } = near;
  return <Tile icon="live" label={format().distance(metres)} name={`Measured wind, ${station.name}`} act="page:live" />;
}
/** Decimals of copied coordinates. */
const DECIMALS = 5;
export function PlacePage({ spot }: { readonly spot: Spot }) {
  const reading = landingAt(spot);
  const way = landingPath(spot, valueOf(reading));
  const { lat, lon, page, flat, guessed } = spot;
  return (
    <>
      <div class="place">
        <Svg
          of={compass(spot)}
          data-hold={guessed ? 'Launch direction guessed from the terrain' : 'Launch directions'}
        />
        <dl>
          <Fact icon="sock" name="Launch height" value={format().altitude(spot.alt)} />
          <GroundFact spot={spot} />
          {!flat && reading.state === 'blank' && <Fact icon="flag" name="Landing" value={null} />}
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
        {page && <Tile icon="globe" label="Guide" name="ParaglidingEarth: rules, access, contacts" href={page} />}
        <Tile
          icon="copy"
          label="GPS"
          name={`Copy the GPS position ${lat.toFixed(4)}, ${lon.toFixed(4)}`}
          act={`copy:${lat.toFixed(DECIMALS)}, ${lon.toFixed(DECIMALS)}`}
        />
      </div>
    </>
  );
}
