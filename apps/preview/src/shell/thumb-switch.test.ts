// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINGER_MS, pickAt, placeStrip, thumbSwitches } from './thumb-switch';

describe('pickAt', () => {
  it('picks the segment under the finger, clamped to the ends', () => {
    expect([-50, 20, 150, 250, 900].map(x => pickAt(x, 10, 100, 3, 0))).toEqual([0, 0, 1, 2, 2]);
  });

  it('holds the pick until the finger is 8 px past its edge', () => {
    expect(pickAt(117, 10, 100, 3, 0)).toBe(0);
    expect(pickAt(119, 10, 100, 3, 0)).toBe(1);
    expect(pickAt(103, 10, 100, 3, 1)).toBe(1);
    expect(pickAt(101, 10, 100, 3, 1)).toBe(0);
  });
});

describe('placeStrip', () => {
  it('centres the touched segment on the finger when there is room', () => {
    expect(placeStrip(200, 1, 3, 104, 0, 400)).toBe(200 - 3 - 104 - 50.5);
  });

  it('keeps the strip 8 px inside the sheet', () => {
    expect(placeStrip(380, 0, 3, 104, 0, 390)).toBe(390 - 8 - 3 - 312);
    expect(placeStrip(10, 2, 3, 104, 0, 390)).toBe(8);
  });
});

