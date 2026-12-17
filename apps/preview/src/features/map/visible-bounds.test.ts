// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createVisibleBounds } from './visible-bounds';

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

/** A map under a top bar and above a bottom stack, with layout readings counted and a resize observer fired by hand. */
function world(phone = false) {
  const root = document.createElement('div'), container = document.createElement('div');
  const boxes = new Map<Element, { top: number; height: number }>([[container, { top: 0, height: 800 }]]);
  for (const [id, box] of [['topbar', { top: 0, height: 56 }], ['map-dock', { top: 640, height: 160 }], ['point-summary', { top: 500, height: 140 }]] as const) {
    const node = document.createElement('div');
    node.id = id;
    boxes.set(node, box);
    root.append(node);
  }
  root.append(container);
  document.body.append(root);
  let reads = 0;
  Element.prototype.getBoundingClientRect = function (this: Element) { reads++; const box = boxes.get(this)!; return { top: box.top, bottom: box.top + box.height, height: box.height, width: 390 } as DOMRect; };
  const observed: Element[] = [];
  let report = () => {};
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { report = callback; } observe(node: Element) { observed.push(node); } disconnect() { observed.length = 0; } });
  vi.stubGlobal('matchMedia', () => ({ matches: phone }));
  const changed = vi.fn(), bounds = createVisibleBounds(container, root, changed);
  return { root, boxes, bounds, changed, observed, report: () => report(), reads: () => reads, node: (id: string) => root.querySelector<HTMLElement>(`#${id}`)! };
}

it('reads layout once, and again only after a watched box changes size', () => {
  const t = world();
  expect(t.bounds.read()).toEqual({ top: 64, bottom: 632, width: 390 });
  const reads = t.reads();
  t.bounds.read(); t.bounds.read();
  expect([t.reads(), t.observed.length]).toEqual([reads, 4]);
  t.boxes.set(t.node('map-dock'), { top: 600, height: 200 });
  t.report();
  expect(t.changed).toHaveBeenCalledTimes(1);
  expect(t.bounds.read().bottom).toBe(592);
  // No box is watched twice: a second watch would report again and drop the reading for good.
  expect(t.observed.length).toBe(4);
});

it('stops above an open card on a phone, and reads again where a rising card comes to rest', () => {
  const t = world(true);
  expect(t.bounds.read().bottom).toBe(492);
  t.node('point-summary').hidden = true;
  t.root.dispatchEvent(new Event('animationend'));
  expect(t.bounds.read().bottom).toBe(632);
  t.bounds.destroy();
  t.root.dispatchEvent(new Event('transitionend'));
  expect(t.changed).toHaveBeenCalledTimes(1);
});
