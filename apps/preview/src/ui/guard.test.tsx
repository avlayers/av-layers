// @vitest-environment happy-dom
import { signal } from '@preact/signals';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Guard } from './guard';

let host: HTMLElement;
const reportError = vi.fn();
beforeEach(() => { host = document.createElement('div'); document.body.append(host); vi.stubGlobal('reportError', reportError); });
afterEach(() => { render(null, host); host.remove(); reportError.mockReset(); vi.unstubAllGlobals(); });

const tick = signal(0), broken = signal(false);
function Part() {
  if (broken.value) throw new Error('part');
  return <span data-part>{tick.value}</span>;
}
/** Deeper than the part, so the queue renders it after the throw. */
const Other = () => <div><div><b data-other>{tick.value}</b></div></div>;

it('keeps the rest of the page rendering, reports once, and Retry brings the part back', () => {
  act(() => render(<><Guard><Part /></Guard><div><Other /></div></>, host));
  act(() => { broken.value = true; tick.value = 1; });
  expect(host.querySelector('[data-other]')!.textContent).toBe('1');
  expect(host.querySelector('[data-part]')).toBeNull();
  expect(host.querySelector('.guard')!.getAttribute('role')).toBe('alert');
  expect(reportError).toHaveBeenCalledOnce();
  expect(reportError.mock.calls[0]![0]).toMatchObject({ message: 'part' });
  act(() => { tick.value = 2; });
  expect(host.querySelector('[data-other]')!.textContent).toBe('2');
  broken.value = false;
  act(() => host.querySelector<HTMLButtonElement>('.guard button')!.click());
  expect(host.querySelector('[data-part]')!.textContent).toBe('2');
  expect(host.querySelector('.guard')).toBeNull();
  expect(reportError).toHaveBeenCalledOnce();
});

it('closes a part over the page through onFail, and opening it again is the retry', () => {
  const open = signal(true);
  const onFail = vi.fn(() => { open.value = false; });
  const Page = () => <Guard onFail={onFail}>{open.value ? <Part /> : null}</Guard>;
  broken.value = false;
  act(() => render(<Page />, host));
  act(() => { broken.value = true; });
  expect(onFail).toHaveBeenCalledOnce();
  expect(host.innerHTML).toBe('');
  broken.value = false;
  act(() => { open.value = true; });
  expect(host.querySelector('[data-part]')).not.toBeNull();
});

it('reports and closes once when two children throw in one pass, and Retry takes focus the part dropped', () => {
  const onFail = vi.fn();
  broken.value = false;
  act(() => render(<Guard><Part /><Part /><button type="button" id="inside" /></Guard>, host));
  host.querySelector<HTMLButtonElement>('#inside')!.focus();
  act(() => { broken.value = true; });
  expect(reportError).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(host.querySelector('.guard button'));
  broken.value = false;
  act(() => render(<Guard onFail={onFail}>{null}</Guard>, host));
  expect(onFail).not.toHaveBeenCalled();
});

it('catches a Retry that throws again, with the rest of the page still rendering', () => {
  broken.value = false;
  act(() => render(<><Guard><Part /></Guard><div><Other /></div></>, host));
  act(() => { broken.value = true; });
  act(() => { host.querySelector<HTMLButtonElement>('.guard button')!.click(); tick.value++; });
  expect(host.querySelector('.guard')).not.toBeNull();
  expect(host.querySelector('[data-other]')!.textContent).toBe(String(tick.value));
});
