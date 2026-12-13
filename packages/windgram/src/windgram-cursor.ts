// Crosshair, Top-of-Lift ring, and floating callout placement for the active inspection.

import { tile2x2Renderer } from './windgram-callout-tile.ts';
import { cursorParts, paintCursor, type CalloutHorizontalSide } from './windgram-callout-placement.ts';
import { panelContainingHour } from './windgram-panels.ts';
import type { WindgramReading } from './scene-types.ts';
import { heightToY } from './windgram-vertical.ts';
import type { ScreenGeometry } from './windgram-screen-geometry.ts';
import type { WindgramView } from './windgram-view.ts';
import { airspaceRows, pointZonesAt } from './windgram-airspace.ts';

interface CursorPaint {
  readonly hourIndex: number;
  readonly x: number;
  readonly heightM: number;
  readonly tolM: number | null;
  readonly useTol: boolean;
  readonly aglText: string;
  readonly mslText: string;
  readonly compactTime: string;
  readonly reading: WindgramReading;
  readonly touchActive: boolean;
  readonly readGeometry: () => ScreenGeometry | null;
}

/** `showRows` puts the airspace rows' markup under the tile (windgram-dom.ts owns that HTML sink). */
export function createCursorPainter(svg: SVGSVGElement | null, view: WindgramView, showRows?: (markup: string) => void) {
  const parts = cursorParts(svg);
  const boundCallout = tile2x2Renderer.bind(svg);
  const zones = new Map<number, ReturnType<typeof pointZonesAt>>();
  /** The airspace the readout names in the hour at `hourIndex`. */
  const zonesAt = (hourIndex: number) => {
    let found = zones.get(hourIndex);
    if (!found) zones.set(hourIndex, found = view.airspace?.length ? pointZonesAt(view, view.airspace, view.sourceHours[hourIndex]) : []);
    return found;
  };

  // Precompute convective dome ceiling Y samples once per scene for O(1) anti-clobber callout placement.
  const ceilingSamples = view.hours.map((h, i) => {
    const z = h.usableLiftTopM ?? view.sourceHours[i]?.nativeUsableLiftTopM ?? view.sourceHours[i]?.thermalTopM ?? null;
    return {
      x: h.x,
      ceilingY: z !== null && z >= view.floorM && z <= view.topM ? heightToY(view, z) : null,
    };
  });
  let preferredSide: CalloutHorizontalSide = 'right';

  const hideFloatingCursor = () => {
    parts.group?.setAttribute('visibility', 'hidden');
    parts.tolRing?.setAttribute('visibility', 'hidden');
  };

  const paint = ({ hourIndex, x, heightM, tolM, useTol, aglText, mslText, compactTime, reading, touchActive, readGeometry }: CursorPaint) => {
    const panel = panelContainingHour(view.dayPanels, hourIndex);
    let visibleLeft = view.left, visibleRight = view.left + view.plotWidth;
    let visibleTop = view.top, visibleBottom = view.bottom;
    const geo = readGeometry();
    if (geo) {
      const topLeft = new DOMPoint(Math.max(0, geo.bounds.left), Math.max(0, geo.bounds.top)).matrixTransform(geo.inverse);
      const bottomRight = new DOMPoint(
        Math.min(geo.vw, geo.bounds.right),
        Math.min(geo.vh, geo.bounds.bottom),
      ).matrixTransform(geo.inverse);
      visibleLeft = Math.max(visibleLeft, topLeft.x);
      visibleRight = Math.min(visibleRight, bottomRight.x);
      visibleTop = Math.max(visibleTop, topLeft.y);
      visibleBottom = Math.min(visibleBottom, bottomRight.y);
    }
    preferredSide = paintCursor(parts, {
      x, y: heightToY(view, heightM), top: view.top, bottom: view.bottom,
      left: panel ? panel.left : view.left, right: panel ? panel.left + panel.width : view.left + view.plotWidth,
      tolY: !useTol && tolM !== null ? heightToY(view, tolM) : null,
      paintCallout: maxHeight => {
        const size = boundCallout.paint({ aglText, mslText, useTol, telemetry: { compactTime }, reading, unitSystem: view.unitSystem });
        const rows = airspaceRows(zonesAt(hourIndex), size.height, size.width, maxHeight - size.height);
        showRows?.(rows.markup);
        return { width: size.width, height: size.height + rows.height };
      },
      bounds: { left: visibleLeft, top: visibleTop, right: visibleRight, bottom: visibleBottom },
      ceilingSamples, preferredSide, touchMode: touchActive,
    });
  };

  return { hide: hideFloatingCursor, paint, zonesAt };
}
