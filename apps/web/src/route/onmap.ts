/** The route on the map: its line in the colours of its hours, turnpoints to drag, and a finger that draws. */
import type { MapDrag, Stage } from '@av/map';
import { ROUTE_REASONS, straightened, type Flight, type Pos, type Verdict } from '@av/pilot';
import { light } from '@av/tokens';
import { iconSvg, markSvg } from '@av/ui';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { U } from '../core/world.ts';
import { tool, type Extra } from '../map/tools.ts';
import { addPoint, halfway, pull, remember, settle } from './commands.ts';
import { setPulling } from './days.ts';
import { routeNow } from './flight.ts';

/** Pixels between two places. */
const pixels = (a: Pos, b: Pos): number => Math.hypot(a[0] - b[0], a[1] - b[1]) * S.map.k;

/* ---- a finger that draws, or takes a turnpoint along ---- */
/** Points of a hand-drawn line closer than this on the screen are one, and bumps smaller than that are straight, px. */
const APART = 6;
const BUMP = 14;
/** A finger that pulls: the line follows it from its first move on, and is a route again once it lets go. */
function drag(lineTo: (at: Pos) => readonly Pos[], done: () => readonly Pos[]): MapDrag {
  let hasMoved = false;
  return {
    move(to) {
      if (!hasMoved) {
        hasMoved = true;
        remember();
        setPulling(true);
      }
      pull(lineTo(to));
      render();
    },
    end() {
      if (!hasMoved) return;
      setPulling(false);
      settle(done());
      render();
    }
  };
}
/** The pencil: a line from here on in the place of the one on the map. */
function draw(from: Pos): MapDrag {
  const line: Pos[] = [from];
  return drag(
    to => {
      if (pixels(line.at(-1)!, to) > APART) line.push(to);
      return [...line];
    },
    () => {
      S.route.drawing = false;
      return straightened(line, BUMP / S.map.k);
    }
  );
}
/** Moves the turnpoint between two parts of the line. */
const dragBetween = (before: readonly Pos[], after: readonly Pos[]): MapDrag =>
  drag(
    to => [...before, to, ...after],
    () => S.route.points
  );

/* ---- the line ---- */
const TONES: Readonly<Record<Verdict, string>> = {
  ok: light.plan,
  care: light.care,
  no: light.no,
  unknown: '#8494a8'
};
const WIDTH = 5.4;
const RIM = 9;
function drawLine(stage: Stage, c: CanvasRenderingContext2D, points: readonly Pos[], color: string, width: number) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.beginPath();
  points.forEach((at, i) => {
    const [x, y] = stage.at(...at);
    if (i) c.lineTo(x, y);
    else c.moveTo(x, y);
  });
  c.stroke();
}

/* ---- the marks ---- */
/** From this scale on turnpoints have times, pixels per unit; legs longer than that can be bent in their middle, px. */
const TIMES_FROM = 0.5;
const LONG = 70;
/** Room for the small mark in the middle of a leg, px. */
const MIDDLE = 9;
/** A line that comes back this close to its start is closed, units. */
const CLOSED = 2;
/** The warning stands this far beside a turnpoint, px. */
const BESIDE = 34;

function turnMark(i: number, flown: Flight | null): Extra {
  const { points, selected } = S.route;
  const time = flown?.times[i];
  const clock = time === undefined ? null : U().clock(hourOf(time));
  const base = { id: `turn-${i}`, at: points[i]!, kind: 'turn', act: `route-pick:${i}`, on: selected === i } as const;
  if (i === 0) return { ...base, art: iconSvg('glide', 17, 2.6), name: 'Start of the route' };
  const isLast = i === points.length - 1;
  return {
    ...base,
    ...(isLast ? { art: iconSvg('flag', 15, 2.8) } : { text: String(i) }),
    ...(clock !== null && S.map.k > TIMES_FROM ? { label: clock } : {}),
    name: `Turnpoint ${i}${clock === null ? '' : `, ${clock}`}`
  };
}
function turnMarks(flown: Flight | null): readonly Extra[] {
  const { points } = S.route;
  const last = points.length - 1;
  const [start, end] = [points[0], points[last]];
  const isClosed = last > 0 && Math.hypot(end![0] - start![0], end![1] - start![1]) < CLOSED;
  return points.slice(0, isClosed ? last : undefined).map((_, i) => turnMark(i, flown));
}
function middleMarks(): readonly Extra[] {
  const { points } = S.route;
  return points.slice(1).flatMap((to, i) => {
    const from = points[i]!;
    if (pixels(from, to) <= LONG) return [];
    const act = `route-bend:${i}`;
    return [
      { id: `middle-${i}`, at: halfway(from, to), kind: 'middle', room: MIDDLE, act, name: 'One more turnpoint' }
    ];
  });
}
/** Where the verdict of the route comes from. */
function worstMark({ worst, reason }: Flight): readonly Extra[] {
  if (!worst || worst.verdict === 'ok') return [];
  const at = worst.middle;
  const under = S.route.points.find(point => pixels(point, at) < BESIDE);
  const shift = under && ([-BESIDE - (at[0] - under[0]) * S.map.k, -(at[1] - under[1]) * S.map.k] as const);
  return [
    {
      id: 'worst',
      at,
      kind: 'note',
      ...(shift ? { shift } : {}),
      art: markSvg(worst.verdict, 24),
      act: 'route-page:legs',
      name: reason ? ROUTE_REASONS[reason].name : 'Not known'
    }
  ];
}

tool('route', {
  tap(at) {
    if (S.page) S.page = null;
    else if (S.route.selected !== null) S.route.selected = null;
    else addPoint(at);
  },
  hold: addPoint,
  picks: true,
  take(mark, at) {
    if (S.route.drawing && !mark) return draw(at);
    const [, kind, number] = /^(turn|middle)-(\d+)$/.exec(mark ?? '') ?? [];
    if (!kind) return null;
    const { points } = S.route;
    const index = Number(number);
    /* the middle of a leg becomes a turnpoint of its own */
    return dragBetween(points.slice(0, kind === 'turn' ? index : index + 1), points.slice(index + 1));
  },
  under(stage, c) {
    const { points } = S.route;
    if (points.length < 2) return;
    const flown = routeNow();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    drawLine(stage, c, points, '#fff', RIM);
    if (!flown) drawLine(stage, c, points, light.plan, WIDTH);
    else for (const { from, to, verdict } of flown.stretches) drawLine(stage, c, [from, to], TONES[verdict], WIDTH);
  },
  marks() {
    const flown = routeNow();
    return [...turnMarks(flown), ...middleMarks(), ...(flown ? worstMark(flown) : [])];
  }
});
