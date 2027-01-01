/** The route on the map: its line in the colours of its verdicts, turnpoints to drag, and drawing by hand. */
import { valueOf } from '@av/feed';
import { trace, type MapDrag, type Stage } from '@av/map';
import { between, isRoughAt, passingAt, simplified, wayReason, xNear, type Pos } from '@av/pilot';
import { faiOverlay } from '@av/pilot/fai';
import { cancelRouteDrag, format, isWide, placeText, render, representative, S, sameView, selectTurn } from '@av/state';
import { drawn } from '@av/tokens';
import { FAI_DASHES, faiPalette } from '@av/tokens/fai';
import { iconSvg, markSvg } from '@av/ui';
import { nameAround } from '../map/near.ts';
import { dragWing, wingMark } from '../map/ride.ts';
import { tool, type Extra } from '../map/tools.ts';
import { runsOf } from '../paint/runs.ts';
import { addPlace, addPoint, fromLaunch, pull, settle, snapped } from './commands.ts';
import { hasSelection, inViewRoute, xcSpot } from './selection.ts';
import { isSurfaceDark } from '../paint/look.ts';
import { selectedPlace, reasonAt, roughText, routeNow, timeAt, turnTime, wingNow } from './flight.ts';
import { ride } from './wing.ts';
import { paneIcons } from '@av/tokens/pane-icons';

/** Distance on the screen, px. */
const pixels = (a: Pos, b: Pos): number => Math.hypot(a[0] - b[0], a[1] - b[1]) * S.map.k;

/* ---- drags that change the line ---- */
/** Of a line drawn by hand: least distance of two points, and smaller bumps are straightened, px. */
const APART = 6;
const BUMP = 14;
/** A drag that changes the line, as one step for undo. */
function drag(lineTo: (at: Pos) => readonly Pos[], done: () => readonly Pos[]): MapDrag {
  const { route } = S;
  let points = route.points;
  const current = sameView();
  const ownsLine = () => S.route === route && route.points === points;
  return {
    move(to) {
      if (!current() || !ownsLine()) return;
      pull(lineTo(to));
      points = route.points;
      render();
    },
    end() {
      if (!ownsLine() || !route.beforeDrag) return;
      if (current()) settle(done());
      else cancelRouteDrag();
      render();
    },
    cancel() {
      if (!ownsLine()) return;
      cancelRouteDrag();
      render();
    }
  };
}
/* ---- the line ---- */
function traceNear(stage: Stage, c: CanvasRenderingContext2D, points: readonly Pos[]): void {
  const dx = xNear(points[0]![0], stage.view.x) - points[0]![0];
  c.beginPath();
  trace(
    c,
    points.map(([x, y]) => stage.at(x + dx, y))
  );
}
function drawLine(
  stage: Stage,
  c: CanvasRenderingContext2D,
  points: readonly Pos[],
  color: string,
  width: number,
  dash: readonly number[] = []
) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.setLineDash(dash as number[]);
  traceNear(stage, c, points);
  c.stroke();
}

/* ---- the marks ---- */
/** Turnpoints on the way have times from this scale on, px per unit. None has one if the wing with its own time is this close, px. */
const TIMES_FROM = 0.5;
const AT_WING = 48;
/** Legs longer than this have a handle in the middle, px. */
const LONG = 70;
/** Half the size of that handle, px. */
const MIDDLE = 9;
/** A route that ends this close to its start is closed, units. */
const CLOSED = 2;
/** Distance of the warning from a turnpoint, px. */
const BESIDE = 34;

const xcStartMark = (): readonly Extra[] => {
  const spot = valueOf(xcSpot());
  const at: Pos = spot?.at ?? [S.map.x, S.map.y];
  const name = spot?.name;
  return [
    {
      id: 'xc-start',
      at,
      kind: 'turn',
      act: `tap:${placeText(at)}`,
      on: false,
      art: iconSvg('glide', 'sm'),
      ...(name && (!S.map.launches || spot.id !== representative()?.id) && { label: name }),
      name: `${name || nameAround(at)}, start`
    }
  ];
};

