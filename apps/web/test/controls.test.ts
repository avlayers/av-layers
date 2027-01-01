import { expect, it } from 'vitest';
import { cursorOver, dayOf, S } from '@av/state/testing';
import { find, findAll, go, open, press, settle } from './app.ts';

const stops = (group: string) => findAll(group + ' button').filter(button => button.tabIndex === 0);
it('moves among launch tabs without stepping time or reopening the same tab', async () => {
  await open('open:elfer', 'page:windgram');
  const hour = S.t;
  find('.page-names [aria-selected=true]').focus();
  await press('ArrowRight');
  expect(S.page).toBe('meteogram');
  expect(S.t).toBe(hour);
  expect(stops('.page-names')).toEqual([document.activeElement]);
  await press('End');
  expect(S.page).toBe('info');
  await press('ArrowRight');
  await press('Home');
  expect(S.page).toBe('windgram');
  expect(S.tall).toBe(false);
});
it('steps days locally and keeps just one day in the tab order', async () => {
  await open();
  const day = dayOf(S.t);
  find('.days [aria-selected=true]').focus();
  await press('ArrowRight');
  expect(dayOf(S.t)).toBe(day + 1);
  expect(stops('.days')).toEqual([document.activeElement]);
  await press('Home');
  expect(dayOf(S.t)).toBe(day);
});
it('selects a radio with the arrow keys', async () => {
  await open('show:settings');
  const group = '[role=radiogroup][aria-label="Altitude reference"]';
  const before = S.above;
  find(group + ' [aria-checked=true]').focus();
  await press('ArrowDown');
  expect(S.above).toBe(!before);
  expect(stops(group)).toEqual([document.activeElement]);
  await press('ArrowUp');
  expect(S.above).toBe(before);
});
it('leaves composing and handled key events to the input', async () => {
  await open('show:search');
  const field = find('[data-type=search]');
  expect((await press('ArrowDown', { isComposing: true })).defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(field);
  field.addEventListener('keydown', event => event.preventDefault(), { once: true });
  await press('ArrowDown');
  expect(document.activeElement).toBe(field);
});
it('keeps the covered windgram and controls of a folded pane outside the tab order', async () => {
  await open('open:elfer');
  const button = find('[data-act="span:3"]');
  expect(button.closest('[inert]')).not.toBeNull();
  await go('page:windgram');
  expect(button.closest('[inert]')).toBeNull();
  button.focus();
  await go('lower');
  expect(document.activeElement).toBe(find('.head [aria-expanded=false]'));
  await go('page:sounding');
  expect(button.closest('[inert]')).not.toBeNull();
  await open('route', 'route-load:stubai', 'lower');
  expect(find('.route-tools').inert).toBe(true);
  await go('lower');
  expect(find('.route-tools').inert).toBe(false);
});
it('steps the sounding height within its limits and names the reference', async () => {
  await open('open:elfer', 'page:sounding');
  const height = cursorOver(S.site!);
  const slider = find('[data-slide^="column:"] [role=slider]');
  slider.focus();
  await press('ArrowUp');
  expect(S.probe).toBe(height + 50);
  expect(slider.getAttribute('aria-valuetext')).toContain('MSL');
  await go('heights:agl');
  expect(slider.getAttribute('aria-valuetext')).toContain('AGL');
  S.probe = Number(slider.getAttribute('aria-valuemax'));
  await settle();
  await press('ArrowUp');
  expect(S.probe).toBe(Number(slider.getAttribute('aria-valuemax')));
  S.probe = Number(slider.getAttribute('aria-valuemin'));
  await settle();
  await press('ArrowDown');
  expect(S.probe).toBe(Number(slider.getAttribute('aria-valuemin')));
});

it('keeps focus and updates the slider value on repeated steps in a drawing', async () => {
  await open('open:elfer', 'glide', 'tap:195912,129480');
  const step = async (id: string, key: string, value: () => number) => {
    const grip = find(`[data-slide="${id}"]`);
    expect(grip.parentElement!.closest('[role=slider],[role=button],[role=img],[aria-hidden=true]')).toBeNull();
    const name = grip.getAttribute('aria-label');
    expect(name).toBeTruthy();
    grip.focus();
    for (let i = 0; i < 3; i++) {
      const was = value();
      await press(key);
      expect(value()).not.toBe(was);
      expect(grip.isConnected && document.activeElement === grip).toBe(true);
      expect(grip.getAttribute('aria-label')).toBe(name);
      expect(grip.getAttribute('aria-valuenow')).toBe(String(value()));
      expect(grip.getAttribute('aria-valuetext')).toBeTruthy();
    }
  };
  await step('glide-start', 'ArrowUp', () => Math.round(S.glide.startHeight));
  await open('open:elfer', 'zone:');
  await step('azimuth', 'ArrowRight', () => S.zone!.azimuth);
});
