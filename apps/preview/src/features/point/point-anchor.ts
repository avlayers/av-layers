import type { GeoPoint } from '@av/client';
import { isPhoneLayout } from '../../platform/layout';

/** Width of the desktop card. */
const CARD_WIDTH = 350;
/** The gap between the point and the card's tail, the left margin, and the right rail's column. */
const GAP = 18, EDGE = 12, RIGHT_RESERVE = 64;

interface AnchorMap {
  project(lngLat: [number, number]): { x: number; y: number };
  getContainer(): HTMLElement;
}

type CardSide = 'left' | 'right';

/** The side with room for the card at `x`: right first, then left; null when neither has it. */
export function cardRoom(x: number, width: number): CardSide | null {
  if (x + GAP + CARD_WIDTH <= width - RIGHT_RESERVE) return 'right';
  return x - GAP - CARD_WIDTH >= EDGE ? 'left' : null;
}

/** The rightmost `x` whose card still fits on the right. */
export const lastRightFit = (width: number): number => width - RIGHT_RESERVE - GAP - CARD_WIDTH;

/** Where the card sits beside the point: its box and the tail's height inside it; null while the point is off screen. */
export function cardPlacement(point: { x: number; y: number }, side: CardSide, view: { width: number; height: number; top: number; bottom: number }, cardHeight: number) {
  if (point.x < 0 || point.y < 0 || point.x > view.width || point.y > view.height) return null;
  const left = side === 'right' ? point.x + GAP : point.x - GAP - CARD_WIDTH;
  const top = Math.max(view.top, Math.min(point.y - cardHeight / 2, view.bottom - cardHeight));
  return { left: Math.round(left), top: Math.round(top), tail: Math.round(Math.max(18, Math.min(cardHeight - 18, point.y - top))) };
}

/**
 * Keeps the desktop point card beside its point while the map moves: the side is chosen once when
 * the card opens, and the card hides while the point is off screen. On a phone the card docks above the
 * controls and this does nothing.
 */
export function createPointAnchor(map: AnchorMap, card: () => HTMLElement | null, root: ParentNode) {
  let point: GeoPoint | null = null, side: CardSide | null = null;
  const sync = (): void => {
    const node = card();
    if (!node) return;
    if (!point || isPhoneLayout(node.ownerDocument?.defaultView)) {
      node.style.removeProperty('--card-at'); node.removeAttribute('data-side'); node.removeAttribute('data-offscreen');
      return;
    }
    const container = map.getContainer(), width = container.clientWidth, height = container.clientHeight;
    const projected = map.project([point.lon, point.lat]);
    side ??= cardRoom(projected.x, width) ?? 'right';
    const topbar = root.querySelector<HTMLElement>('#topbar'), dock = root.querySelector<HTMLElement>('#map-dock');
    const top = (topbar ? topbar.getBoundingClientRect().bottom - container.getBoundingClientRect().top : 0) + 8;
    const bottom = (dock ? dock.getBoundingClientRect().top - container.getBoundingClientRect().top : height) - 8;
    const place = cardPlacement(projected, side, { width, height, top, bottom }, node.offsetHeight || 106);
    node.dataset.side = side;
    if (!place) { node.dataset.offscreen = ''; return; }
    node.removeAttribute('data-offscreen');
    node.style.setProperty('--card-at', `translate(${place.left}px, ${place.top}px)`);
    node.style.setProperty('--tail-y', `${place.tail}px`);
  };
  return {
    show(next: GeoPoint) { point = next; side = null; sync(); },
    sync,
    clear() { point = null; side = null; sync(); }
  };
}