tool('route', {
  tap(at) {
    if (S.page === 'xc' && !S.route.given) {
      addPoint(at, true);
      return;
    }
    const hasLine = S.route.points.length > 1;
    /* on a phone a page covers a part of the map, and a tap beside it only closes it; without a line the head asks for the tap */
    if (S.page && hasLine && !isWide()) S.page = null;
    else if (hasSelection()) selectTurn(null);
    else {
      if (!hasLine) S.page = null;
      addPoint(at, !hasLine && !inViewRoute());
    }
  },
  offer: { icon: 'route', label: 'Add turnpoint', take: addPlace },
  time: () => selectedPlace()?.t ?? null,
  /* while a route is laid the map stays where the pilot has put it */
  keeps() {
    if (S.page === 'xc' && !inViewRoute()) return [];
    return S.page ? S.route.points : S.route.points.slice(-1);
  },
  take(mark, at) {
    if (S.full || S.relief) return null;
    if (S.route.drawing) {
      const line: Pos[] = [at];
      return drag(
        to => {
          if (pixels(line.at(-1)!, to) > APART) line.push(to);
          return line;
        },
        () => {
          S.route.drawing = false;
          return fromLaunch(simplified(line, BUMP / S.map.k));
        }
      );
    }
    if (mark === 'wing') return dragWing(S.route.points, ride);
    const [, kind, number] = /^(turn|middle)-(\d+)$/.exec(mark ?? '') ?? [];
    if (!kind) return null;
    const { points } = S.route;
    const index = Number(number);
    const before = points.slice(0, kind === 'turn' ? index : index + 1);
    const after = points.slice(index + 1);
    /* the handle in the middle of a leg becomes a new turnpoint */
    return drag(
      to => [...before, to, ...after],
      () => {
        const moved = S.route.points[before.length];
        return moved ? [...before, snapped(moved), ...after] : S.route.points;
      }
    );
  },
  under(stage) {
    const { points } = S.route;
    if (points.length <= 1) return;
    const c = stage.sheet('lines');
    c.lineCap = 'round';
    c.lineJoin = 'round';
    const [, , , rings] = faiOverlay(points);
    if (rings.length) {
      const [halo, ...p] = faiPalette(isSurfaceDark());
      c.save();
      rings.forEach((ring, i) => {
        if (!ring?.length) return;
        const col = p[Math.min(i, 3)]!;
        traceNear(stage, c, ring);
        c.closePath();
        if (i < 4) {
          c.fillStyle = i < 3 ? col + p[4] : p[5]!;
          c.fill();
        }
        c.setLineDash(FAI_DASHES[i]! as readonly number[] as number[]);
        c.strokeStyle = halo;
        c.lineWidth = i > 3 ? 3.8 : 3.6;
        c.stroke();
        c.strokeStyle = i < 3 ? `${col}d9` : col;
        c.lineWidth = i > 3 ? 1.8 : 1.6;
        c.stroke();
      });
      c.restore();
    }
    const { width, haloWidth, dash } = drawn.route;
    const flown = routeNow();
    drawLine(stage, c, points, drawn.halo, haloWidth);
    if (!flown) drawLine(stage, c, points, drawn.verdict.unknown, width);
    else {
      const { stretches } = flown;
      for (const { from, to, first } of runsOf(stretches, one => `${one.verdict}${one.soft}`)) {
        const line = [first.from, ...stretches.slice(from, to + 1).map(one => one.to)];
        drawLine(stage, c, line, drawn.verdict[first.verdict], width, first.soft ? dash : []);
      }
    }
    c.setLineDash([]);
  },
  marks() {
    const flown = routeNow();
    const { points, selected } = S.route;
    const { clock } = format();
    const wing = wingNow();
    const last = points.length - 1;
    const isClosed = last > 0 && pixels(points[last]!, points[0]!) < CLOSED * S.map.k;
    const turns: readonly Extra[] =
      S.page === 'xc' && !inViewRoute()
        ? xcStartMark()
        : points.slice(0, isClosed ? last : undefined).map((at, i) => {
            const base = {
              id: `turn-${i}`,
              at,
              kind: 'turn',
              act: last ? (`route-pick:${i}` as const) : null,
              on: selected === i
            } as const;
            if (!i) return { ...base, art: iconSvg('glide', 'sm'), name: 'Start' };
            const time = flown ? turnTime(flown, i) : null;
            const rough = time !== null && flown!.rough[i]!;
            const clockTime = time === null ? '' : clock(time);
            const t = roughText(clockTime, rough);
            const isLast = i === last;
            return {
              ...base,
              ...(isLast ? { art: iconSvg(paneIcons.flag, 'xs') } : { text: String(i) }),
              ...(t && (!wing || pixels(wing.at, at) > AT_WING) && (isLast || S.map.k > TIMES_FROM) && { label: t }),
              name: `Turnpoint ${i}${clockTime ? `, ${roughText(clockTime, rough, true)}` : ''}`
            };
          });
    const mids = points.slice(1).flatMap((to, i) =>
      pixels(points[i]!, to) <= LONG
        ? []
        : [
            {
              id: `middle-${i}`,
              at: between(points[i]!, to, 0.5),
              kind: 'middle',
              room: MIDDLE,
              act: `route-bend:${i}`,
              name: 'Add turnpoint'
            } as const
          ]
    );
    const worst = flown?.worst;
    let bad: readonly Extra[] = [];
    if (worst && worst.verdict !== 'ok') {
      const metres = reasonAt(flown!, worst);
      const { at } = passingAt(flown, metres);
      const under = points.find(point => pixels(point, at) < BESIDE);
      const shift = under && ([-BESIDE - (at[0] - under[0]) * S.map.k, -(at[1] - under[1]) * S.map.k] as const);
      bad = [
        {
          id: 'worst',
          at,
          kind: 'note',
          ...(shift && { shift }),
          art: markSvg(worst.verdict, 'md', { soft: worst.soft }),
          act: `route-at:${Math.round(metres)}`,
          name: wayReason(worst)
        }
      ];
    }
    const wt = flown && S.route.along !== null ? timeAt(flown, S.route.along) : null;
    const wRough = wt !== null && isRoughAt(flown!, S.route.along!);
    const wClock = wt === null ? '–' : clock(wt);
    const wMark = wing
      ? [
          wingMark(
            { at: wing.at, label: roughText(wClock, wRough), act: 'route-pick:' },
            roughText(wClock, wRough, true)
          )
        ]
      : [];
    return [...turns, ...mids, ...bad, ...wMark];
  }
});
