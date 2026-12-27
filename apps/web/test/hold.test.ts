/** The name or the explanation of what is under a finger that is held, or under the mouse. */
import { describe, expect, it } from 'vitest';
import { HOLD_MS } from '@av/map';
import { S } from '../src/core/state.ts';
import { find, NOON, open, pass, settle, textOf } from './app.ts';
import { fillScreen, finger, pointer } from './hand.ts';

fillScreen();
const isTipShown = (): boolean => document.querySelector('.tip:not([hidden])') !== null;
const MOUSE = { pointerType: 'mouse' };

describe('a name', () => {
  it('is shown by a long press without opening anything', async () => {
    await open();
    const day = finger(find('.days > [role=tab][aria-selected=true]')).down(20, 820);
    await pass(1.2 * HOLD_MS);
    expect(isTipShown()).toBe(true);
    day.up();
    expect([S.pane, S.t]).toEqual([null, NOON]);
  });
  it('of a sign is shown by a tap, which runs no command around it', async () => {
    await open('open:elfer');
    S.t = 8;
    await settle();
    const sign = find('.head [data-act] .sign');
    sign.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect([isTipShown(), document.querySelector('.tip')!.textContent]).toEqual([true, sign.dataset['hold']]);
    expect([S.pane, S.page]).toEqual(['launch', null]);
    await pass(5000);
    expect(isTipShown()).toBe(false);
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
    expect(await restOn(find('.days > [role=tab]'))).toBeNull();
    expect(await restOn(find('[aria-label="Map"]'))).toBeNull();
    const sky = find('.sky');
    expect([await restOn(sky), await restOn(sky, 4 * HOLD_MS)]).toEqual([null, expect.stringMatching(/^Thermals/)]);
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
