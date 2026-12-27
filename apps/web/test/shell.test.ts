/** The keyboard, the back button, panes over panes, messages, and parts that fail. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { blank } from '@av/feed';
import { endScrub, scrubTo, shownT, startScrub } from '../src/core/clockwork.ts';
import { onBeat } from '../src/core/frames.ts';
import { watch } from '../src/core/run.ts';
import { inPane } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { KEYS } from '../src/pages/more/Keys.tsx';
import { stops } from '../src/parts/pane/stops.ts';
import { SCREENS } from './screens.ts';
import {
  changed,
  feed,
  find,
  findAll,
  go,
  has,
  nameOf,
  namesOf,
  open,
  pass,
  press,
  resize,
  settle,
  tap,
  textOf,
  textsOf,
  undefinedCommands,
  use
} from './app.ts';

const focus = (query: string): void => find(query).focus();
const focused = (): Element | null => document.activeElement;

describe('the focus', () => {
  it('stays on a full page, and returns to its opener', async () => {
    await open('open:elfer');
    focus('[data-act="show:share"]');
    await press('?');
    expect(focused()).toBe(find('.page > [data-scroll]'));
    const beside = [...find('.app').children].filter(el => !el.matches('.page,[role=status]')) as HTMLElement[];
    expect(beside.map(({ inert }) => inert)).not.toContain(false);
    await go('show:settings');
    expect(find('.page').contains(focused())).toBe(true);
    await go('shut', 'shut');
    expect(focused()).toBe(find('[data-act="show:share"]'));
    expect(beside.map(({ inert }) => inert)).not.toContain(true);
  });
  it('moves into a new pane or page, and returns to its opener with Escape', async () => {
    for (const opens of ['layers', 'board', 'show:search']) {
      await open();
      focus(`[data-act="${opens}"]`);
      await go(opens);
      expect(focused()!.closest('[data-pane-page], .page'), opens).not.toBeNull();
      await press('Escape');
      expect(focused(), opens).toBe(find(`[data-act="${opens}"]`));
    }
    /* the button of this pane is gone while it is open */
    await open('open:elfer');
    focus('[data-act="glide"]');
    await go('glide');
    expect(focused()).toBe(find('.head'));
  });
  it('stays on a slider while keys move it', async () => {
    const seen = (): string => JSON.stringify([S.map, S.wing, S.glide, S.zone, S.guide, S.t]);
    for (const name of ['map', 'glide', 'layers', 'zone', 'guide topic']) {
      await open(...SCREENS[name]!, 'over:wind');
      const part = has('.page') ? '.page ' : '';
      const slides = findAll(`${part}[role=slider][tabindex="0"]`).map(
        ({ dataset }) => `[data-slide="${dataset['slide']}"]`
      );
      expect(slides.length, name).toBeGreaterThan(0);
      for (const slide of slides) {
        focus(slide);
        const before = seen();
        await press('ArrowUp');
        await press('ArrowUp');
        await press('ArrowDown');
        expect([seen() !== before, focused() === find(slide)], `${name} ${slide}`).toEqual([true, true]);
      }
    }
  });
  it('stays on a launch of the map and of a list while the time changes their order', async () => {
    const LISTS = [
      { acts: [], query: '.map-marks > button', id: 'mark' },
      { acts: ['list:view', 'board'], query: '.board-row', id: 'act' }
    ] as const;
    for (const { acts, query, id } of LISTS) {
      await open(...acts);
      const order = (): readonly (string | undefined)[] => findAll(query).map(({ dataset }) => dataset[id]);
      const first = order();
      const own = `${query}[data-${id}="${first[2]}"]`;
      focus(own);
      for (let n = 1; n <= 4 && has(own); n++) {
        await press('PageDown');
        expect(focused(), `${query} on day ${n}`).toBe(find(own));
      }
      expect(order()).not.toEqual(first);
    }
  });
  it('skips what a pane covers, and reaches airspace', async () => {
    const isOut = (): readonly boolean[] => ['.map', '.corner'].map(query => find(query).inert);
    await open('open:elfer', 'page:windgram');
    expect(isOut()).toEqual([false, false]);
    await go('step');
    expect([S.tall, ...isOut()]).toEqual([true, true, true]);
    await open('open:seegrube');
    expect(find('.page-names').inert).toBe(true);
    await tap('button[data-act^="zone:"]');
    expect(S.pane).toBe('zone');
  });
});

