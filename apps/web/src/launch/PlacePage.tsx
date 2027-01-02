/** Facts about a launch that do not change with the weather: directions, height, access. */
import { pointName, type Spot } from '@av/pilot';
import { NO_DATA } from '@av/air';
import { rose } from '@av/sky';
import { drawingParts, words, type DrawingParts } from '@av/sky/svg';
import { sunriseSunsetOfDay } from '@av/solar';
import { assess, clockNow, dayOf, format, isOnline, momentText, runAt, S } from '@av/state/view';
import type { IconRef } from '@av/tokens/icons';
import { Icon, Svg } from '@av/ui';
import '../dom/clipboard.ts';
import { directions } from '../places/elsewhere.ts';
import { launchArea } from '../places/known.ts';
import { Tile } from './Tile.tsx';
import { paneIcons } from '@av/tokens/pane-icons';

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
function compass(spot: Spot): DrawingParts {
  const wind = assess(spot, S.t).facts?.wind ?? null;
  const letters = CARDINALS.map(({ name, x, y }) =>
    words('label', MIDDLE + x * LETTERS, MIDDLE + DROP + y * LETTERS, name, { size: 'sm', anchor: 'middle' })
  );
  const { sectors, guessed } = spot;
  const art = rose(MIDDLE, MIDDLE, 46, { sectors, guessed, wind }) + letters.join('');
  return drawingParts('', { width: SIZE, height: SIZE, label: sectorText(spot) }, art);
}
const sectorsName = (guessed: boolean): string =>
  guessed ? 'Launch sector estimated from the terrain' : 'Launch sectors';
/** The compass in words: the good wind directions, then the possible ones. */
function sectorText({ sectors, guessed }: Spot): string {
  const fitting = (fit: number): string =>
    sectors.flatMap((one, i) => (one === fit ? [pointName((i * 360) / sectors.length)] : [])).join(', ');
  const [good, possible] = [fitting(2), fitting(1)];
  return [`${sectorsName(guessed)}: ${good || 'none'}`, possible && `possible ${possible}`].filter(Boolean).join('; ');
}

/* ---- parts ---- */
interface FactProps {
  readonly icon: IconRef;
  readonly name: string;
  /** Null: not known. */
  readonly value: string | null;
  readonly more?: string;
}
const Fact = ({ icon, name, value, more }: FactProps) => (
  <>
    <dt data-hold={name}>
      <Icon id={icon} />
      <span class="sr-only">{name}</span>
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
  const sun = sunriseSunsetOfDay(spot.lat, spot.lon, clock.ms(midnight), clock.ms(midnight + 24));
  const at = (ms: number): string => format().clock(clock.t(ms));
  return <Fact icon={paneIcons.sun} name="Sunrise and sunset" value={sun && `${at(sun.sunrise)}–${at(sun.sunset)}`} />;
}
function SourceFact({ spot }: { readonly spot: Spot }) {
  const run = runAt(spot, S.t);
  if (!run) return null;
  const more = `${run.gridKm} km, ${momentText(run.forced)}`;
  return <Fact icon="models" name="Forecast model, grid and run" value={run.name} more={more} />;
}

/** The download of a starred launch's area, or its state. */
function OfflineTile({ spot }: { readonly spot: Spot }) {
  const area = launchArea(spot);
  if (!area) return null;
  const { id, status, progress } = area;
  const isOff = !isOnline();
  if (status === 'whole')
    return (
      <Tile
        icon={paneIcons.check}
        label="Offline"
        name="Saved for offline use, update"
        act={`area-refresh:${id}`}
        disabled={isOff}
      />
    );
  if (status === 'stopped')
    return (
      <Tile icon="save" label="Download" name="Download for offline use" act={`area-refresh:${id}`} disabled={isOff} />
    );
  const label = status === 'active' ? `${Math.floor((progress ?? 0) * 100)}%` : 'Waiting';
  return <Tile icon={status === 'active' ? 'close' : 'clock'} label={label} name="Stop downloads" act="area-stop" />;
}

/** Decimals of copied coordinates. */
const DECIMALS = 5;
export function PlacePage({ spot }: { readonly spot: Spot }) {
  const { lat, lon, page, guessed } = spot;
  return (
    <>
      <div class="place">
        <Svg of={compass(spot)} data-hold={sectorsName(guessed)} />
        <dl>
          <Fact icon="sock" name="Launch altitude" value={format().altitude(spot.alt)} />
          <SunFact spot={spot} />
          <SourceFact spot={spot} />
        </dl>
      </div>
      <div class="tiles">
        <Tile icon="route" label="Route" name="Plan a route from here" act="route-from" />
        <Tile icon={paneIcons.car} label="Directions" name="Directions to the launch" href={directions(spot.at)} />
        <OfflineTile spot={spot} />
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
