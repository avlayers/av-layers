/** Facts about a launch that do not change with the weather: directions, height, access. */
import type { Spot } from '@av/pilot';
import { NO_DATA, rose } from '@av/sky';
import { drawing, words } from '@av/sky/svg';
import { sunriseSunsetInRange } from '@av/solar';
import type { IconName } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { clockNow, momentText } from '../core/clock.ts';
import { hourAt, runAt } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { directions } from '../places/elsewhere.ts';
import { Tile } from './Tile.tsx';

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
      {value ?? NO_DATA}
      {more && <small>{more}</small>}
    </dd>
  </>
);
/* ---- the page ---- */
function SunFact({ spot }: { readonly spot: Spot }) {
  const clock = clockNow();
  const midnight = dayOf(S.t) * 24;
  const sun = sunriseSunsetInRange(spot.lat, spot.lon, clock.ms(midnight), clock.ms(midnight + 24));
  const at = (ms: number): string => format().clock(clock.t(ms));
  return <Fact icon="sun" name="Sunrise and sunset" value={sun && `${at(sun.sunrise)}–${at(sun.sunset)}`} />;
}
/** The model, and its ground. If that is far from the launch, the forecast wind is less reliable. */
function SourceFacts({ spot }: { readonly spot: Spot }) {
  const run = runAt(spot, S.t);
  const ground = hourAt(spot, S.t)?.ground;
  const more = run ? `${run.gridKm} km, ${momentText(run.cycle)}` : '';
  return (
    <>
      <Fact icon="models" name="Forecast model, grid and run" value={run?.name ?? null} more={more} />
      {ground !== undefined && <Fact icon="pyramid" name="Terrain of the model" value={format().altitude(ground)} />}
    </>
  );
}

/** Decimals of copied coordinates. */
const DECIMALS = 5;
export function PlacePage({ spot }: { readonly spot: Spot }) {
  const { lat, lon, page, guessed } = spot;
  return (
    <>
      <div class="place">
        <Svg of={compass(spot)} data-hold={guessed ? 'Launch sector estimated from the terrain' : 'Launch sectors'} />
        <dl>
          <Fact icon="sock" name="Launch altitude" value={format().altitude(spot.alt)} />
          <SunFact spot={spot} />
          <SourceFacts spot={spot} />
        </dl>
      </div>
      <div class="tiles">
        <Tile icon="car" label="Directions" name="Directions to the launch" href={directions(spot.at)} />
        {page && <Tile icon="globe" label="Site info" name="ParaglidingEarth: rules, access, contacts" href={page} />}
        <Tile
          icon="copy"
          label="Coordinates"
          name={`Copy coordinates ${lat.toFixed(4)}, ${lon.toFixed(4)}`}
          act={`copy-gps:${lat.toFixed(DECIMALS)}, ${lon.toFixed(DECIMALS)}`}
        />
      </div>
    </>
  );
}
