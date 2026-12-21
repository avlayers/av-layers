import type { GeoPoint } from '@av/client';
import { PHONE_MAX_WIDTH, prefersReducedMotion } from '../../platform/layout';
import { lonNear } from '../map/mercator';
import { cardEdges, cardRoom, lastRightFit, type Edges } from './point-anchor';

interface ScreenBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface PointRevealGeometry {
  readonly pointPx: { readonly x: number; readonly y: number };
  readonly viewport: { readonly width: number; readonly height: number };
  readonly cardRect: ScreenBox | null;
  readonly topbarBottomPx?: number;
  readonly bottomClearancePx?: number;
  readonly rightClearancePx?: number;
  /** The desktop card sits beside the point (`point-anchor.ts`) instead of at `cardRect`. */
  readonly anchoredCard?: boolean;
  readonly recenter?: boolean;
  /** The anchored card's side room (`cardEdges`). */
  readonly edges?: Edges;
}

interface PannablePointMap {
  project(lngLat: [number, number]): { x: number; y: number };
  getCenter(): { lng: number };
  easeTo(options: { center: [number, number]; offset: [number, number]; duration?: number }, eventData?: Record<string, unknown>): unknown;
  getContainer(): unknown;
}

const RENDERED_CARD_MIN_HEIGHT = 150;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** The unobscured screen pixel `[x, y]` where the selected Windgram coordinate should rest, or null to stay. */
export function computePointRevealTarget(input: PointRevealGeometry): [number, number] | null {
  const { pointPx, viewport, cardRect } = input;
  if (
    !Number.isFinite(pointPx.x)
    || !Number.isFinite(pointPx.y)
    || viewport.width < 120
    || viewport.height < 120
  ) {
    return null;
  }

  const topbarBottom = input.topbarBottomPx ?? 84;
  const bottomClearance = input.bottomClearancePx ?? 68;
  const rightClearance = input.rightClearancePx ?? 64;
  const rawCardValid = Boolean(cardRect && cardRect.right > cardRect.left && cardRect.bottom > cardRect.top);
  const cardHeight = rawCardValid ? cardRect!.bottom - cardRect!.top : 0;
  const hasRenderedChart = rawCardValid && cardHeight >= RENDERED_CARD_MIN_HEIGHT;

  if (viewport.width <= PHONE_MAX_WIDTH) {
    // Usable map space on mobile is the open window below #topbar and above #point-card.
    // During the initial loading frame before the SVG mounts, #point-card is ~28px tall;
    // estimate its full sheet height so the camera immediately centers above the sheet.
    const usableTop = clamp(topbarBottom + 10, 72, Math.round(viewport.height * 0.32));
    // A short landscape phone leaves a map strip beside the card, between Route and the Clock.
    if (cardRect && cardRect.left >= 96 && cardRect.top < usableTop + 50) {
      const x = Math.round(cardRect.left - 34), y = Math.round((usableTop + viewport.height - bottomClearance) / 2);
      return Math.hypot(pointPx.x - x, pointPx.y - y) < 10 ? null : [x, y];
    }
    const estimatedSheetHeight = Math.min(416, Math.round(Math.min(viewport.height * 0.54, viewport.height - 132)));
    const sheetTop = hasRenderedChart
      ? cardRect!.top
      : Math.max(usableTop + 60, viewport.height - bottomClearance - estimatedSheetHeight);
    const usableBottom = Math.max(usableTop + 44, sheetTop - 12);
    const targetX = Math.round(viewport.width / 2);
    const targetY = Math.round((usableTop + usableBottom) / 2);
    return Math.hypot(Math.round(pointPx.x - targetX), Math.round(pointPx.y - targetY)) < 14 ? null : [targetX, targetY];
  }

  const minX = 48;
  const maxX = Math.max(minX + 60, viewport.width - rightClearance - 16);
  const minY = Math.max(72, topbarBottom + 12);
  const maxY = Math.max(minY + 60, viewport.height - bottomClearance - 16);
  if (input.anchoredCard) {
    // The card opens beside the point; ease only when the point is near an edge or neither side has room for it.
    const x = input.recenter ? viewport.width / 2 : pointPx.x;
    const noRoom = cardRoom(x, viewport.width, input.edges) === null;
    const nearEdge = pointPx.x < minX || pointPx.x > maxX || pointPx.y < minY || pointPx.y > maxY;
    if (!input.recenter && !noRoom && !nearEdge) return null;
    const targetX = noRoom ? Math.max(minX + 16, lastRightFit(viewport.width, input.edges) - 8) : Math.round(clamp(x, minX + 16, maxX - 16));
    const targetY = input.recenter ? Math.round((minY + maxY) / 2) : clamp(pointPx.y, minY + 16, maxY - 16);
    return Math.hypot(Math.round(pointPx.x - targetX), Math.round(pointPx.y - targetY)) < 10 ? null : [targetX, targetY];
  }

  const estimatedCardWidth = Math.min(820, Math.max(240, viewport.width - rightClearance - 24));
  const estimatedCardHeight = Math.min(440, Math.round(Math.min(viewport.height * 0.44, viewport.height - bottomClearance - 82)));
  const estimatedLeft = Math.max(12, Math.round((viewport.width - estimatedCardWidth) / 2));
  const estimatedBottom = viewport.height - bottomClearance - 8;
  const effectiveCard: ScreenBox = hasRenderedChart
    ? cardRect!
    : {
        left: estimatedLeft,
        top: Math.max(minY + 60, estimatedBottom - estimatedCardHeight),
        right: Math.min(viewport.width - 12, estimatedLeft + estimatedCardWidth),
        bottom: estimatedBottom,
      };

  const cardPad = 20;
  const underCard =
    pointPx.x >= effectiveCard.left - cardPad
    && pointPx.x <= effectiveCard.right + cardPad
    && pointPx.y >= effectiveCard.top - cardPad
    && pointPx.y <= effectiveCard.bottom + cardPad;
  const nearEdge = pointPx.x < minX || pointPx.x > maxX || pointPx.y < minY || pointPx.y > maxY;
  if (!underCard && !nearEdge) return null;

  const usableBottom = Math.max(minY + 44, effectiveCard.top - cardPad);
  const targetX = clamp(pointPx.x, minX + 16, maxX - 16);
  const targetY = underCard
    ? Math.round((minY + usableBottom) / 2)
    : clamp(pointPx.y, minY + 16, maxY - 16);

  return Math.hypot(Math.round(pointPx.x - targetX), Math.round(pointPx.y - targetY)) < 10 ? null : [targetX, targetY];
}

