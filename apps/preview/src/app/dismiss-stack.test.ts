import { expect, it, vi } from 'vitest';
import { createDismissStack } from './dismiss-stack';

/** A `<details>` stand-in: a popover when `popover`, holding `inner`. */
function details(popover = true) {
  const summary = { nodeType: 1, focus: vi.fn(), closest: (selector: string) => selector.split(', ').includes('summary') ? summary : null };
  const inner = { nodeType: 1, closest: () => null };
  const node = {
    nodeType: 1, tagName: 'DETAILS', open: false, isConnected: true, summary, inner, holds: [] as unknown[],
    matches: () => popover,
    contains: (other: unknown): boolean => other === node || other === inner || other === summary || node.holds.includes(other),
    querySelector: () => summary
  };
  return node;
}

function setup(onDepth?: (depth: number) => void) {
  const doc = new EventTarget(), controller = new AbortController();
  const stack = createDismissStack(doc as unknown as Document, controller.signal, onDepth);
  const toggle = (item: ReturnType<typeof details>, open: boolean) => {
    item.open = open;
    const event = new Event('toggle');
    Object.defineProperty(event, 'target', { value: item });
    doc.dispatchEvent(event);
  };
  const click = (target: unknown, detail = 1) => {
    const event = new Event('click', { cancelable: true });
    Object.defineProperty(event, 'detail', { value: detail });
    Object.defineProperty(event, 'target', { value: target });
    const stop = vi.spyOn(event, 'stopPropagation');
    doc.dispatchEvent(event);
    return { swallowed: event.defaultPrevented && stop.mock.calls.length > 0 };
  };
  return { stack, toggle, click };
}

it('distinguishes a thumb switch committing during an outside press from a key after a drag', () => {
  const { stack, toggle, click } = setup();
  const menu = details(), tab = details().inner;
  toggle(menu, true);
  expect(stack.pressOutside(tab as never)).toBe(true);
  // Thumb switches dispatch button.click() on release, before the native click.
  expect(click(tab, 0).swallowed).toBe(true);
  stack.suppressNextClick();
  expect(click(tab, 0).swallowed).toBe(false);
  expect(click(tab).swallowed).toBe(true);
  stack.suppressNextClick();
  stack.pressOutside(tab as never);
  expect(click(tab).swallowed).toBe(false);
});

it('closes the most recent popover first, and returns focus to its summary only from inside it', () => {
  const { stack, toggle } = setup();
  const models = details(), more = details(), inline = details(false);
  models.holds.push(more);
  toggle(models, true); toggle(more, true); toggle(inline, true);
  expect(stack.open).toEqual([models, more]);
  expect(stack.closeTop(more.inner as never)).toBe(true);
  expect(more.open).toBe(false);
  expect(more.summary.focus).toHaveBeenCalled();
  expect(stack.closeTop(null as never)).toBe(true);
  expect(models.summary.focus).not.toHaveBeenCalled();
  expect(stack.closeTop(null as never)).toBe(false);
  expect(inline.open).toBe(true);
});

it('closes the top popover on a press outside it and swallows that press\'s click, but not a click inside or on a summary', () => {
  const { stack, toggle, click } = setup();
  const more = details(), other = details(), map = { nodeType: 1, closest: () => null };
  toggle(more, true);
  expect(stack.pressOutside(more.inner as never)).toBe(false);
  expect(click(more.inner).swallowed).toBe(false);
  expect(stack.pressOutside(map as never)).toBe(true);
  expect(more.open).toBe(false);
  expect(click(map).swallowed).toBe(true);
  // Only once.
  expect(click(map).swallowed).toBe(false);
  toggle(more, true);
  expect(stack.pressOutside(other.summary as never)).toBe(true);
  expect(click(other.summary).swallowed).toBe(false);
  // A sheet's button opens its sheet with the same press that closed the popover.
  const opener = { nodeType: 1, closest: (selector: string) => selector.includes('[aria-haspopup="dialog"]') ? opener : null };
  toggle(more, true);
  expect(stack.pressOutside(opener as never)).toBe(true);
  expect(click(opener).swallowed).toBe(false);
  // The click let through spends the close: the next click is its own.
  expect(click(map).swallowed).toBe(false);
  // After a sheet (modal) closes, its press does nothing else, a sheet's button included.
  const sheet = { nodeType: 1, contains: () => false };
  stack.register(sheet as never, () => {}, true);
  expect(stack.pressOutside(opener as never)).toBe(false);
  expect(click(opener).swallowed).toBe(true);
  // A press that closes nothing forgets an earlier close.
  toggle(more, true);
  stack.pressOutside(map as never);
  expect(stack.pressOutside(map as never)).toBe(false);
  expect(click(map).swallowed).toBe(false);
});

