// The cursor's crosshair, Top-of-Lift ring and point, and anti-clobber sky-pocket placement for its floating callout.

import { clamp, svgNumber as fmt } from './windgram-format.ts';
import { setSvgNumbers } from './windgram-svg-dom.ts';

export type CalloutHorizontalSide = 'left' | 'right';

interface CalloutPlacementInput {
  readonly measure?: { top: number; bottom: number } | null;
  readonly cursorX: number;
  readonly cursorY: number;
  readonly width: number;
  readonly height: number;
  readonly bounds: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
  /** Optional convective dome ceiling Y per visible hour (smaller Y = higher in sky). */
  readonly ceilingSamples?: readonly { readonly x: number; readonly ceilingY: number | null }[];
  readonly preferredSide?: CalloutHorizontalSide;
  /** True during touch interaction so the floating card stays clear above the user's finger. */
  readonly touchMode?: boolean;
}

interface CalloutPlacementResult {
  readonly x: number;
  readonly y: number;
  readonly side: CalloutHorizontalSide;
}

/**
 * Places the floating hover callout inside `bounds` while minimizing occlusion of:
 * 1) The active cursor crosshair bullseye `(cursorX, cursorY)` (plus thumb pad in `touchMode`)
 * 2) The active convective thermal dome (`y >= ceilingY`)
 * 3) Rapid side-flipping during smooth horizontal scrubbing (`preferredSide` hysteresis)
 */
export function placeWindgramCallout(input: CalloutPlacementInput): CalloutPlacementResult {
  const pad = 4;
  const { cursorX, cursorY, width, height, bounds, ceilingSamples, preferredSide = 'right', touchMode = false } = input;
  const minX = bounds.left + pad;
  const maxX = Math.max(minX, bounds.right - width - pad);
  const minY = bounds.top + pad;
  const maxY = Math.max(minY, bounds.bottom - height - pad);

  const hGap = touchMode ? 22 : 14;
  const rightNearX = clamp(cursorX + hGap, minX, maxX);
  const leftNearX = clamp(cursorX - hGap - width, minX, maxX);
  const farRightX = maxX;
  const farLeftX = minX;

  const skyTopY = minY;
  const aboveCursorY = clamp(cursorY - height - (touchMode ? 28 : 12), minY, maxY);
  const belowCursorY = clamp(cursorY + (touchMode ? 48 : 14), minY, maxY);

  const rawCandidates: Array<{ x: number; y: number; side: CalloutHorizontalSide }> = [
    { x: rightNearX, y: skyTopY, side: 'right' },
    { x: leftNearX, y: skyTopY, side: 'left' },
    { x: rightNearX, y: aboveCursorY, side: 'right' },
    { x: leftNearX, y: aboveCursorY, side: 'left' },
    { x: farRightX, y: skyTopY, side: 'right' },
    { x: farLeftX, y: skyTopY, side: 'left' },
    { x: rightNearX, y: belowCursorY, side: 'right' },
    { x: leftNearX, y: belowCursorY, side: 'left' },
    { x: farRightX, y: belowCursorY, side: 'right' },
    { x: farLeftX, y: belowCursorY, side: 'left' },
    { x: farRightX, y: maxY, side: 'right' },
    { x: farLeftX, y: maxY, side: 'left' },
  ];

  const clearanceX = touchMode ? 24 : 10;
  const clearanceYAbove = touchMode ? 20 : 10;
  const clearanceYBelow = touchMode ? 44 : 10;
  const skyWeight = touchMode ? 1.55 : 0.65;
  let best = rawCandidates[0]!;
  let bestCost = Infinity;

  for (const cand of rawCandidates) {
    let cost = 0;

    // 1) Strong penalty if candidate box covers or crowds the cursor bullseye or thumb pad
    const overlapsCursorX = cursorX >= cand.x - clearanceX && cursorX <= cand.x + width + clearanceX;
    const overlapsCursorY = cursorY >= cand.y - clearanceYBelow && cursorY <= cand.y + height + clearanceYAbove;
    if (overlapsCursorX && overlapsCursorY) {
      const dx = Math.min(cursorX - (cand.x - clearanceX), cand.x + width + clearanceX - cursorX);
      const dy = Math.min(cursorY - (cand.y - clearanceYBelow), cand.y + height + clearanceYAbove - cursorY);
      cost += 12_000 + Math.min(dx, dy) * 200;
    }

    // 2) Penalty if vertical cursor line cuts straight through the middle of the callout box
    if (cursorX > cand.x + 2 && cursorX < cand.x + width - 2) {
      cost += 2_400;
    }

    // A narrow screen may force both choices across the cursor. Leave the opposite bracket visible.
    const span = input.measure;
    if (span && cand.y < span.bottom && cand.y + height > span.top &&
      (cand.side === 'left' ? cand.x + width > cursorX + 8 : cand.x < cursorX - 8)) cost += 1800;

    // 3) Convective dome clobber penalty: keep the red/orange thermal core & TOL curve uncovered
    if (ceilingSamples && ceilingSamples.length > 0) {
      let domeIntrusion = 0;
      let sampleCount = 0;
      const boxBottom = cand.y + height;
      for (const s of ceilingSamples) {
        if (s.x < cand.x - 6 || s.x > cand.x + width + 6) continue;
        sampleCount += 1;
        if (s.ceilingY !== null && boxBottom > s.ceilingY - 4) {
          const intrusion = Math.min(height, boxBottom - (s.ceilingY - 4));
          domeIntrusion += intrusion;
        }
      }
      if (sampleCount > 0) {
        cost += (domeIntrusion / sampleCount) * 18;
      }
    }

    // 4) Float in the calm upper sky to keep surface barbs and touch zone unobstructed
    cost += (cand.y - minY) * skyWeight;

    // 5) Mild proximity preference so eye travel across wide charts stays short
    const boxCenterX = cand.x + width / 2;
    cost += Math.abs(boxCenterX - cursorX) * 0.28;

    // 6) Hysteresis bonus to prevent side-flipping on tiny pointer jitter
    if (cand.side === preferredSide) {
      cost -= 22;
    }

    if (cost < bestCost) {
      bestCost = cost;
      best = cand;
    }
  }

  return best;
}

