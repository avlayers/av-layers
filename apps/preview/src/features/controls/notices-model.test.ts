import { expect, it } from 'vitest';
import { toastList } from './notices-model';

it('stacks the toasts in order, the fixture notice first', () => {
  const notices = { horizon: '', hint: 'Press ?', newRun: 'New run', tileError: '', error: 'Failed' };
  const toasts = toastList(notices as never, { message: 'Locating', detail: 'GPS', busy: true }, true);
  expect(toasts.map(toast => toast.id ?? toast.text)).toEqual(['Synthetic fixture data', 'horizon-notice', 'shortcut-hint', 'location-status', 'new-run', 'tile-error', 'error']);
  expect(toasts.find(toast => toast.id === 'location-status')).toMatchObject({ tone: 'busy', title: 'GPS' });
  expect(toasts.find(toast => toast.id === 'new-run')?.update).toBe(true);
  expect(toastList(notices as never, { message: '', detail: '', busy: false }, false)[0]!.id).toBe('horizon-notice');
});
