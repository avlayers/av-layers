/** Measured wind on the map. At a launch it starts at the edge of the launch's mark. */
import { valueOf, type Seen } from '@av/feed';
import type { PlacedMark, Rect, Room, Stage } from '@av/map';
import { pointName } from '@av/pilot';
import { streamer } from '@av/sky';
import { vector } from '@av/sky/math';
import { drawing, words } from '@av/sky/svg';
import { isNow } from '../core/clock.ts';
import { viewFeed } from '../core/feed.ts';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { viewBox } from '../core/view.ts';
import { ageText, freshOf, isOver, minutesOld, positionOf, warningsOf } from '../live/stations.ts';
import type { Extra } from './tools.ts';

/** Stations this close to each other are shown as one, and stations this close to a launch at its mark, px. */
const SAME_PX = 13;
const MARK_PX = 20;
/** Pixels per unit from which stations have numbers. */
const NUMBERS_FROM = 1.5;
/** Radius of the mark of a launch, px. */
const EDGE = 17;
/** Distance of the numbers upwind of a launch, and of a station, px. */
const UPWIND = { launch: 34, bare: 19 };
const NUMBERS = [21, 9] as const;
const ART = 96;

type Point = readonly [x: number, y: number];
/** Half of the room for a station, px. */
const ROOM = 12;
const boxAt = ([x, y]: Point, halfW: number, halfH: number): Rect => [x - halfW, y - halfH, x + halfW, y + halfH];
/** Downwind on the screen; down if calm. */
function downwind(from: number | null): Point {
  const [east, north] = vector({ speed: 1, from: from ?? 0 });
  return [east, -north];
}

function numbersArt({ now }: Seen, [x, y]: Point): string {
  const { wind } = format();
  const gust = now.gust === null ? '' : wind(now.gust);
  const look = { size: 'sm', anchor: 'middle', ...warningsOf(now) } as const;
  return words('station-number', x, y + 5, wind(now.speed!), look, gust);
}
function nameOf(seen: Seen): string {
  const { station, now } = seen;
  const { wind, units } = format();
  const from = now.from === null ? 'calm' : pointName(now.from);
  const gust = now.gust === null ? '' : `, gusts ${wind(now.gust)}`;
  const reading = `${from} ${wind(now.speed!)}${gust} ${units.wind}`;
  return `${station.name}, ${freshOf(seen) === 'stale' ? 'no fresh reading' : reading}, ${ageText(minutesOld(now))} ago`;
}
function markFor(stage: Stage, seen: Seen, pin: PlacedMark | undefined, room: Room): Extra {
  const { station, now } = seen;
  const at = positionOf(station);
  const own = stage.at(...at);
  const fresh = freshOf(seen);
  const [dx, dy] = downwind(now.from);
  const off = now.from === null ? 0 : EDGE;
  const [x, y] = pin ? [pin.x + dx * off, pin.y + dy * off] : own;
  const reach = pin ? UPWIND.launch : UPWIND.bare;
  const numbers: Point = [-dx * reach, -dy * reach];
  const box = boxAt([x + numbers[0], y + numbers[1]], ...NUMBERS);
  const hasNumbers = fresh !== 'stale' && (S.map.k > NUMBERS_FROM || S.map.numbers) && room.open(box);
  if (hasNumbers) room.take(box);
  room.take(boxAt([x, y], ROOM, ROOM));
  const mark = streamer(0, 0, now, fresh, { over: isOver(now), size: 1.12 });
  const sheet = { width: ART, height: ART, view: [-ART / 2, -ART / 2, ART, ART] } as const;
  return {
    id: `station-${station.id}`,
    at,
    kind: 'station',
    act: `station:${station.id}`,
    shift: [x - own[0], y - own[1]],
    room: 0,
    name: nameOf(seen),
    art: drawing('', sheet, mark + (hasNumbers ? numbersArt(seen, numbers) : ''))
  };
}
/** Only for the current hour. `pins` are the placed marks of launches. */
export function stationMarks(stage: Stage, pins: readonly PlacedMark[], room: Room): readonly Extra[] {
  if (!S.map.live || !isNow()) return [];
  const used: Point[] = [];
  const marks: Extra[] = [];
  for (const seen of valueOf(viewFeed().stations(viewBox())) ?? []) {
    const own = stage.at(...positionOf(seen.station));
    const isBeside = ([x, y]: Point, px: number) => Math.hypot(x - own[0], y - own[1]) < px;
    if (seen.now.speed === null || used.some(at => isBeside(at, SAME_PX))) continue;
    used.push(own);
    const pin = pins.find(({ x, y }) => isBeside([x, y], MARK_PX));
    /* an old reading would look like part of the current call */
    if (pin && freshOf(seen) === 'stale') continue;
    marks.push(markFor(stage, seen, pin, room));
  }
  return marks;
}
