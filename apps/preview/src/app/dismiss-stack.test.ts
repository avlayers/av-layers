import { expect, it, vi } from 'vitest';
import { createDismissStack } from './dismiss-stack';

/** A `<details>` stand-in: a popover when `popover`, holding `inner`. */
function details(popover = true) {
  const summary = { nodeType: 1, focus: vi.fn(), closest: (selector: string) => selector === 'summary' ? summary : null };
  const inner = { nodeType: 1, closest: () => null };
  const node = {
    nodeType: 1, tagName: 'DETAILS', open: false, isConnected: true, summary, inner,
    matches: () => popover,
    contains: (other: unknown) => other === node || other === inner || other === summary,
    querySelector: () => summary
  };
  return node;
}

function setup() {
  const doc = new EventTarget(), controller = new AbortController();
  const stack = createDismissStack(doc as unknown as Document, controller.signal);
  const toggle = (item: ReturnType<typeof details>, open: boolean) => {
    item.open = open;
    const event = new Event('toggle');
    Object.defineProperty(event, 'target', { value: item });
    doc.dispatchEvent(event);
  };
  const click = (target: unknown) => {
    const event = new Event('click', { cancelable: true });
    Object.defineProperty(event, 'target', { value: target });
    const stop = vi.spyOn(event, 'stopPropagation');
    doc.dispatchEvent(event);
    return { swallowed: event.defaultPrevented && stop.mock.calls.length > 0 };
  };
  return { stack, toggle, click };
}

it('closes the most recent popover first, and returns focus to its summary only from inside it', () => {
  const { stack, toggle } = setup();
  const models = details(), more = details(), inline = details(false);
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
  // A press that closes nothing forgets an earlier close.
  toggle(more, true);
  stack.pressOutside(map as never);
  expect(stack.pressOutside(map as never)).toBe(false);
  expect(click(map).swallowed).toBe(false);
});
