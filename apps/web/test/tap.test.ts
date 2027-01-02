/** Tap recognition across local controls, commands and map gestures. */
import { describe, expect, it, vi } from 'vitest';
import { HOLD_MS } from '@av/map';
import { hourOf, S, watch, type SliderName } from '@av/state';
import { slider } from '../src/dom/touch.ts';
import { mapStage } from '../src/map/stage.ts';
import { fillScreen, finger, pointer } from './hand.ts';
import { find, findAll, go, NOON, open, pass, root, settle } from './app.ts';

fillScreen();
/** A second tap after this long is not the second one of a double tap, ms. */
const LATE_MS = 400;

describe('a tap', () => {
  it.each([
    [80, 0, true],
    [80, 0, false],
    [200, 100, true],
    [200, 100, false]
  ] as const)(
    'opens the last completed forecast tap after %i + %i ms, second cancelled: %s',
    async (gap, held, cancelled) => {
      await open();
      const map = find('[data-map]');
      const [expected] = mapStage()!.toWorld(cancelled ? 100 : 300, 260);
      finger(map).down(100, 260).up();
      await pass(gap);
      const next = finger(map).down(300, 260);
      await pass(held);
      if (cancelled) pointer(map, 'pointercancel', 300, 260);
      else next.up();
      await pass(LATE_MS);
      expect(S.site?.at[0]).toBeCloseTo(expected);
    }
  );
  it('zooms on a nearby second tap without opening a forecast', async () => {
    await open();
    const { k } = S.map;
    const map = find('[data-map]');
    finger(map).down(100, 260).up();
    await pass(80);
    finger(map).down(104, 260).up();
    await pass(LATE_MS);
    expect(S.pane).toBeNull();
    expect(S.map.k).toBeGreaterThan(k);
  });
  it('drops both pending forecasts on Share', async () => {
    await open();
    const map = find('[data-map]');
    finger(map).down(100, 260).up();
    await pass(80);
    finger(map).down(300, 260).up();
    await go('show:share');
    await pass(LATE_MS);
    expect([S.full, S.pane]).toEqual(['share', null]);
  });
  it('may move by a few pixels', async () => {
    await open('layer:climb');
    finger(find('.key')).down(80, 700).to(86, 704).up();
    expect(S.isPicking).toBe(true);
  });
  it('is not the click after a drag, also not a late one', async () => {
    await open('open:elfer');
    const acts: string[] = [];
    const off = watch(name => acts.push(name));
    /* a drag on the picture changes the hour, a tap opens the day */
    finger(find('[data-slide=turn] g[role=button]')).down(200, 700).to(230, 700).to(260, 700).up();
    await pass(120);
    find('[data-slide=turn] g[role=button]').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect([hourOf(S.t), acts]).toEqual([NOON + 2, []]);
    finger(find('[data-slide=turn] g[role=button]')).down(200, 700).up();
    off();
    expect(acts).toEqual(['page']);
  });
  it('is not the second one of a double tap on what the first one brought under the finger', async () => {
    /** Taps on an element, and right after it at the same place on what is there then. */
    const twice = async (first: string, second: string, pause = 0): Promise<void> => {
      await pass(LATE_MS);
      finger(find(first)).down(200, 700).up();
      await settle();
      await pass(pause);
      finger(find(second)).down(200, 700).up();
      await settle();
    };
    await open('open:elfer');
    await twice('.head [data-act=step]', '.page-names [data-act="page:meteogram"]');
    expect(S.page).toBe('windgram');
    await open('list:view');
    await twice('[data-act=board]', '.board-row');
    expect(S.pane).toBe('board');
    await open('list:view');
    await twice('[data-act=board]', '.board-row', LATE_MS);
    expect(S.pane).toBe('launch');
    /* the same button counts twice */
    await open();
    await twice('[data-act=board]', '[data-act=board]');
    expect(S.pane).toBeNull();
  });
  it('is not a tap with a second finger on the screen', async () => {
    const heard: string[] = [];
    /* a slider of its own: a real name is defined already */
    slider('probe-test' as SliderName, {
      start: ({ arg }) => heard.push(`${arg} down`),
      move: ({ arg, dx }) => heard.push(`${arg} ${dx}`),
      end: ({ arg }, isTap) => heard.push(`${arg} ${isTap ? 'tap' : 'up'}`)
    });
    await open();
    root.insertAdjacentHTML('beforeend', '<i data-slide="probe-test:a"></i><i data-slide="probe-test:b"></i>');
    const [a, b] = ['a', 'b'].map((arg, i) => finger(find(`[data-slide="probe-test:${arg}"]`), i + 1));
    a!.down(10, 10).to(40, 10);
    b!.down(200, 10);
    a!.to(90, 10).up();
    b!.up();
    for (const probe of findAll('[data-slide^=probe-test]')) probe.remove();
    expect(heard).toEqual(['a down', 'a 30', 'a up', 'b down', 'b tap']);
  });
  it('does not carry a drag into the next button that handles its own pointerdown', async () => {
    await open('show:settings');
    const limit = find('[data-slide="limit:wind"]');
    vi.spyOn(limit, 'clientWidth', 'get').mockReturnValue(360);
    finger(limit).down(20, 120).to(80, 120).up();
    const pin = document.createElement('button');
    const clicked = vi.fn();
    pin.addEventListener('pointerdown', event => event.stopPropagation());
    pin.addEventListener('click', clicked);
    root.append(pin);
    finger(pin).down(220, 350).up();
    pin.remove();
    expect(clicked).toHaveBeenCalledOnce();
  });
  it('does not activate a local Share button on release after its tip', async () => {
    const share = vi.fn(async () => {});
    vi.stubGlobal('navigator', { share });
    await open('open:elfer', 'show:share');
    const send = find('[aria-label="Send link and forecast"]');
    const hold = finger(send).down(100, 240);
    await pass(1.2 * HOLD_MS);
    hold.up();
    expect(share).not.toHaveBeenCalled();
    send.click(); // Keyboard activation has no pointer sequence.
    expect(share).toHaveBeenCalledOnce();
  });
  it('is not the end of a long press on the map, which has brought a pane under the finger', async () => {
    await open();
    const map = finger(find('[data-map]')).down(200, 600);
    await pass(1.2 * HOLD_MS);
    expect(S.pane).toBe('launch');
    map.up();
    const click = (): boolean =>
      find('.sky g[role=button]').dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
      );
    click();
    expect(S.page).toBeNull();
    await pass(LATE_MS);
    pointer(find('.sky g[role=button]'), 'pointerdown', 200, 600);
    pointer(find('.sky g[role=button]'), 'pointerup', 200, 600);
    click();
    expect(S.page).toBe('windgram');
  });
  it('on the map only closes the list of layers, and the glide below it keeps its goal', async () => {
    await open('open:elfer', 'glide', 'tap:195912,129480', 'layers');
    const { goal } = S.glide;
    finger(find('[data-map]')).down(100, 300).up();
    await pass(LATE_MS);
    expect([S.isPicking, S.pane, S.glide.goal]).toEqual([false, 'glide', goal]);
  });
  it('ends the naming of a place, and opens no other one', async () => {
    await open();
    const { x, y } = S.map;
    await go(`here:${x},${y}`, 'save', 'rename');
    const { id } = S.site!;
    expect(S.nameDraft).toEqual({ name: S.site!.name });
    await go(`tap:${x + 60},${y + 60}`);
    expect([S.nameDraft, S.site?.id]).toEqual([null, id]);
  });
});
