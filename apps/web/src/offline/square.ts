/** The square on the map around a new area: its size, its drawing and its commands. */
import { fitsSide, sideOf, valueOf, type AreaStatus, type Reading, type Weight } from '@av/feed';
import { edges, type Stage } from '@av/map';
import { squareAround, type Box } from '@av/pilot';
import { clamp } from '@av/air/math';
import { clockNow, closeAll, dayLabel, dayOf, define, feed, isOnline, openPage, openPane, S } from '@av/state';
import { drawn } from '@av/tokens';
import { mapStage } from '../map/MapView.tsx';
import { townNear } from '../map/near.ts';
import { tool } from '../map/tools.ts';

/** Side of the square, px: least, greatest, initial, and one step. */
const MIN = 130;
const MAX = 350;
const FIRST = 250;
const STEP = 30;
/** Free space beside the square, px. */
const RIM = 20;

const extentNow = (): { readonly box: Box } => {
  const { x, y, k } = S.map;
  return { box: squareAround([x, y], S.areaSize / k / 2) };
};
/** The nearest town to the centre of the map, or else the day. */
function nameNow(): string {
  const { x, y } = S.map;
  return townNear([x, y]) ?? dayLabel(dayOf(clockNow().now)).long;
}
/** The frame now: its size, why it cannot download, or what already covers it. */
export interface FrameNow {
  readonly weight: Reading<Weight>;
  /** The longer side, km, past the longest that downloads. */
  readonly tooLong: number | null;
  readonly covered: AreaStatus | null;
  readonly isOffline: boolean;
  readonly canKeep: boolean;
}
export function frameNow(): FrameNow | null {
  const areas = valueOf(feed().areas());
  if (!areas) return null;
  const extent = extentNow();
  const weight = areas.weigh(extent);
  const tooLong = fitsSide(extent) ? null : Math.ceil(sideOf(extent)!);
  const covered = areas.covering(extent);
  const isFull = weight.state === 'ready' && !weight.value.fits;
  const isOffline = !isOnline();
  return {
    weight,
    tooLong,
    covered,
    isOffline,
    canKeep: !isOffline && tooLong === null && !isFull && covered === null
  };
}

/** Length of the strong corners, px. */
const ARM = 24;
function drawFrame(stage: Stage, c: CanvasRenderingContext2D): void {
  const [w, h] = edges(stage.size);
  const side = S.areaSize;
  const [x0, y0] = [(w - side) / 2, (h - side) / 2];
  const [x1, y1] = [x0 + side, y0 + side];
  const { color, corner, veil, width } = drawn.frame;
  c.fillStyle = veil;
  c.fillRect(0, 0, w, y0);
  c.fillRect(0, y1, w, h - y1);
  c.fillRect(0, y0, x0, side);
  c.fillRect(x1, y0, x0, side);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.strokeRect(x0, y0, side, side);
  c.lineWidth = corner;
  c.lineCap = 'square';
  for (const [x, inwards] of [
    [x0, ARM],
    [x1, -ARM]
  ] as const)
    for (const [y, down] of [
      [y0, ARM],
      [y1, -ARM]
    ] as const) {
      c.beginPath();
      c.moveTo(x + inwards, y);
      c.lineTo(x, y);
      c.lineTo(x, y + down);
      c.stroke();
    }
}
tool('frame', { tap() {}, over: drawFrame });
define({
  frame() {
    if (!valueOf(feed().areas())) {
      openPage('offline');
      return;
    }
    openPane('frame');
    S.site = null;
    S.areaSize = FIRST;
  },
  'area-size'(by) {
    const max = Math.min(MAX, (mapStage()?.size.w ?? MAX) - RIM);
    S.areaSize = clamp(S.areaSize + Number(by) * STEP, MIN, max);
  },
  'area-keep'() {
    if (!frameNow()?.canKeep) return;
    valueOf(feed().areas())?.keep(nameNow(), extentNow());
    closeAll();
    openPage('offline');
  }
});
