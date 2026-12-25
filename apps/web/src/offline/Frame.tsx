/** Selecting an area on the map to save it for offline use. */
import { valueOf, type Extent } from '@av/feed';
import { edges, type Stage } from '@av/map';
import { squareAround } from '@av/pilot';
import { clamp, leastBy } from '@av/sky/math';
import { drawn } from '@av/tokens';
import { Fab, Icon, IconButton } from '@av/ui';
import { clockNow, dayLabel } from '../core/clock.ts';
import { feed } from '../core/feed.ts';
import { openPage, openPane } from '../core/navigation.ts';
import { define } from '../core/run.ts';
import { S } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { mapStage } from '../map/MapView.tsx';
import { tool } from '../map/tools.ts';
import { Head } from '../parts/Head.tsx';
import type { PaneView } from '../parts/panes.ts';
import { sizeText } from './size.ts';

/** Side of the square, px: least, greatest, initial, and one step. */
const LEAST = 130;
const MOST = 350;
const FIRST = 250;
const STEP = 30;
/** Free space beside the square, px. */
const RIM = 20;

const extentNow = (): Extent => {
  const { x, y, k } = S.map;
  return { box: squareAround([x, y], S.areaSize / k / 2) };
};
/** The nearest town to the centre of the map, or else the day. */
function nameNow(): string {
  const { x, y } = S.map;
  const towns = (mapStage()?.land?.names() ?? []).filter(({ rank }) => rank < 3);
  const town = leastBy(towns, ({ at }) => Math.hypot(at[0] - x, at[1] - y));
  return town?.text ?? dayLabel(dayOf(clockNow().now)).long;
}
function Frame() {
  const areas = valueOf(feed().areas());
  return (
    <Head
      tone="plain"
      title={
        <span class="sizer">
          <IconButton act="area-size:-1" icon="minus" label="Smaller" bold />
          <output class="numbers">{areas ? sizeText(areas.weigh(extentNow())) : ''}</output>
          <IconButton act="area-size:1" icon="plus" label="Larger" bold />
        </span>
      }
    >
      <button class="button" data-tone="plan" data-act="area-keep" aria-label="Save this area">
        <Icon id="save" size="lg" />
      </button>
    </Head>
  );
}
export const framePane: PaneView = {
  Body: Frame,
  timeless: true,
  fixed: true,
  hidesLegend: true,
  Low: () => null,
  Top: () => (
    <div class="corner" data-side="left">
      <Fab act="close" icon="close" label="Cancel" />
    </div>
  )
};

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
tool('frame', { tap() {}, hold() {}, picks: true, over: drawFrame });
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
    const most = Math.min(MOST, (mapStage()?.size.w ?? MOST) - RIM);
    S.areaSize = clamp(S.areaSize + Number(by) * STEP, LEAST, most);
  },
  'area-keep'() {
    valueOf(feed().areas())?.keep(nameNow(), extentNow());
    S.pane = null;
    openPage('offline');
  }
});