it('closes the open popovers outside one that opens', () => {
  const { stack, toggle } = setup();
  const models = details(), key = details(), inner = details();
  key.holds.push(inner);
  toggle(models, true); toggle(key, true);
  expect(models.open).toBe(false);
  toggle(inner, true);
  expect(stack.open).toEqual([key, inner]);
});

it('stacks registered layers: Escape closes the top one, a press outside closes each it misses and lets the click through', () => {
  const { stack, toggle, click } = setup();
  const more = details(), card = { nodeType: 1, contains: (other: unknown) => other === card }, map = { nodeType: 1, closest: () => null };
  const close = vi.fn();
  toggle(more, true);
  const off = stack.register(card as never, close);
  expect(stack.closeTop(null)).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  expect(more.open).toBe(true);
  stack.register(card as never, close);
  expect(stack.pressOutside(card as never)).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  expect(more.open).toBe(false);
  off();
  const unseen = vi.fn();
  stack.register(card as never, unseen);
  expect(stack.pressOutside(map as never)).toBe(false);
  expect(unseen).toHaveBeenCalledOnce();
  expect(click(map).swallowed).toBe(false);
});

it('closes the popover holding a clicked [data-dismiss] control', () => {
  const { toggle, click } = setup();
  const models = details(), choice = { nodeType: 1, closest: (selector: string) => selector === '[data-dismiss]' ? { closest: () => models } : null };
  toggle(models, true);
  click(choice);
  expect(models.open).toBe(false);
});


it('swallows the click of the press that closes a modal layer, so a tap off a sheet does nothing to the map', () => {
  const { stack, click } = setup();
  const sheet = { nodeType: 1, contains: () => false }, map = { nodeType: 1, closest: () => null };
  const close = vi.fn();
  stack.register(sheet as never, close, true);
  expect(stack.pressOutside(map as never)).toBe(false);
  expect(close).toHaveBeenCalledOnce();
  expect(click(map).swallowed).toBe(true);
  expect(click(map).swallowed).toBe(false);
});

it('reports the number of open layers once it settles', async () => {
  const depths: number[] = [];
  const { stack, toggle } = setup(depth => depths.push(depth));
  const settled = () => new Promise<void>(queueMicrotask);
  const models = details(), sheet = { nodeType: 1, contains: () => false }, map = { nodeType: 1, closest: () => null };
  const off = stack.register(sheet as never, () => {}, true);
  await settled();
  toggle(models, true);
  await settled();
  expect(depths).toEqual([1, 2]);
  // A press that closes the sheet and the popover reports once.
  stack.pressOutside(map as never);
  off();
  await settled();
  expect(depths).toEqual([1, 2, 0]);
  // A layer that re-registers within one render reports nothing.
  const again = stack.register(sheet as never, () => {}, true);
  await settled();
  again();
  stack.register(sheet as never, () => {}, true);
  await settled();
  expect(depths).toEqual([1, 2, 0, 1]);
  toggle(models, true);
  await settled();
  toggle(models, false);
  await settled();
  expect(depths).toEqual([1, 2, 0, 1, 2, 1]);
  expect(stack.depth).toBe(1);
});