describe('thumbSwitches', () => {
  let bar: HTMLElement, layer: HTMLElement, undo: () => void;
  const clicks: string[] = [], choices: string[] = [];
  let accept = true;

  /** A button at `x` that logs its clicks. */
  const button = (label: string, x: number, attrs: Record<string, string> = {}): HTMLButtonElement => {
    const b = document.createElement('button');
    b.setAttribute('aria-label', label);
    for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
    b.getBoundingClientRect = () => ({ left: x - 15, right: x + 15, top: 500, bottom: 528, width: 30, height: 28, x: x - 15, y: 500 }) as DOMRect;
    b.addEventListener('click', () => clicks.push(label));
    return b;
  };
  /** A pill on the bar's row. */
  const pill = (className: string): HTMLElement => {
    const group = document.createElement('div');
    group.className = className;
    group.getBoundingClientRect = () => ({ left: 0, right: 390, top: 500, bottom: 528, width: 390, height: 28, x: 0, y: 500 }) as DOMRect;
    return group;
  };
  const views = (): HTMLElement => {
    const group = pill('wg-views');
    group.append(
      button('Windgram', 230, { 'data-point-view': 'windgram', 'aria-pressed': 'true' }),
      button('Full height', 250, { class: 'wg-view-btn wg-height' }),
      button('Sounding', 260, { 'data-point-view': 'sounding', 'aria-pressed': 'false' }),
      button('Meteogram', 290, { 'data-point-view': 'meteogram', 'aria-pressed': 'false' })
    );
    return group;
  };
  const pointer = (type: string, target: EventTarget, x: number, y = 514, pointerType = 'touch') =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, pointerType, clientX: x, clientY: y }));
  const press = (label: string) => bar.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;

  // Laid-out segments 104 px apart; with an empty sheet rect the strip sits at 8, so columns start at 11:
  // Windgram 11-115, Sounding 115-219, Meteogram 219-323.
  // The strip has no height here, so it spans y 480; a finger at STRIP_Y is up on it, inside the dim band.
  const SOUNDING_X = 160, METEOGRAM_X = 270, STRIP_Y = 450;
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('thumb-seg') ? [...this.parentElement!.children].indexOf(this) * 104 : 0;
    });
    vi.useFakeTimers();
    clicks.length = choices.length = 0;
    accept = true;
    const sheet = document.createElement('section');
    sheet.className = 'sh-place';
    bar = document.createElement('div');
    const windgramBar = document.createElement('div');
    windgramBar.id = 'windgram-bar';
    windgramBar.append(views(), button('Models', 330, { 'data-point-view': 'models', 'aria-pressed': 'false' }));
    const days = pill('day-views');
    days.append(button('1 day', 40, { value: '1d', class: 'day-view', 'aria-pressed': 'false' }), button('3 days', 90, { value: '3d', class: 'day-view', 'aria-pressed': 'true' }));
    bar.append(windgramBar, days);
    layer = document.createElement('div');
    sheet.append(bar, layer);
    document.body.replaceChildren(sheet);
    undo = thumbSwitches(bar, layer, choice => { choices.push(choice); return accept; });
  });
  afterEach(() => { undo(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it('opens a labelled strip on touch and commits a tap on another segment once', () => {
    pointer('pointerdown', press('Sounding'), 260);
    expect([...layer.querySelectorAll('.thumb-seg')].map(s => s.textContent)).toEqual(['Windgram', 'Sounding', 'Meteogram']);
    pointer('pointerup', press('Sounding'), 260);
    expect(choices).toEqual(['sounding']);
    vi.advanceTimersByTime(LINGER_MS);
    expect(layer.childElementCount).toBe(0);
  });

  it('changes nothing on a tap on the current segment', () => {
    pointer('pointerdown', press('Windgram'), 230);
    pointer('pointerup', press('Windgram'), 230);
    expect(choices).toEqual([]);
  });

  it('keeps the touched segment through a rolling thumb, though it sits under another column', () => {
    pointer('pointerdown', press('3 days'), 90);
    pointer('pointermove', document, 80, 500);
    pointer('pointermove', document, 98, 530);
    pointer('pointerup', document, 98, 530);
    expect(choices).toEqual([]);
  });

  it('never lights the far side for a slide below the strip', () => {
    // Windgram's finger sits in Sounding's column; a slide left must not pick Sounding.
    pointer('pointerdown', press('Windgram'), 140);
    pointer('pointermove', document, 120);
    expect(layer.querySelector('[data-hot]')?.textContent).toBe('Windgram');
    pointer('pointerup', document, 120);
    expect(choices).toEqual([]);
  });

  it('picks the segment under the finger once it slides, and commits on lift', () => {
    pointer('pointerdown', press('Windgram'), 230);
    pointer('pointermove', document, METEOGRAM_X);
    pointer('pointerup', document, METEOGRAM_X);
    expect(choices).toEqual(['meteogram']);
  });

  it('commits Windgram on lift and drops the trailing click on Meteogram', () => {
    press('Windgram').setAttribute('aria-pressed', 'false');
    press('Meteogram').setAttribute('aria-pressed', 'true');
    pointer('pointerdown', press('Meteogram'), 290);
    pointer('pointermove', document, 60, STRIP_Y);
    pointer('pointerup', document, 60, STRIP_Y);
    press('Meteogram').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(choices).toEqual(['windgram']);
    expect(clicks).toEqual([]);
  });

  it('leaves the height button a plain tap', () => {
    pointer('pointerdown', press('Full height'), 250);
    expect(layer.childElementCount).toBe(0);
  });

  it('leaves mouse presses to the buttons', () => {
    pointer('pointerdown', press('Sounding'), 260, 514, 'mouse');
    expect(layer.childElementCount).toBe(0);
  });

  it('commits the pressed day under Models, which has no current view', () => {
    press('Models').setAttribute('aria-pressed', 'true');
    pointer('pointerdown', press('3 days'), 90);
    pointer('pointerup', press('3 days'), 90);
    expect(choices).toEqual(['3d']);
  });

  it('uses the stable day value even when the label changes, and leaves focus and later clicks alone', () => {
    const next = press('1 day');
    press('Windgram').focus();
    pointer('pointerdown', next, 40);
    next.setAttribute('aria-label', 'One day');
    pointer('pointerup', next, 40);
    expect(choices).toEqual(['1d']);
    expect(document.activeElement).toBe(press('Windgram'));
    expect(clicks).toEqual([]);
    const other = button('Next action', 400);
    document.body.appendChild(other);
    other.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    press('Sounding').click();
    pointer('pointerdown', press('Windgram'), 230, 514, 'mouse');
    press('Windgram').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(clicks).toEqual(['Next action', 'Sounding', 'Windgram']);
  });

  it('keeps the accepted highlight when the chart refuses a selection', () => {
    accept = false;
    pointer('pointerdown', press('Sounding'), 260);
    pointer('pointerup', press('Sounding'), 260);
    expect(choices).toEqual(['sounding']);
    expect(layer.querySelector('[data-current]')?.textContent).toBe('Windgram');
    expect(clicks).toEqual([]);
  });

  it('never commits a disabled segment', () => {
    (press('Sounding') as HTMLButtonElement).disabled = true;
    pointer('pointerdown', press('Windgram'), 230);
    pointer('pointermove', document, SOUNDING_X, STRIP_Y);
    expect(layer.querySelector('[data-hot]')?.hasAttribute('data-disabled')).toBe(true);
    pointer('pointerup', document, SOUNDING_X, STRIP_Y);
    expect(choices).toEqual([]);
  });

  it('dims on a pull away from the strip, and a lift there changes nothing', () => {
    pointer('pointerdown', press('Windgram'), 230);
    pointer('pointermove', document, SOUNDING_X, 200);
    expect(layer.querySelector('.thumb-strip')?.hasAttribute('data-dim')).toBe(true);
    pointer('pointerup', document, SOUNDING_X, 200);
    expect([choices, layer.childElementCount]).toEqual([[], 0]);
  });

  it('changes nothing on pointercancel or resize', () => {
    pointer('pointerdown', press('Windgram'), 230);
    pointer('pointermove', document, SOUNDING_X, STRIP_Y);
    pointer('pointercancel', document, SOUNDING_X);
    pointer('pointerdown', press('Windgram'), 230);
    window.dispatchEvent(new Event('resize'));
    pointer('pointerup', document, SOUNDING_X, STRIP_Y);
    expect([choices, layer.childElementCount]).toEqual([[], 0]);
  });

  it('commits through the owner when the bar is rebuilt mid-gesture', () => {
    pointer('pointerdown', press('Windgram'), 230);
    pointer('pointermove', document, SOUNDING_X, STRIP_Y);
    bar.querySelector('.wg-views')!.replaceWith(views());
    pointer('pointerup', document, SOUNDING_X, STRIP_Y);
    expect(choices).toEqual(['sounding']);
    expect(press('Sounding').isConnected).toBe(true);
  });
});
