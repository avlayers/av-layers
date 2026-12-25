/** The route on the map: its line in the colours of its verdicts, turnpoints to drag, and drawing by hand. */
import type { MapDrag, Stage } from '@av/map';
import { reasonText, simplified, type Flight, type Pos } from '@av/pilot';
import { drawn } from '@av/tokens';
import { iconSvg, markSvg } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { tool, type Extra } from '../map/tools.ts';
import { addPoint, halfway, pull, remember, settle } from './commands.ts';
import { routeNow } from './flight.ts';

/** Distance on the screen, px. */
const pixels = (a: Pos, b: Pos): number => Math.hypot(a[0] - b[0], a[1] - b[1]) * S.map.k;

/* ---- drags that change the line ---- */
/** Of a line drawn by hand: least distance of two points, and smaller bumps are straightened, px. */
const APART = 6;
const BUMP = 14;
/** A drag that changes the line. The route is worked out at its end. */
function drag(lineTo: (at: Pos) => readonly Pos[], done: () => readonly Pos[]): MapDrag {
  return {
    move(to) {
      if (!S.route.isDragged) remember();
      S.route.isDragged = true;
      pull(lineTo(to));
      render();
    },
    end() {
      if (!S.route.isDragged) return;
      S.route.isDragged = false;
      settle(done());
      render();
    }
  };
}
/** Draws a new line by hand. */
function draw(from: Pos): MapDrag {
  const line: Pos[] = [from];
  return drag(
    to => {
      if (pixels(line.at(-1)!, to) > APART) line.push(to);
      return [...line];
    },
    () => {
      S.route.drawing = false;
      return simplified(line, BUMP / S.map.k);
    }
  );
}
/** Moves a turnpoint between two parts of the line. */
const dragBetween = (before: readonly Pos[], after: readonly Pos[]): MapDrag =>
  drag(
    to => [...before, to, ...after],
    () => S.route.points
  );

/* ---- the line ---- */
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
/** Turnpoints have times from this scale on, px per unit. Legs longer than this have a handle in the middle, px. */
const TIMES_FROM = 0.5;
const LONG = 70;
/** Half the size of that handle, px. */
const MIDDLE = 9;
/** A route that ends this close to its start is closed, units. */
const CLOSED = 2;
/** Distance of the warning from a turnpoint, px. */
const BESIDE = 34;

function turnMark(i: number, flown: Flight | null): Extra {
  const { points, selected } = S.route;
  const time = flown?.times[i];
  const clock = time === undefined ? null : format().clock(hourOf(time));
  const base = { id: `turn-${i}`, at: points[i]!, kind: 'turn', act: `route-pick:${i}`, on: selected === i } as const;
  if (i === 0) return { ...base, art: iconSvg('glide', 'sm'), name: 'Start of the route' };
  const isLast = i === points.length - 1;
  return {
    ...base,
    ...(isLast ? { art: iconSvg('flag', 'xs') } : { text: String(i) }),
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
    return [{ id: `middle-${i}`, at: halfway(from, to), kind: 'middle', room: MIDDLE, act, name: 'Add a turnpoint' }];
  });
}
/** At the stretch that decides the verdict. */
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
      art: markSvg(worst.verdict),
      act: 'route-page:legs',
      name: reasonText({ reason })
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
    /* the handle in the middle of a leg becomes a new turnpoint */
    return dragBetween(points.slice(0, kind === 'turn' ? index : index + 1), points.slice(index + 1));
  },
  under(stage, c) {
    const { points } = S.route;
    if (points.length < 2) return;
    const flown = routeNow();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    const { width, haloWidth } = drawn.route;
    drawLine(stage, c, points, drawn.halo, haloWidth);
    if (!flown) drawLine(stage, c, points, drawn.verdict.ok, width);
    else
      for (const { from, to, verdict } of flown.stretches)
        drawLine(stage, c, [from, to], drawn.verdict[verdict], width);
  },
  marks() {
    const flown = routeNow();
    return [...turnMarks(flown), ...middleMarks(), ...(flown ? worstMark(flown) : [])];
  }
});
