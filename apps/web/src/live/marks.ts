/** Measured wind on the map: one ink, streaming downwind. On a launch it grows out of the launch's own mark. */
import { valueOf } from '@av/feed';
import type { PlacedMark, Room, Stage } from '@av/map';
import { pointName } from '@av/pilot';
import { streamer } from '@av/sky';
import { f } from '@av/sky/math';
import { light } from '@av/tokens';
import { S } from '../core/state.ts';
import { feed, isNow, U } from '../core/world.ts';
import type { Extra } from '../map/tools.ts';
import { ageText, freshOf, isOver, minutesOld, stationAt } from './live.ts';

/** Two stations this close show as one; closer to a mark than that it belongs to the mark, px. Numbers from this scale on. */
const SAME_PX = 13;
const MARK_PX = 20;
const NUMBERS_FROM = 1.5;
const SIZE = 96;
const showsLive = (): boolean => S.map.live && isNow();
export function stationMarks(stage: Stage, placed: readonly PlacedMark[], room: Room, dark: boolean): readonly Extra[] {
  if (!showsLive()) return [];
  const used: (readonly [number, number])[] = [];
  const format = U();
  const out: Extra[] = [];
  for (const seen of valueOf(feed().stations(stage.bounds(20))) ?? []) {
    const { station, now } = seen;
    const at = stationAt(station);
    const [x0, y0] = stage.at(...at);
    const fresh = freshOf(seen);
    const over = isOver(now);
    if (now.speed === null || used.some(([a, b]) => Math.hypot(a - x0, b - y0) < SAME_PX)) continue;
    used.push([x0, y0]);
    const pin = placed.find(mark => Math.hypot(mark.x - x0, mark.y - y0) < MARK_PX);
    if (pin && fresh === 'stale') continue;
    const down = (((now.from ?? 0) + 180) * Math.PI) / 180;
    const off = pin && now.from !== null ? 17 : 0;
    const x = pin ? pin.x + Math.sin(down) * off : x0;
    const y = pin ? pin.y - Math.cos(down) * off : y0;
    const reach = pin ? 34 : 19;
    const lx = -Math.sin(down) * reach;
    const ly = Math.cos(down) * reach;
    const numbers =
      fresh !== 'stale' &&
      (S.map.k > NUMBERS_FROM || S.map.numbers) &&
      room.open([x + lx - 21, y + ly - 9, x + lx + 21, y + ly + 9]);
    const gust = now.gust === null ? '' : format.wind(now.gust);
    const label = numbers
      ? `<text x="${f(lx)}" y="${f(ly + 5)}" text-anchor="middle" font-size="13.500" font-weight="780" fill="${dark ? '#fff' : over ? light.no : light.ink}" stroke="${dark ? 'rgba(11,24,38,.8)' : 'rgba(255,255,255,.92)'}" stroke-width="3.400" paint-order="stroke" stroke-linejoin="round" letter-spacing="-.3">${format.wind(now.speed)}<tspan font-size="11" font-weight="700" dx="2.500">${gust}</tspan></text>`
      : '';
    if (numbers) room.take([x + lx - 21, y + ly - 9, x + lx + 21, y + ly + 9]);
    out.push({
      id: `station-${station.id}`,
      at,
      kind: 'station',
      act: `station:${station.id}`,
      shift: [x - x0, y - y0],
      light: true,
      name: `${station.name}, ${fresh === 'stale' ? 'no fresh reading' : `${now.from === null ? 'calm' : pointName(now.from)} ${format.wind(now.speed)}, gusts ${gust} ${format.units.wind}`}, ${ageText(minutesOld(now))} ago`,
      art: `<svg width="${SIZE}" height="${SIZE}" viewBox="${-SIZE / 2} ${-SIZE / 2} ${SIZE} ${SIZE}" aria-hidden="true">${streamer(0, 0, now, fresh, { over, size: 1.12, ink: light.ink, paper: '#fff' })}${label}</svg>`
    });
    room.take([x - 12, y - 12, x + 12, y + 12]);
  }
  return out;
}
