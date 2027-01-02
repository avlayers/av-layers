/** The name or the explanation of what is under a finger that is held, or under the mouse. */
import { describe, expect, it } from 'vitest';
import { blank, type Reading } from '@av/feed';
import { HOLD_MS } from '@av/map';
import { S, scrubAxis } from '@av/state/testing';
import { changed, DESKTOP, find, go, NOON, open, pass, PHONE, resize, settle, textOf, use } from './app.ts';
import { fillScreen, finger, pointer } from './hand.ts';

fillScreen();
const isTipShown = (): boolean => document.querySelector('.tip:not([hidden])') !== null;
const MOUSE = { pointerType: 'mouse' };

describe('a name', () => {
  it('is shown by a long press without opening anything', async () => {
    await open();
    const act = finger(find('[data-act=route]')).down(20, 300);
    await pass(1.2 * HOLD_MS);
    expect(isTipShown()).toBe(true);
    act.up();
    expect(S.pane).toBeNull();
  });
  it.each([
    ['.days', PHONE, 820, 'Friday 14: No-go all day'],
    ['.hours', PHONE, 780, '09:00 No-go, In cloud'],
    ['.weekline-days', DESKTOP, 100, 'Friday 14: No-go all day'],
    ['.weekline-days', DESKTOP, 500, '14:00 No-go, Wind over limit. Thermals 1.0 m/s']
  ])(
    'of a day or an hour is shown while a finger is held on it, and nothing changes: %s',
    async (bar, screen, y, words) => {
      resize(screen);
      await open('open:elfer');
      const hand = finger(find(bar)).down(80, y);
      await pass(1.2 * HOLD_MS);
      const said = document.querySelector('.tip')!.textContent;
      hand.up();
      await settle();
      expect([said, S.t]).toEqual([words, NOON]);
      /* a tap is for the day or the hour */
      finger(find(bar)).down(80, y).up();
      await settle();
      expect(S.t).not.toBe(NOON);
    }
  );
  it('of a sign is shown by a tap, which runs no command around it', async () => {
    await open('open:elfer');
    S.t = 8;
    await settle();
    const sign = find('.head [data-act] .sign');
    finger(sign).down(24, 320).up();
    expect([isTipShown(), document.querySelector('.tip')!.textContent]).toEqual([true, sign.dataset['hold']]);
    expect([S.pane, S.page]).toEqual(['launch', null]);
    await pass(5000);
    expect(isTipShown()).toBe(false);
  });
  it('on the sounding is of what is at that height, and the height of the values stays', async () => {
    await open('open:elfer', 'page:sounding');
    const hand = finger(find('[data-slide^=column]')).down(200, 500);
    await pass(1.2 * HOLD_MS);
    hand.up();
    expect(S.probe).toBeNull();
    finger(find('[data-slide^=column]')).down(200, 500).up();
    expect(S.probe).not.toBeNull();
  });
  it('of a sign in the picture of the hour is shown by a tap on it, and a tap beside it opens the day', async () => {
    await open('open:elfer');
    const tapOn = (el: Element): void => finger(el).down(90, 400).up();
    tapOn(find('.sky [data-part=wind]'));
    expect([isTipShown(), S.page]).toEqual([true, null]);
    await pass(5000);
    // A click retargeted to the common ancestor of a chip and the paint has no command.
    tapOn(find('.sky svg'));
    expect(S.page).toBeNull();
    tapOn(find('.sky g[role=button]'));
    expect([isTipShown(), S.page]).toEqual([false, 'windgram']);
    await pass(1000);
  });
  it.each([
    ['.hours', 780],
    ['.days', 820]
  ])('stays, and nothing is dragged, if the finger slips after it has come: %s', async (bar, y) => {
    await open('open:elfer');
    const hand = finger(find(bar)).down(80, y);
    await pass(1.2 * HOLD_MS);
    hand.to(94, y).to(100, y - 30);
    await settle();
    expect([isTipShown(), S.t]).toEqual([true, NOON]);
    hand.up();
  });
  it.each([
    ['.hours', PHONE, 780, 'hour'],
    ['.days', PHONE, 820, 'day'],
    ['.weekline-days', DESKTOP, 100, 'day'],
    ['.weekline-days', DESKTOP, 500, 'hour']
  ])('gives way to a slow horizontal drag on %s', async (bar, screen, y, axis) => {
    resize(screen);
    await open('open:elfer');
    const el = find(bar);
    const hand = finger(el).down(80, y).to(85, y);
    await pass(1.2 * HOLD_MS);
    expect(isTipShown()).toBe(true);
    hand.to(110, y);
    await settle();
    expect([isTipShown(), scrubAxis()]).toEqual([false, axis]);
    expect(S.t).not.toBe(NOON);
    pointer(el, 'pointercancel', 110, y);
    await settle();
    expect([scrubAxis(), S.t]).toEqual([null, NOON]);
  });
  it('of a slider without explanations is its own, and the hold sets nothing', async () => {
    await open();
    S.map.wind = true;
    await settle();
    const { height } = S.map;
    const hand = finger(find('[data-slide=height]')).down(20, 300);
    await pass(1.2 * HOLD_MS);
    hand.to(100, 300).up();
    expect([document.querySelector('.tip')!.textContent, S.map.height]).toEqual(['Wind altitude', height]);
  });
  it('of an hour without a signal is that of its day', async () => {
    const off = (): Reading<never> => blank('offline');
    use(changed({ week: off, hoursAt: off, launchHours: off }));
    await open('open:elfer');
    const hand = finger(find('.hours')).down(80, 780);
    await pass(1.2 * HOLD_MS);
    hand.up();
    const hour = document.querySelector('.tip')!.textContent;
    expect([hour, find('.hours').getAttribute('aria-valuetext')]).toEqual([
      '09:00 No signal',
      'Thursday 13, 13:00, No signal'
    ]);
  });
  it('of a sign goes with it', async () => {
    await open('open:elfer');
    finger(find('.head [data-hold]')).down(24, 320).up();
    const wasShown = isTipShown();
    await go('close');
    expect([wasShown, isTipShown()]).toEqual([true, false]);
  });
  it('in the windgram is of the hour under the finger, whichever hour is open', async () => {
    const textAt = async (x: number, openHour: number): Promise<string> => {
      await open('open:elfer', 'page:windgram');
      S.t = openHour;
      await settle();
      const hand = finger(find('.sky')).down(x, 545);
      await pass(1.2 * HOLD_MS);
      const text = document.querySelector('.tip')!.textContent;
      hand.up();
      return text;
    };
    const text = await textAt(230, 10);
    expect(text).toMatch(/^Thermals \d/);
    expect(await textAt(230, 14)).toBe(text);
    expect(await textAt(330, 14)).not.toBe(text);
  });
  it('with the mouse is only that of a sign or a drawing, and not where it was pressed', async () => {
    const restOn = async (el: Element, ms = 2 * HOLD_MS, y = 545): Promise<string | null> => {
      pointer(el, 'pointerover', 230, y, MOUSE);
      await pass(ms);
      return isTipShown() ? document.querySelector('.tip')!.textContent : null;
    };
    await open('open:elfer', 'page:windgram');
    expect(await restOn(find('[data-act="show:share"]'))).toBe('Share');
    expect(await restOn(find('.days > [role=tab]'), 4 * HOLD_MS)).toMatch(/^Monday 17: /);
    expect(await restOn(find('[aria-label="Map"]'))).toBeNull();
    const sky = find('.sky');
    expect([await restOn(sky, 1.5 * HOLD_MS), await restOn(sky, 4 * HOLD_MS)]).toEqual([
      null,
      expect.stringMatching(/^Thermals/)
    ]);
    pointer(sky, 'pointerdown', 230, 545, MOUSE);
    pointer(sky, 'pointerup', 230, 545, MOUSE);
    expect([await restOn(sky, 4 * HOLD_MS, 575), await restOn(find('[data-act="show:share"]'))]).toEqual([null, null]);
    expect(await restOn(find('[data-act="show:share"]'), 2 * HOLD_MS, 80)).toBe('Share');
    expect(await restOn(sky, 4 * HOLD_MS)).toMatch(/^Thermals/);
  });
  it('is shown while the mouse rests on a button, which then clicks however long it is down', async () => {
    await open();
    const layers = find('[data-act=layers]');
    pointer(layers, 'pointerover', 20, 20, MOUSE);
    await pass(2 * HOLD_MS);
    expect([isTipShown(), document.querySelector('.tip')?.textContent]).toEqual([true, 'Layers']);
    pointer(layers, 'pointerdown', 20, 20, MOUSE);
    expect(isTipShown()).toBe(false);
    await pass(1.2 * HOLD_MS);
    pointer(layers, 'pointerup', 20, 20, MOUSE);
    layers.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(S.isPicking).toBe(true);
  });
});

it('has the values of a chart at the mouse, with the hour, until it leaves', async () => {
  for (const [page, chart] of [
    ['windgram', '.sky'],
    ['sounding', '[data-slide^=column]']
  ] as const) {
    await open('open:elfer', `page:${page}`);
    const { t, probe } = S;
    const valuesAfter = async (type: string, x: number, y: number, init = MOUSE): Promise<string> => {
      pointer(find(chart), type, x, y, init);
      await settle();
      return textOf(`[data-section=${page}] .values > div`)!;
    };
    const atCursor = await valuesAfter('pointermove', 300, 300, { pointerType: 'touch' });
    const there = await valuesAfter('pointermove', 300, 300);
    expect(there, page).toMatch(/^\d\d:00 ?\d{4} m/);
    expect(await valuesAfter('pointermove', 300, 500), page).not.toBe(there);
    expect([await valuesAfter('pointerleave', 300, 500), S.t, S.probe], page).toEqual([atCursor, t, probe]);
  }
});
