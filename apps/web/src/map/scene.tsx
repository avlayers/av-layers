/** Everything on the map in one frame, from the ground up. What a pane adds comes from its tool (tools.ts). */
import { render as renderInto } from 'preact';
import { valueOf } from '@av/feed';
import { sayCall, type Pos, type Spot, type Verdict } from '@av/pilot';
import {
  edges,
  placeLabel,
  placeMarks,
  Room,
  textWidth,
  writeNames,
  type PlacedMark,
  type Rect,
  type Stage
} from '@av/map';
import { iconSvg, markSvg, Svg } from '@av/ui';
import { heightOf, speaker } from '../core/bars.ts';
import { judge, kindOf, landingAt, launchHour, lookNow, setView, feed, U, type Look } from '../core/world.ts';
import { S } from '../core/state.ts';
import { lookAhead } from './ahead.ts';
import { drawColours, fieldAt, valueReader } from './fields.ts';
import { LAYERS, shownLayer } from './layers.ts';
import { drawAirspace, drawMeeting, drawPressure } from './lines.ts';
import { stationMarks } from '../live/marks.ts';
import { drawShade } from '../offline/shade.ts';
import { isWide } from '../shell/size.ts';
import { openTool, type Extra } from './tools.ts';
import { drawClouds, drawRain } from './weather.ts';
import { drawFlow, drawMarks, drawNumbers, drawPeaks } from './wind.ts';

const FONT = 'Inter, system-ui, sans-serif';
const NAME = `720 14px ${FONT}`;
const VALUE = `700 13.5px ${FONT}`;
/** Farther out than this launches would only be dust. */
const LAUNCHES_FROM = 0.16;
const MANY = 260;
const RANK: Record<Verdict, number> = { ok: 0, care: 1, no: 2, unknown: 3 };
export const isDarkMap = (): boolean => S.theme === 'slate' || S.theme === 'sat';

/** Places under buttons, measured after every render of the page. */
let blocked: readonly Rect[] = [];
export const setBlocked = (rects: readonly Rect[]): void => {
  blocked = rects;
};

interface Shown {
  readonly spot: Spot;
  readonly look: Look;
  readonly x: number;
  readonly y: number;
}
let inView: readonly Shown[] = [];
/** The order of the last hour that was all there. While the next one loads the marks keep their size and their names. */
let queue: ReadonlyMap<string, number> = new Map();
/** Launches on the screen, the most useful first. */
export const launchesInView = (): readonly { readonly spot: Spot; readonly look: Look }[] => inView;
/** The call of a launch for its mark: from the hour the maps hold, or from the whole forecast once it is open. */
const lookAt = (spot: Spot): Look => (S.site?.id === spot.id ? lookNow(spot) : judge(spot, launchHour(spot, S.t)));

function launches(stage: Stage): readonly Shown[] {
  const { view } = stage;
  const [right, floor] = edges(stage.size);
  const all = view.k < LAUNCHES_FROM ? [] : (valueOf(feed().launches(stage.bounds(20))) ?? []);
  const own = S.site;
  const seen = own && own.kind === 'launch' && !all.some(spot => spot.id === own.id) ? [...all, own] : all;
  const saved = new Set(S.saved.map(spot => spot.id));
  const on = seen.flatMap(spot => {
    const [x, y] = stage.at(...spot.at);
    return x > -10 && y > 4 && x < right + 10 && y < floor + 10 ? [{ spot, x, y, look: lookAt(spot) }] : [];
  });
  const lift = ({ spot, look: { call, facts } }: Shown) => heightOf(call.verdict, facts, spot.alt);
  const waits = on.some(({ look: { call } }) => call.waiting);
  const turn = ({ spot }: Shown) => queue.get(spot.id) ?? MANY;
  const list = on
    .sort(
      (a, b) =>
        Number(b.spot.id === own?.id) - Number(a.spot.id === own?.id) ||
        Number(saved.has(b.spot.id)) - Number(saved.has(a.spot.id)) ||
        (waits
          ? turn(a) - turn(b)
          : RANK[a.look.call.verdict] - RANK[b.look.call.verdict] ||
            Number(a.look.call.soft) - Number(b.look.call.soft) ||
            lift(b) - lift(a))
    )
    .slice(0, MANY);
  if (!waits) queue = new Map(list.map(({ spot }, i) => [spot.id, i]));
  return list;
}

