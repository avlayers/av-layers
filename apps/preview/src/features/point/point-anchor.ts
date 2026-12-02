import type { GeoPoint } from '@av/client';
import { isPhoneLayout } from '../../platform/layout';

/** Width of the desktop card and the gap between the point and the card's tail. */
export const ANCHORED_CARD_WIDTH = 392;
const GAP = 18, EDGE = 12, RIGHT_RESERVE = 64;

interface AnchorMap {
  project(lngLat: [number, number]): { x: number; y: number };
  getContainer(): HTMLElement;
}

export type CardSide = 'left' | 'right';

/** The side the card opens on: right of the point, or left when the right lacks room and the left has it. */
export function cardSide(x: number, width: number): CardSide {
  if (x + GAP + ANCHORED_CARD_WIDTH <= width - RIGHT_RESERVE) return 'right';
  return x - GAP - ANCHORED_CARD_WIDTH >= EDGE ? 'left' : 'right';
}

/** Where the card sits beside the point: its box and the tail's height inside it; null while the point is off screen. */
export function cardPlacement(point: { x: number; y: number }, side: CardSide, view: { width: number; height: number; top: number; bottom: number }, cardHeight: number) {
  if (point.x < 0 || point.y < 0 || point.x > view.width || point.y > view.height) return null;
  const left = side === 'right' ? point.x + GAP : point.x - GAP - ANCHORED_CARD_WIDTH;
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
      node.style.removeProperty('transform'); node.removeAttribute('data-side'); node.removeAttribute('data-offscreen');
      return;
    }
    const container = map.getContainer(), width = container.clientWidth, height = container.clientHeight;
    const projected = map.project([point.lon, point.lat]);
    side ??= cardSide(projected.x, width);
    const topbar = root.querySelector<HTMLElement>('#topbar'), dock = root.querySelector<HTMLElement>('#map-dock');
    const top = (topbar ? topbar.getBoundingClientRect().bottom - container.getBoundingClientRect().top : 0) + 8;
    const bottom = (dock ? dock.getBoundingClientRect().top - container.getBoundingClientRect().top : height) - 8;
    const place = cardPlacement(projected, side, { width, height, top, bottom }, node.offsetHeight || 170);
    node.dataset.side = side;
    if (!place) { node.dataset.offscreen = 'true'; return; }
    node.removeAttribute('data-offscreen');
    node.style.transform = `translate(${place.left}px, ${place.top}px)`;
    node.style.setProperty('--tail-y', `${place.tail}px`);
  };
  return {
    show(next: GeoPoint) { point = next; side = null; sync(); },
    sync,
    clear() { point = null; side = null; sync(); }
  };
}
