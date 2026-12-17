// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createVisibleBounds } from './visible-bounds';

const measure = Element.prototype.getBoundingClientRect;
afterEach(() => { vi.unstubAllGlobals(); Element.prototype.getBoundingClientRect = measure; document.body.replaceChildren(); });

/** A map under a top bar and above a bottom stack, with layout readings counted and a resize observer fired by hand. */
function world() {
  const root = document.createElement('div'), container = document.createElement('div');
  const boxes = new Map<Element, { top: number; height: number }>([[container, { top: 0, height: 800 }]]);
  const add = (id: string, box: { top: number; height: number }) => { const node = document.createElement('div'); node.id = id; boxes.set(node, box); root.append(node); return node; };
  add('topbar', { top: 0, height: 56 }); add('map-dock', { top: 640, height: 160 });
  root.append(container);
  document.body.append(root);
  Object.defineProperty(container, 'clientWidth', { get: () => 390 });
  let reads = 0;
  Element.prototype.getBoundingClientRect = function (this: Element) { reads++; const box = boxes.get(this)!; return { top: box.top, bottom: box.top + box.height, height: box.height } as DOMRect; };
  const observed: Element[] = [];
  let report = () => {};
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { report = callback; } observe(node: Element) { observed.push(node); } disconnect() { observed.length = 0; } });
  const changed = vi.fn(), bounds = createVisibleBounds(container, root, changed);
  return { root, boxes, bounds, changed, observed, add, report: () => report(), reads: () => reads, node: (id: string) => root.querySelector<HTMLElement>(`#${id}`)! };
}

it('reads layout once, and again only after a watched box changes size', () => {
  const t = world();
  expect(t.bounds.read()).toEqual({ top: 64, bottom: 632, width: 390 });
  const reads = t.reads();
  t.bounds.read(); t.bounds.read();
  expect([t.reads(), t.observed.length]).toEqual([reads, 3]);
  t.boxes.set(t.node('map-dock'), { top: 600, height: 200 });
  t.report();
  expect(t.changed).toHaveBeenCalledTimes(1);
  expect(t.bounds.read().bottom).toBe(592);
  // No box is watched twice: a second watch would report again and drop the reading for good.
  expect(t.observed.length).toBe(3);
});

it('keeps no reading until the bar and the stack are both there to watch', () => {
  const t = world();
  t.node('map-dock').remove();
  expect(t.bounds.read().bottom).toBe(792);
  const late = t.add('map-dock', { top: 500, height: 300 });
  expect(t.bounds.read().bottom).toBe(492);
  expect(t.observed.at(-1)).toBe(late);
});