/** Marks every map has: you, the landing of the open launch, a place of your own. */
function standing(): readonly Extra[] {
  const out: Extra[] = [];
  const open = S.pane === 'launch' ? S.site : null;
  const landing = open && valueOf(landingAt(open));
  if (S.me) out.push({ id: 'me', at: S.me, kind: 'me', name: 'You are here' });
  if (landing)
    out.push({
      id: 'landing',
      at: landing.at,
      kind: 'landing',
      art: iconSvg('flag', 17, 2.4),
      name: `Landing ${landing.name}`
    });
  if (open?.kind === 'pin') {
    const { call } = lookNow(open);
    out.push({
      id: 'pin',
      at: open.at,
      kind: 'place',
      art: markSvg(kindOf(call), 29, call.soft),
      name: open.name,
      act: 'close'
    });
  }
  return out;
}

interface PlacedExtra {
  readonly extra: Extra;
  readonly x: number;
  readonly y: number;
  readonly side: 'left' | 'right' | null;
}
export function paint(stage: Stage): void {
  const { view, size } = stage;
  const dark = isDarkMap();
  const tool = openTool();
  const layer = shownLayer();
  const room = new Room(blocked);
  const measure = stage.sheet('top');
  setView([...stage.bounds(40)] as [number, number, number, number]);

  if (layer) drawColours(stage, layer);
  else stage.clear('colours');
  stage.sheet('colours').canvas.style.setProperty('opacity', String(S.map.fade));
  stage.sheet('colours').canvas.style.setProperty('mix-blend-mode', dark ? 'normal' : 'multiply');

  const lines = stage.clear('lines');
  drawAirspace(stage);
  tool?.under?.(stage, lines);
  drawMeeting(stage, lines);
  if (S.map.cloud) drawClouds(stage, lines, fieldAt('cover', S.t));
  if (S.map.rain) drawRain(stage, lines, fieldAt('rain', S.t), fieldAt('storm', S.t));
  drawFlow(stage, dark);
  if (!S.map.flow || !S.map.wind) drawMarks(stage, lines, dark);
  drawShade(stage, lines, dark);

  /* what the open pane adds takes its room first, then launches, other marks, numbers and names */
  const put = (list: readonly Extra[]): readonly PlacedExtra[] =>
    list.flatMap(extra => {
      const [ax, ay] = stage.at(...extra.at);
      const [dx, dy] = extra.shift ?? [0, 0];
      const x = ax + dx;
      const y = ay + dy;
      if (
        x < -40 ||
        y < -40 ||
        x > size.w + 40 ||
        y > size.h + 40 ||
        (extra.kind === 'landing' && !room.open([x - 9, y - 9, x + 9, y + 9]))
      )
        return [];
      if (!extra.light) room.take([x - 16, y - 16, x + 16, y + 16]);
      return [
        {
          extra,
          x,
          y,
          side: extra.label
            ? placeLabel(x, y, textWidth(measure, extra.label, `720 14.5px ${FONT}`) + 6, size, room, extra.labelLeft)
            : null
        }
      ];
    });
  const added = put(tool?.marks?.() ?? []);
  inView = launches(stage);
  if (S.map.launches) lookAhead(inView.some(({ look: { call } }) => call.waiting));
  const voice = speaker();
  const openId = S.pane === 'launch' || (isWide() && !S.pane) ? S.site?.id : undefined;
  const named = (spot: Spot) =>
    S.words || spot.id === voice?.id || view.k > 2.1 || (view.k > 0.7 && S.saved.some(one => one.id === spot.id));
  const info = layer && LAYERS[layer];
  const value = layer && !info?.at ? valueReader(layer) : null;
  const valueOfMark = ({ spot, look: said }: Shown): string | null => {
    if (!info) return null;
    if (info.at) return info.at(said, spot);
    const v = value?.(...spot.at) ?? null;
    return v === null ? null : (info.say ?? info.step)(v);
  };
  const shown =
    S.map.launches || S.pane === 'launch' ? inView.filter(one => S.map.launches || one.spot.id === S.site?.id) : [];
  const wishes = shown.map(one => {
    const value = valueOfMark(one);
    return {
      id: one.spot.id,
      x: one.x,
      y: one.y,
      name: one.spot.name,
      open: one.spot.id === openId,
      named: named(one.spot),
      ...(value === null ? {} : { value })
    };
  });
  const placed = placeMarks(wishes, size, room, {
    far: view.k <= 0.5,
    measure: (words, kind) => textWidth(measure, words, kind === 'name' ? NAME : VALUE)
  });
  const extras = [...put([...stationMarks(stage, placed, room, dark), ...standing()]), ...added];
  renderInto(
    <Marks
      open={openId}
      placed={placed}
      shown={shown}
      values={new Map(wishes.flatMap(wish => ('value' in wish ? [[wish.id, wish.value!] as const] : [])))}
      extras={extras}
    />,
    stage.marks
  );

  const top = stage.clear('top');
  if (S.map.flow && S.map.wind) drawMarks(stage, top, dark);
  drawPressure(stage, top, dark, room);
  drawPeaks(stage, top, room);
  drawNumbers(stage, top, dark, room);
  writeNames(top, stage.land?.names() ?? [], view.k, size, (at: Pos) => stage.at(...at), room, {
    dark,
    wordy: S.words,
    family: FONT,
    height: metres => U().height(metres)
  });
  tool?.over?.(stage, top);
}