it('a page is scrolled as it was left when the one opened from it closes', async () => {
  const list = (): HTMLElement => find('.page > [data-scroll]');
  await open('show:settings');
  list().scrollTop = 300;
  await go('show:sources');
  expect(list().scrollTop).toBe(0);
  await go('shut');
  expect(list().scrollTop).toBe(300);
  await go('shut', 'show:settings');
  expect(list().scrollTop).toBe(0);
});

it('every forecast model has its source on the page of the sources', async () => {
  await open('show:sources');
  const sources = findAll('a.line b').map(({ firstChild }) => firstChild!.textContent!);
  const { models } = JSON.parse(readFileSync('packages/contracts/config/models.json', 'utf8')) as {
    readonly models: readonly { readonly attribution: string }[];
  };
  const isNamed = (text: string): boolean => sources.some(name => text.includes(name));
  expect(models.map(({ attribution }) => attribution).filter(text => !isNamed(text))).toEqual([]);
});

describe('a key', () => {
  /** Keys in the list, and as events of the browser. */
  const NAMES: Readonly<Record<string, string>> = {
    ...{ '←': 'ArrowLeft', '→': 'ArrowRight', '↑': 'ArrowUp', '↓': 'ArrowDown', '−': '-' },
    ...{ PgUp: 'PageUp', PgDn: 'PageDown', Space: ' ', Esc: 'Escape', Enter: 'Enter' }
  };
  const pressListed = (name: string): Promise<KeyboardEvent> => {
    const key = name.replace(/^(Shift|Ctrl) /, '');
    const held = { shiftKey: name.startsWith('Shift '), ctrlKey: name.startsWith('Ctrl ') };
    return press(NAMES[key] ?? key.toLowerCase(), held);
  };
  it('does something if it is in the list of shortcuts', async () => {
    const seen = (): string => JSON.stringify([S.map, S.t, S.theme, S.model, S.tall]);
    /* undo needs a change to a route */
    for (const key of KEYS.flatMap(({ keys }) => keys).filter(name => name !== 'Ctrl Z')) {
      await open('open:elfer');
      /* a button with the focus handles Enter and Space itself */
      (focused() as HTMLElement | null)?.blur();
      const heard = vi.fn();
      const off = watch(heard);
      const before = seen();
      const { defaultPrevented } = await pressListed(key);
      off();
      expect([defaultPrevented, heard.mock.calls.length > 0 || seen() !== before], key).toEqual([true, true]);
      dispatchEvent(new Event('blur'));
    }
  });
  it('that is held repeats a step, and runs any other command once', async () => {
    await open();
    const { t } = S;
    for (const repeat of [false, true, true]) await press('ArrowRight', { repeat });
    expect(S.t).toBe(t + 3);
    for (const repeat of [false, true, true]) await press('l', { repeat });
    expect(S.isPicking).toBe(true);
  });
  it('is left to a page for scrolling, and to a text field', async () => {
    await open('show:guide');
    const { t } = S;
    const KEPT = ['PageDown', 'ArrowDown', 'ArrowRight', ' ', 'Enter', 'g'];
    const taken = [];
    for (const key of KEPT) if ((await press(key)).defaultPrevented) taken.push(key);
    expect([taken, S.t, S.pane]).toEqual([[], t, null]);
    await open();
    await press('/');
    expect(focused()).toBe(find('[data-type=search]'));
    expect([(await press('b')).defaultPrevented, S.pane]).toEqual([false, null]);
  });
  it('has its position on other keyboard layouts, and works on a drawing like a button', async () => {
    await open();
    await press('п', { code: 'KeyG' });
    expect(S.pane).toBe('glide');
    await open('open:elfer');
    focus('.sky');
    await press('Enter');
    expect(S.page).toBe('windgram');
  });
  it('hides the layer until it is released, or until the window loses the focus', async () => {
    await open('layer:climb');
    for (const end of [
      () => document.body.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true })),
      () => dispatchEvent(new Event('blur'))
    ]) {
      await press(' ');
      expect(S.map.hidesLayer).toBe(true);
      end();
      expect(S.map.hidesLayer).toBe(false);
    }
  });
  it('moves the map, opens the place in the middle, and adds that to a route', async () => {
    await open();
    /* close enough that the edge of the land does not hold the map */
    S.map.k = 4;
    await settle();
    const { x, y } = S.map;
    await press('ArrowRight', { shiftKey: true });
    await press('ArrowDown', { shiftKey: true });
    expect([S.map.x - x, S.map.y - y]).toEqual([30, 30]);
    await press('f');
    expect(S.pane).toBe('launch');
    await go('close', 'route');
    await press('f');
    expect([S.pane, S.route.points.length]).toEqual(['route', 1]);
  });
  it('takes back a change of the route, but not below a page', async () => {
    await open('route', 'tap:195900,128900', 'tap:195960,128840', 'show:share');
    await pressListed('Ctrl Z');
    expect(S.route.points).toHaveLength(2);
    await go('shut');
    await pressListed('Ctrl Z');
    expect(S.route.points).toHaveLength(1);
  });
  it('switches to satellite pictures, and back to the last map style', async () => {
    await open();
    for (const theme of ['chart', 'slate'] as const) {
      S.theme = theme;
      const styles = [];
      for (let i = 0; i < 2; i++) {
        await press('e');
        styles.push(S.theme);
      }
      expect(styles).toEqual(['sat', theme]);
    }
  });
});

