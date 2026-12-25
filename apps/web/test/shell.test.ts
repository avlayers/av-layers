// @vitest-environment happy-dom
/** Around the screens: where the keyboard is, what Back means, what is said, and that one broken part breaks nothing else. */
import { describe, expect, it, vi } from 'vitest';
import { act } from '../src/core/run.ts';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { changed, eventually, openPhone } from './phone.ts';
import { SCREENS } from './screens.ts';

const phone = await openPhone();
const { root } = phone;
const find = (query: string): HTMLElement | null => root.querySelector<HTMLElement>(query);
const focus = (query: string): void => find(query)!.focus();
function press(key: string, on: Element = document.activeElement ?? document.body): void {
  on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}
describe('the keyboard', () => {
  it('stays on a page that covers everything, and goes back to what opened it', async () => {
    await phone.walk(['open:elfer']);
    focus('[data-act="show:share"]');
    press('?');
    await phone.settle();
    expect(document.activeElement).toBe(find('.page'));
    const beside = [...find('.app')!.children].filter(el => !el.matches('.page,[role=status]')) as HTMLElement[];
    expect(beside.map(({ inert }) => inert)).not.toContain(false);
    await phone.go('show:you');
    expect(document.activeElement).toBe(find('.page'));
    await phone.go('shut', 'shut');
    expect(document.activeElement).toBe(find('[data-act="show:share"]'));
    expect(beside.map(({ inert }) => inert)).not.toContain(true);
  });
  it('finds the field of a search in the same moment, so no letter becomes a shortcut', async () => {
    await phone.walk([]);
    press('/', document.body);
    expect(document.activeElement).toBe(find('[data-type=search]'));
    press('b');
    expect(S.pane).toBeNull();
  });
  it('is on the head of the new pane when its button is gone', async () => {
    await phone.walk(['open:elfer']);
    focus('[data-act="glide"]');
    await phone.go('glide');
    expect(document.activeElement).toBe(find('.head'));
    expect(find('.head .mark, .head .title')!.getAttribute('aria-label')).toMatch(/In limits|Care|No/);
  });
  it('turns whatever slider it is on, and back', async () => {
    const dead: string[] = [];
    const seen = (): string => JSON.stringify([S.t, S.map, S.wing, S.glide, S.zone, S.guide]);
    for (const name of ['map', 'glide', 'layers', 'zone', 'guide thing']) {
      await phone.walk(SCREENS[name]!);
      for (const { dataset } of root.querySelectorAll<HTMLElement>('[role=slider][tabindex="0"]')) {
        const slide = `[data-slide="${dataset['slide']}"]`;
        const before = seen();
        press('ArrowUp', find(slide)!);
        await phone.settle();
        const after = seen();
        press('ArrowDown', find(slide)!);
        await phone.settle();
        if (after === before) dead.push(`${name}: ${dataset['slide']}`);
      }
    }
    expect(dead).toEqual([]);
  });
});

it('reaches airspace without a finger, and passes over what is folded away', async () => {
  await phone.walk(['open:seegrube']);
  expect(find('.page-names')!.inert).toBe(true);
  const zone = find('button[data-act^="zone:"]')!;
  zone.click();
  await phone.settle();
  expect(S.pane).toBe('zone');
});
it('writes any name into a drawing and out of it', async () => {
  await phone.walk(['open:elfer']);
  S.site = { ...S.site!, name: 'Alm <1> & "Co" > 2' };
  await phone.go('page:sky');
  const says = [...root.querySelectorAll('svg[aria-label]')].map(svg => svg.getAttribute('aria-label')!);
  expect(says.filter(words => words.startsWith('Alm <1> & "Co" > 2')).length).toBeGreaterThan(0);
});

describe('the Back of a phone', () => {
  it('closes one thing after another, and has nothing left when all is closed', async () => {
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
    await phone.go('open:elfer', 'page:why', 'show:share');
    expect(added).toHaveBeenCalledTimes(1);
    const seen: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      await pressBack();
      seen.push([S.full, S.page, S.pane]);
    }
    expect(seen).toEqual([
      [null, 'why', 'launch'],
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
  it('is there in words, and takes back what it can', async () => {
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

it('keeps the rest of the screen when one part breaks, and tries that part again', async () => {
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