/** Launches and other marks as real buttons, so a keyboard and a screen reader reach them. */
const px = (v: number): string => `${v.toFixed(1)}px`;
function Marks({
  open,
  placed,
  shown,
  values,
  extras
}: {
  readonly open: string | undefined;
  readonly placed: readonly PlacedMark[];
  readonly shown: readonly Shown[];
  readonly values: ReadonlyMap<string, string>;
  readonly extras: readonly PlacedExtra[];
}) {
  const by = new Map(shown.map(one => [one.spot.id, one]));
  return (
    <>
      {placed.map(({ id, x, y, form, side, most }) => {
        const {
          spot,
          look: { call }
        } = by.get(id)!;
        const value = values.get(id);
        const said = `${spot.name}, ${sayCall(call)}${value ? `, ${value}` : ''}`;
        return (
          <button
            key={id}
            class="mark-pin"
            data-mark={`pin:${id}`}
            data-form={form}
            data-side={side}
            aria-current={id === open ? 'true' : undefined}
            aria-label={said}
            style={{ '--x': px(x), '--y': px(y) }}
          >
            <i>
              <Svg of={markSvg(kindOf(call), form === 'full' ? 29 : 17, call.soft)} />
              {form === 'value' && <b>{value}</b>}
            </i>
            {side && <span style={most === undefined ? undefined : { '--most': px(most) }}>{spot.name}</span>}
          </button>
        );
      })}
      {extras.map(({ extra, x, y, side }) => (
        <button
          key={extra.id}
          class="mark-pin"
          data-mark={extra.act ?? ''}
          data-id={extra.id}
          data-kind={extra.kind}
          data-side={side}
          aria-current={extra.on ? 'true' : undefined}
          aria-label={extra.name}
          style={{ '--x': px(x), '--y': px(y) }}
        >
          <i>{extra.art ? <Svg of={extra.art} /> : extra.text}</i>
          {side && <span>{extra.label}</span>}
        </button>
      ))}
    </>
  );
}
