/** Measured wind on the map: one ink, streaming downwind. On a launch it grows out of the launch's own mark. */
import { valueOf, type Seen } from '@av/feed';
import type { PlacedMark, Rect, Room, Stage } from '@av/map';
import { pointName } from '@av/pilot';
import { streamer } from '@av/sky';
import { f, vector } from '@av/sky/math';
import { light } from '@av/tokens';
import { S } from '../core/state.ts';
import { feed, isNow, U } from '../core/world.ts';
import { ageText, freshOf, isOver, minutesOld, placeOf } from '../live/stations.ts';
import type { Extra } from './tools.ts';

/** Two stations this close show as one; closer to a mark than that it belongs to the mark, px. */
const SAME_PX = 13;
const MARK_PX = 20;
/** Pixels per unit from which stations have numbers. */
const NUMBERS_FROM = 1.5;
/** From the middle of a launch's mark to its edge, where the streamer begins, px. */
const EDGE = 17;
/** How far upwind the numbers stand, from a launch and from a bare station, px. */
const UPWIND = { launch: 34, bare: 19 };
const NUMBERS = [21, 9] as const;
const ART = 96;

type Point = readonly [x: number, y: number];
/** Half of the room a station takes, px. */
const ROOM = 12;
const boxAt = ([x, y]: Point, halfW: number, halfH: number): Rect => [x - halfW, y - halfH, x + halfW, y + halfH];
/** Downwind on the screen, where north is up. Calm air streams down. */
function downwind(from: number | null): Point {
  const [east, north] = vector({ speed: 1, from: from ?? 0 });
  return [east, -north];
}

function numbersArt({ now }: Seen, [x, y]: Point, isDark: boolean): string {
  const format = U();
  const gust = now.gust === null ? '' : format.wind(now.gust);
  const plain = isOver(now) ? light.no : light.ink;
  const halo = isDark ? 'rgba(11,24,38,.8)' : 'rgba(255,255,255,.92)';
  return `<text x="${f(x)}" y="${f(y + 5)}" text-anchor="middle" font-size="13.500" font-weight="780" fill="${isDark ? '#fff' : plain}" stroke="${halo}" stroke-width="3.400" paint-order="stroke" stroke-linejoin="round" letter-spacing="-.3">${format.wind(now.speed!)}<tspan font-size="11" font-weight="700" dx="2.500">${gust}</tspan></text>`;
}
function nameOf(seen: Seen): string {
  const { station, now } = seen;
  const { wind, units } = U();
  const from = now.from === null ? 'calm' : pointName(now.from);
  const gust = now.gust === null ? '' : `, gusts ${wind(now.gust)}`;
  const reading = `${from} ${wind(now.speed!)}${gust} ${units.wind}`;
  return `${station.name}, ${freshOf(seen) === 'stale' ? 'no fresh reading' : reading}, ${ageText(minutesOld(now))} ago`;
}
function markFor(stage: Stage, seen: Seen, pin: PlacedMark | undefined, room: Room, isDark: boolean): Extra {
  const { station, now } = seen;
  const at = placeOf(station);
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
  const mark = streamer(0, 0, now, fresh, { over: isOver(now), size: 1.12, ink: light.ink, paper: '#fff' });
  return {
    id: `station-${station.id}`,
    at,
    kind: 'station',
    act: `station:${station.id}`,
    shift: [x - own[0], y - own[1]],
    light: true,
    name: nameOf(seen),
    art: `<svg width="${ART}" height="${ART}" viewBox="${-ART / 2} ${-ART / 2} ${ART} ${ART}" aria-hidden="true">${mark}${hasNumbers ? numbersArt(seen, numbers, isDark) : ''}</svg>`
  };
}
/** A measurement only exists for now. `pins` are the launches that have their marks already. */
export function stationMarks(stage: Stage, pins: readonly PlacedMark[], room: Room, isDark: boolean): readonly Extra[] {
  if (!S.map.live || !isNow()) return [];
  const used: Point[] = [];
  const marks: Extra[] = [];
  for (const seen of valueOf(feed().stations(stage.bounds(20))) ?? []) {
    const own = stage.at(...placeOf(seen.station));
    const isBeside = ([x, y]: Point, px: number) => Math.hypot(x - own[0], y - own[1]) < px;
    if (seen.now.speed === null || used.some(at => isBeside(at, SAME_PX))) continue;
    used.push(own);
    const pin = pins.find(({ x, y }) => isBeside([x, y], MARK_PX));
    /* an old reading does not hang on a fresh call */
    if (pin && freshOf(seen) === 'stale') continue;
    marks.push(markFor(stage, seen, pin, room, isDark));
  }
  return marks;
}