/** The cursor's pieces in `svg`, as the Windgram and the route section draw them. */
export function cursorParts(svg: ParentNode | null) {
  const q = <T extends Element>(name: string) => svg?.querySelector<T>(`[data-${name}]`) ?? null;
  return {
    group: q<SVGGElement>('windgram-cursor'), tolRing: q<SVGCircleElement>('cursor-tol-ring'),
    verticals: [q<SVGLineElement>('cursor-vertical-halo'), q<SVGLineElement>('cursor-vertical')],
    horizontals: [q<SVGLineElement>('cursor-horizontal-halo'), q<SVGLineElement>('cursor-horizontal')],
    points: [q<SVGCircleElement>('cursor-point-halo'), q<SVGCircleElement>('cursor-point')],
    callout: q<SVGGElement>('cursor-readout'), back: q<SVGRectElement>('cursor-back'),
  };
}

interface CursorPaint extends Pick<CalloutPlacementInput, 'bounds' | 'measure' | 'ceilingSamples' | 'preferredSide' | 'touchMode'> {
  readonly x: number;
  readonly y: number;
  /** The crosshair's reach: `top` to `bottom` and `left` to `right`. */
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  /** The Top-of-Lift ring's y, or null to hide it. */
  readonly tolY: number | null;
  /** Paints within the visible chart bounds, in unscaled tile units. */
  readonly paintCallout: (maxHeight: number, maxWidth: number) => { readonly width: number; readonly height: number };
}

/** Paints the cursor at (`x`, `y`) and places its callout inside `bounds`, smaller on a narrow chart; returns the side it took. */
export function paintCursor(parts: ReturnType<typeof cursorParts>, at: CursorPaint): CalloutHorizontalSide {
  const { x, y, bounds } = at;
  for (const line of parts.verticals) setSvgNumbers(line, { x1: x, x2: x, y1: at.top, y2: at.bottom });
  for (const line of parts.horizontals) setSvgNumbers(line, { x1: at.left, x2: at.right, y1: y, y2: y });
  for (const point of parts.points) setSvgNumbers(point, { cx: x, cy: y });
  if (at.tolY !== null) setSvgNumbers(parts.tolRing, { cx: x, cy: at.tolY });
  parts.tolRing?.setAttribute('visibility', at.tolY === null ? 'hidden' : 'visible');
  parts.group?.setAttribute('visibility', 'visible');
  const padding = 4, span = Math.max(0, bounds.right - bounds.left), scale = span > 0 && span < 336 ? 0.9 : 1;
  const available = Math.max(0, span - padding * 2);
  const painted = at.paintCallout((bounds.bottom - bounds.top - padding * 2) / scale, available / scale);
  const width = Math.min(painted.width * scale, available);
  if (width / scale < painted.width) setSvgNumbers(parts.back, { width: width / scale });
  const placed = placeWindgramCallout({ ...at, cursorX: x, cursorY: y, width, height: painted.height * scale });
  parts.callout?.setAttribute('transform', `translate(${fmt(placed.x)} ${fmt(placed.y)})${scale === 1 ? '' : ` scale(${scale})`}`);
  return placed.side;
}