describe('the search', () => {
  const type = async (text: string): Promise<void> => {
    const field = find<HTMLInputElement>('input[data-type=search]');
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  it('opens the first result or a typed position with Enter', async () => {
    await open('show:search');
    await type('Seegrube');
    await press('Enter');
    expect([S.full, S.site?.id]).toEqual([null, 'seegrube']);
    await open('show:search');
    await type('47.1, 11.32');
    await press('Enter');
    expect([S.full, S.site?.lat.toFixed(1)]).toEqual([null, '47.1']);
  });
  it('has the focus again when its text is cleared', async () => {
    await open('show:search');
    await type('zzzz');
    focus('.empty [data-act="search:"]');
    await tap('.empty [data-act="search:"]');
    expect([S.query, focused()]).toEqual(['', find('input[data-type=search]')]);
  });
  it('says why it finds nothing', async () => {
    for (const [online, words] of [
      [true, 'Search not available'],
      [false, 'No signal']
    ] as const) {
      use(changed({ find: () => blank('failed'), online }));
      await open('show:search');
      expect(textOf('.page .blank')).toBe(words);
    }
  });
  it('has its results below the arrow keys', async () => {
    await open('show:search');
    const lines = findAll('.page .line');
    const way = [];
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) {
      await press(key);
      way.push(lines.indexOf(focused() as HTMLElement));
    }
    expect([way, focused()]).toEqual([[0, 1, 0, -1], find('input[data-type=search]')]);
  });
});