function measureElementBox(el: unknown): ScreenBox | null {
  if (!el || typeof (el as Element).getBoundingClientRect !== 'function') return null;
  const rect = (el as Element).getBoundingClientRect();
  if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top) || rect.width <= 0 || rect.height <= 0) return null;
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

/** Smoothly eases the camera so the selected Windgram dot sits in unobscured usable map space. */
export function easePointIntoClearView(map: PannablePointMap, root: ParentNode, point: GeoPoint, recenter = false): boolean {
  const container = map.getContainer() as { clientWidth?: number; clientHeight?: number; getBoundingClientRect?: () => DOMRect } | null;
  const containerBox = measureElementBox(container);
  const width = containerBox ? containerBox.right - containerBox.left : (container?.clientWidth ?? 0);
  const height = containerBox ? containerBox.bottom - containerBox.top : (container?.clientHeight ?? 0);
  if (width <= 0 || height <= 0) return false;

  const originLeft = containerBox?.left ?? 0;
  const originTop = containerBox?.top ?? 0;
  // The card, or the Windgram when it is expanded. A phone's card rides in the bottom stack under the Field dock: the stack is what covers the map.
  const summary = root.querySelector?.('#point-summary') as HTMLElement | null | undefined;
  const collapsed = !!summary && !summary.hidden;
  const docked = width <= PHONE_MAX_WIDTH && (height > 560 || width <= height);
  const cardNode = !collapsed ? root.querySelector?.('#point-card') : docked ? root.querySelector?.('#map-dock') ?? summary : summary;
  const rawCard = cardNode && !(cardNode as HTMLElement).hidden ? measureElementBox(cardNode) : null;
  const cardRect = rawCard
    ? {
        left: rawCard.left - originLeft,
        top: rawCard.top - originTop,
        right: rawCard.right - originLeft,
        bottom: rawCard.bottom - originTop,
      }
    : null;
  const rawTopbar = measureElementBox(root.querySelector?.('#topbar'));
  const topbarBottomPx = rawTopbar ? Math.max(0, rawTopbar.bottom - originTop) : undefined;
  // The route strip or desktop day-wind ribbon, when open, stands over the rest; a wide screen's Field dock keeps its row on the Clock.
  const rawDock = measureElementBox(root.querySelector?.('#route-strip'))
    ?? (width > PHONE_MAX_WIDTH ? measureElementBox(root.querySelector?.('#point-wind-ribbon')) ?? measureElementBox(root.querySelector?.('#field-dock')) : null)
    ?? measureElementBox(root.querySelector?.('#clock-foot'));
  const bottomClearancePx = rawDock ? Math.max(0, height - (rawDock.top - originTop)) : undefined;

  // The world copy under the camera: a point across ±180° otherwise projects a whole world away.
  const lon = lonNear(point.lon, map.getCenter().lng);
  const projected = map.project([lon, point.lat]);
  const target = computePointRevealTarget({
    recenter,
    pointPx: projected,
    viewport: { width, height },
    cardRect,
    topbarBottomPx,
    bottomClearancePx,
    ...(collapsed && width > PHONE_MAX_WIDTH ? { anchoredCard: true, edges: cardEdges(root, { left: originLeft, right: originLeft + width }) } : {}),
  });
  if (!target) return false;

  const ownerDoc = 'defaultView' in root ? root as Document : root.ownerDocument;
  const reducedMotion = prefersReducedMotion(ownerDoc?.defaultView);
  const offset: [number, number] = [target[0] - Math.round(width / 2), target[1] - Math.round(height / 2)];
  map.easeTo({ center: [lon, point.lat], offset, duration: reducedMotion ? 0 : 260 }, { pointCamera: true });
  return true;
}
