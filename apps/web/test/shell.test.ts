// @vitest-environment happy-dom
/** Keyboard focus, the back button, messages, and parts that fail. */
import { describe, expect, it, vi } from 'vitest';
import { endScrub, scrubTo, startScrub } from '../src/core/clockwork.ts';
import { connect } from '../src/core/feed.ts';
import { act } from '../src/core/run.ts';
import { S } from '../src/core/state.ts';
import { changed, eventually, openPhone } from './phone.ts';
import { SCREENS } from './screens.ts';

const phone = await openPhone();
const { root } = phone;
const find = (query: string): HTMLElement | null => root.querySelector<HTMLElement>(query);
const focus = (query: string): void => find(query)!.focus();
function press(key: string, on: Element = document.activeElement ?? document.body, code = ''): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true });
  on.dispatchEvent(event);
  return event;
}
describe('the keyboard focus', () => {
  it('stays on a full page and returns to its opener', async () => {
    await phone.walk(['open:elfer']);
    focus('[data-act="show:share"]');
    press('?');
    await phone.settle();
    expect(document.activeElement).toBe(find('.page > [data-scroll]'));
    const beside = [...find('.app')!.children].filter(el => !el.matches('.page,[role=status]')) as HTMLElement[];
    expect(beside.map(({ inert }) => inert)).not.toContain(false);
    /* the chip has a button, and is below the page */
    connect(changed(phone.feed, { online: false }));
    await phone.settle();
    expect(find('.signal')!.inert).toBe(true);
    connect(phone.feed);
    await phone.go('show:settings');
    expect(find('.page')!.contains(document.activeElement)).toBe(true);
    await phone.go('shut', 'shut');
    expect(document.activeElement).toBe(find('[data-act="show:share"]'));
    expect(beside.map(({ inert }) => inert)).not.toContain(true);
  });
  it('is in the search field at once, so letters are not shortcuts', async () => {
    await phone.walk([]);
    press('/', document.body);
    expect(document.activeElement).toBe(find('[data-type=search]'));
    press('b');
    expect(S.pane).toBeNull();
  });
  it('moves to the head of the new pane if its button is gone', async () => {
    await phone.walk(['open:elfer']);
    focus('[data-act="glide"]');
    await phone.go('glide');
    expect(document.activeElement).toBe(find('.head'));
    expect(find('.head .mark, .head .title')!.getAttribute('aria-label')).toMatch(/In limits|Care|No/);
  });
  it.each(['layers', 'board', 'show:search'])('moves into %s and returns to its opener', async opens => {
    await phone.walk([]);
    focus(`[data-act="${opens}"]`);
    await phone.go(opens);
    const opened = document.activeElement!;
    expect(opened.closest('[data-pane-page], .page')).not.toBeNull();
    press('Escape');
    await phone.settle();
    expect(document.activeElement).toBe(find(`[data-act="${opens}"]`));
  });
  it('raises the pane for a control below its edge', async () => {
    await phone.walk(['open:elfer', 'glide']);
    expect(S.tall).toBe(false);
    focus('[data-later] button');
    expect(S.tall).toBe(true);
  });
  it('leaves scroll keys to a page', async () => {
    await phone.walk(['show:guide']);
    const { t } = S;
    const taken = ['PageDown', 'PageUp', 'ArrowDown', 'ArrowRight', ' ', 'Enter', 'g'].filter(
      key => press(key).defaultPrevented
    );
    expect([taken, S.t, S.map.hidesLayer]).toEqual([[], t, false]);
  });
  it('activates a drawing with the role of a button', async () => {
    await phone.walk(['open:elfer']);
    press('Enter', find('.sky')!);
    await phone.settle();
    expect(S.page).toBe('windgram');
  });
  it('uses the position of a key on other keyboard layouts', async () => {
    await phone.walk([]);
    press('п', document.body, 'KeyG');
    await phone.settle();
    expect(S.pane).toBe('glide');
  });
  it.each(['map', 'glide', 'layers', 'zone', 'guide topic'])(
    'stays on each slider of the screen "%s" while keys move it',
    async name => {
      const seen = (): string => JSON.stringify([S.map, S.wing, S.glide, S.zone, S.guide, S.t]);
      await phone.walk(SCREENS[name]!);
      const part = find('.page') ?? root;
      const slides = [...part.querySelectorAll<HTMLElement>('[role=slider][tabindex="0"]')].map(
        ({ dataset }) => `[data-slide="${dataset['slide']}"]`
      );
      expect(slides).not.toEqual([]);
      for (const slide of slides) {
        focus(slide);
        for (const key of ['ArrowUp', 'ArrowUp', 'ArrowDown']) {
          const before = seen();
          press(key);
          await phone.settle();
          const hasFocus = document.activeElement === find(slide);
          expect({ moved: seen() !== before, hasFocus }, `${slide} ${key}`).toEqual({ moved: true, hasFocus: true });
        }
      }
    }
  );
  it('stays on a launch of the map and of a list when the hour changes their order', async () => {
    const orderOf = (query: string, id: string): readonly string[] =>
      [...root.querySelectorAll<HTMLElement>(query)].map(({ dataset }) => dataset[id]!);
    const cases = [
      { acts: [], query: '.map-marks > button', id: 'mark' },
      { acts: ['list:view', 'board'], query: '.board-row', id: 'act' }
    ] as const;
    for (const { acts, query, id } of cases) {
      await phone.walk(acts);
      const first = orderOf(query, id);
      for (const name of first.slice(0, 6)) {
        const own = `${query}[data-${id}="${name}"]`;
        await phone.walk(acts);
        focus(own);
        for (let hour = 1; hour <= 5 && find(own); hour++) {
          expect(document.activeElement === find(own), `${name} after ${hour - 1} h`).toBe(true);
          press('ArrowRight');
          await phone.settle();
        }
      }
      expect(orderOf(query, id)).not.toEqual(first);
    }
  });
});