describe('a pane', () => {
  it('rests higher at each stop, also on half a screen', async () => {
    for (const h of [330, 400, 700, 844]) {
      resize({ w: 412, h });
      await open('open:elfer', 'page:windgram');
      const heights = stops();
      expect(heights, String(h)).toEqual(heights.toSorted((a, b) => a - b));
    }
  });
  it('returns to the one it was opened from', async () => {
    /** The panes that open one after another while the current one is closed. */
    const closing = async (...acts: readonly string[]): Promise<readonly unknown[]> => {
      await open(...acts);
      const seen: unknown[] = [];
      for (; inPane(); await go('leave')) seen.push(inPane());
      return seen;
    };
    expect(await closing('open:elfer', 'glide', 'layers')).toEqual(['layers', 'glide', 'launch']);
    expect(await closing('open:elfer', 'route', 'layers', 'glide')).toEqual(['glide', 'route', 'launch']);
    await open('open:elfer', 'glide', 'layers', 'close');
    expect([inPane(), S.paneHistory]).toEqual([null, []]);
  });
  it('that was lowered to the picture of the hour opens again on the page it had', async () => {
    for (const lowers of ['lower', 'back', 'page:', 'rest:1']) {
      await open('open:elfer', 'page:sounding', lowers);
      expect(S.page, lowers).toBeNull();
      await go('step');
      expect(S.page, lowers).toBe('sounding');
    }
  });
  it('has all charts or none in landscape, where it cannot grow', async () => {
    const isWhole = (): boolean => findAll('[data-section]').length > 1;
    await open('open:elfer', 'page:windgram');
    expect(isWhole()).toBe(false);
    resize({ w: 844, h: 390 });
    /* also if it was at full height before the phone was turned */
    S.tall = true;
    for (const closes of ['step', 'lower', 'page:']) {
      await settle();
      expect([nameOf('[data-act=step]'), isWhole()], closes).toEqual(['Less: Collapse', true]);
      await go(closes);
      expect(S.page, closes).toBeNull();
      await go('step');
    }
  });
  it('draws nothing while a finger rests in a drag of the time', async () => {
    await open('open:elfer');
    S.still = false;
    startScrub();
    scrubTo(0, 14.3);
    await pass(1000);
    let beats = 0;
    const stop = onBeat(() => void beats++);
    await pass(500);
    expect([beats, shownT()]).toEqual([0, 14.3]);
    endScrub();
    await pass(1000);
    stop();
    expect(shownT()).toBe(14);
  });
  it('has a full hour, except for a route', async () => {
    const startAtHalfPast = async (...then: readonly string[]): Promise<number> => {
      await open('open:elfer', 'route', 'route-load:stubai');
      startScrub();
      scrubTo(0, 13.5);
      endScrub();
      await go(...then);
      return S.t;
    };
    expect([await startAtHalfPast(), await startAtHalfPast('layers', 'layers')]).toEqual([13.5, 13.5]);
    expect([await startAtHalfPast('open:elfer'), await startAtHalfPast('close')]).toEqual([14, 14]);
  });
  it('that fails leaves the rest of the app, and is tried again', async () => {
    const complaints = vi.mocked(console.error);
    use(
      changed({
        areas() {
          throw new Error('broken on purpose');
        }
      })
    );
    await open('show:offline');
    expect([has('.page .nothing'), has('.page-head'), complaints.mock.calls.length > 0]).toEqual([true, true, true]);
    use(feed);
    await settle();
    expect(has('.page .nothing')).toBe(false);
    complaints.mockClear();
  });
});
it('every command that waits for a part is defined there', () => {
  expect(undefinedCommands).toEqual([]);
});
it('the back button closes pages and panes one after another', async () => {
  await open();
  await pass(100);
  const added = vi.spyOn(history, 'pushState');
  const left = vi.spyOn(history, 'back').mockImplementation(() => {});
  const back = async (): Promise<readonly unknown[]> => {
    dispatchEvent(new PopStateEvent('popstate'));
    await settle();
    return [S.full, S.page, S.pane];
  };
  await go('open:elfer', 'page:meteogram', 'show:share');
  expect(added).toHaveBeenCalledTimes(1);
  expect([await back(), await back(), await back()]).toEqual([
    [null, 'meteogram', 'launch'],
    [null, null, 'launch'],
    [null, null, null]
  ]);
  expect([added.mock.calls.length, left.mock.calls.length]).toEqual([3, 0]);
  await go('open:elfer', 'close');
  expect(left).toHaveBeenCalledTimes(1);
});
it('every button of the map and of a pane has its name with labels on', async () => {
  const names = (): readonly string[] => textsOf(':is(.fab, .icon-button, .route-tools button) .word');
  await open('words');
  expect([has('.app[data-words]'), names()]).toEqual([true, expect.arrayContaining(['Search', 'Launches', 'Layers'])]);
  await go('open:elfer');
  expect(names()).toEqual(expect.arrayContaining(['Save', 'Glide', 'Share', 'Charts']));
  await open('words', 'route', 'route-load:stubai');
  expect(names()).toEqual(expect.arrayContaining(['Saved', 'Legs', 'Undo', 'Return', 'Reverse', 'Clear']));
});

it('a message has words, and an undo button if possible', async () => {
  await open('route', 'route-load:stubai');
  const count = S.routes.length;
  await go('route-forget:stubai');
  expect(nameOf('[role=status] button')).toMatch(/removed/);
  await tap('[role=status] button');
  expect(S.routes).toHaveLength(count);
  await go('open:elfer', 'save');
  expect(textOf('[role=status]')).toBe('Saved');
});
it('names are escaped in drawings', async () => {
  await open('open:elfer');
  S.site = { ...S.site!, name: 'Alm <1> & "Co" > 2' };
  await go('page:windgram');
  expect(namesOf('svg[aria-label]').filter(name => name!.startsWith('Alm <1> & "Co" > 2')).length).toBeGreaterThan(0);
});
