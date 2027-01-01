import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { createDismissStack } from '../app/dismiss-stack';
import { attachSheetDrag } from './sheet-drag';

describe('attachSheetDrag', () => {
  let win: Window, doc: Document, sheet: HTMLElement, grip: HTMLElement, scroller: HTMLElement;

  let controller: AbortController, stack: ReturnType<typeof createDismissStack>;
  const fire = (target: EventTarget, type: string, clientY: number, opts: Partial<PointerEvent> = {}) => {
    const event = new win.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: 0, clientY, pointerId: 1, isPrimary: true, button: 0, pointerType: 'touch', ...opts });
    target.dispatchEvent(event as unknown as Event);
  };

  beforeEach(() => {
    win = new Window();
    doc = win.document as unknown as Document;
    controller = new AbortController();
    stack = createDismissStack(doc, controller.signal);
    sheet = doc.createElement('section');
    grip = doc.createElement('button');
    grip.className = 'sh-grip';
    scroller = doc.createElement('div');
    scroller.className = 'sh-body';
    sheet.append(grip, scroller);
    doc.body.append(sheet);
    sheet.setPointerCapture = () => {};
    sheet.releasePointerCapture = () => {};
  });

  afterEach(() => {
    controller.abort();
    win.close();
  });

  it('tracks live 1:1 follow, springs back on short brush, and closes on deep pull', () => {
    const onStep = vi.fn();
    const off = attachSheetDrag(sheet, {
      handleSelector: '.sh-grip',
      canStepUp: () => true,
      canStepDown: () => true,
      requiresDeepPull: () => true,
      deepPullPx: 84,
      onStep
    });
    // Short 30 px brush moves transform live but springs back (no step)
    fire(grip, 'pointerdown', 300);
    fire(grip, 'pointermove', 330);
    expect(sheet.hasAttribute('data-dragging')).toBe(true);
    expect(sheet.style.transform).toContain('translate3d(0,');
    fire(grip, 'pointerup', 330);
    expect(onStep).not.toHaveBeenCalled();
    expect(sheet.hasAttribute('data-dragging')).toBe(false);

    // Deliberate 96 px pull closes
    fire(grip, 'pointerdown', 300);
    fire(grip, 'pointermove', 396);
    fire(grip, 'pointerup', 396);
    expect(onStep).toHaveBeenCalledExactlyOnceWith('down', 1);
    off();
  });

  it('clears data-dragging cleanly on lostpointercapture', () => {
    const onStep = vi.fn();
    const off = attachSheetDrag(sheet, {
      handleSelector: '.sh-grip',
      canStepUp: () => false,
      canStepDown: () => true,
      onStep
    });
    fire(grip, 'pointerdown', 300);
    fire(grip, 'pointermove', 360);
    expect(sheet.hasAttribute('data-dragging')).toBe(true);
    fire(sheet, 'lostpointercapture', 360);
    expect(sheet.hasAttribute('data-dragging')).toBe(false);
    expect(onStep).not.toHaveBeenCalled();
    off();
  });

  it('respects scrollTop > 0 and enabled() === false', () => {
    const onStep = vi.fn();
    const off = attachSheetDrag(sheet, {
      handleSelector: '.sh-grip',
      scrollSelector: '.sh-body',
      canStepUp: () => false,
      canStepDown: () => true,
      onStep
    });
    Object.defineProperty(scroller, 'scrollTop', { value: 40, configurable: true });
    fire(scroller, 'pointerdown', 300);
    fire(scroller, 'pointermove', 420);
    fire(scroller, 'pointerup', 420);
    expect(onStep).not.toHaveBeenCalled();
    off();

    const offDisabled = attachSheetDrag(sheet, {
      handleSelector: '.sh-grip',
      enabled: () => false,
      canStepUp: () => false,
      canStepDown: () => true,
      onStep
    });
    fire(grip, 'pointerdown', 300);
    fire(grip, 'pointermove', 420);
    fire(grip, 'pointerup', 420);
    expect(onStep).not.toHaveBeenCalled();
    offDisabled();
  });

  it('keeps keyboard clicks after dragging and leaves the next click alone after pointer cancellation', () => {
    const pressed = vi.fn();
    grip.addEventListener('click', pressed);
    const off = attachSheetDrag(sheet, {
      handleSelector: '.sh-grip', canStepUp: () => true, canStepDown: () => true, onStep: vi.fn()
    });
    for (const end of ['pointerup', 'pointercancel']) {
      stack.pressOutside(grip);
      fire(grip, 'pointerdown', 320);
      fire(grip, 'pointermove', 236);
      fire(grip, end, 236);
      fire(grip, 'click', 236, { detail: end === 'pointerup' ? 0 : 1 });
    }
    expect(pressed).toHaveBeenCalledTimes(2);
    off();
  });

  it('steps upward on a mouse drag from peek and swallows the trailing synthetic click on the grip button', () => {
    const onStep = vi.fn();
    const onGripClick = vi.fn();
    grip.addEventListener('click', onGripClick);
    const off = attachSheetDrag(sheet, {
      handleSelector: '.sh-grip',
      canStepUp: () => true,
      canStepDown: () => false,
      onStep
    });
    fire(grip, 'pointerdown', 320, { pointerType: 'mouse' });
    fire(grip, 'pointermove', 236, { pointerType: 'mouse' });
    fire(grip, 'pointerup', 236, { pointerType: 'mouse' });
    expect(onStep).toHaveBeenCalledExactlyOnceWith('up', 1);

    const ghostClick = new win.Event('click', { bubbles: true, cancelable: true });
    grip.dispatchEvent(ghostClick as unknown as Event);
    expect(onGripClick).not.toHaveBeenCalled();
    off();
  });
});