it('reaches airspace, and skips hidden parts', async () => {
  await phone.walk(['open:seegrube']);
  expect(find('.page-names')!.inert).toBe(true);
  const zone = find('button[data-act^="zone:"]')!;
  zone.click();
  await phone.settle();
  expect(S.pane).toBe('zone');
});
it('leaves out the map below a pane that covers it', async () => {
  const inert = (): boolean[] => ['.map', '.corner'].map(query => find(query)!.inert);
  await phone.walk(['open:elfer', 'page:windgram']);
  expect(inert()).toEqual([false, false]);
  await phone.go('step');
  expect([S.tall, ...inert()]).toEqual([true, true, true]);
  await phone.go('step');
  expect([S.tall, ...inert()]).toEqual([false, false, false]);
});
it('escapes names in drawings', async () => {
  await phone.walk(['open:elfer']);
  S.site = { ...S.site!, name: 'Alm <1> & "Co" > 2' };
  await phone.go('page:windgram');
  const says = [...root.querySelectorAll('svg[aria-label]')].map(svg => svg.getAttribute('aria-label')!);
  expect(says.filter(words => words.startsWith('Alm <1> & "Co" > 2')).length).toBeGreaterThan(0);
});

describe('a pane', () => {
  /** The panes that open one after another while the current one is closed. */
  const closing = async (): Promise<readonly unknown[]> => {
    const seen: unknown[] = [];
    for (; S.pane; await phone.go('leave')) seen.push(S.pane);
    return seen;
  };
  it('returns to the one it was opened from', async () => {
    await phone.walk(['open:elfer', 'glide', 'layers']);
    expect(await closing()).toEqual(['layers', 'glide', 'launch']);
    await phone.walk(['open:elfer', 'layers', 'layers']);
    expect(S.pane).toBe('launch');
    await phone.walk(['open:elfer', 'glide', 'board', 'layers']);
    expect(await closing()).toEqual(['layers', 'board']);
    await phone.walk(['open:elfer', 'glide', 'layers', 'close']);
    expect([S.pane, S.paneHistory]).toEqual([null, []]);
  });
  it('shows a full hour, except for a route', async () => {
    const startAtHalfPast = async (...then: readonly string[]): Promise<number> => {
      await phone.walk(['open:elfer', 'route', 'route-load:stubai']);
      startScrub();
      scrubTo(0, 13.5);
      endScrub();
      await phone.go(...then);
      return S.t;
    };
    expect(await startAtHalfPast()).toBe(13.5);
    expect(await startAtHalfPast('layers', 'layers')).toBe(13.5);
    expect(await startAtHalfPast('open:elfer')).toBe(14);
    expect(await startAtHalfPast('close')).toBe(14);
  });
});

describe('the back button', () => {
  it('closes panes and pages one after another', async () => {
    await phone.walk([]);
    await eventually(() => {
      expect(history.state).toBeNull();
    });
    const added = vi.spyOn(history, 'pushState');
    const left = vi.spyOn(history, 'back').mockImplementation(() => {});
    const pressBack = async (): Promise<void> => {
      dispatchEvent(new PopStateEvent('popstate'));
      await phone.settle();
    };
    await phone.go('open:elfer', 'page:meteogram', 'show:share');
    expect(added).toHaveBeenCalledTimes(1);
    const seen: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      await pressBack();
      seen.push([S.full, S.page, S.pane]);
    }
    expect(seen).toEqual([
      [null, 'meteogram', 'launch'],
      [null, null, 'launch'],
      [null, null, null]
    ]);
    expect(added).toHaveBeenCalledTimes(3);
    expect(left).not.toHaveBeenCalled();
    await phone.go('open:elfer', 'close');
    expect(left).toHaveBeenCalledTimes(1);
    await phone.go('open:elfer');
    expect(added).toHaveBeenCalledTimes(4);
    await pressBack();
    expect([S.pane, added.mock.calls.length]).toEqual(['launch', 5]);
    left.mockRestore();
    added.mockRestore();
  });
});

describe('a message', () => {
  it('has words for screen readers, and an undo button if possible', async () => {
    await phone.walk(['route', 'route-load:stubai']);
    const count = S.routes.length;
    await phone.go('route-forget:stubai');
    const undo = find('[role=status] button')!;
    expect(undo.getAttribute('aria-label')).toMatch(/removed/);
    undo.click();
    await phone.settle();
    expect(S.routes).toHaveLength(count);
    act('save');
    await phone.go('open:elfer', 'save');
    expect(find('[role=status]')!.textContent).toBe(S.saved.length ? 'Saved' : '');
  });
});

it('keeps the rest of the app if one part fails, and tries that part again', async () => {
  const complaints = vi.spyOn(console, 'error').mockImplementation(() => {});
  await phone.walk(['frame']);
  connect(
    changed(phone.feed, {
      areas() {
        throw new Error('broken on purpose');
      }
    })
  );
  await phone.settle();
  expect(find('.pane-page .nothing')).not.toBeNull();
  expect(find('.corner [data-act=close]')).not.toBeNull();
  expect(complaints).toHaveBeenCalled();
  connect(phone.feed);
  await phone.settle();
  expect(find('.pane-page .nothing')).toBeNull();
  expect(find('.pane-page .sizer')).not.toBeNull();
});
