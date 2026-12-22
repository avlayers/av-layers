import { describe, expect, it } from 'vitest';
import { overlayNotices, toastList } from './notices-model';
import type { OverlayState } from '../../channels/overlay-state';

it('stacks the toasts in order, the fixture notice first', () => {
  const notices = { horizon: '', hint: 'Press ?', places: 'Places · unsaved', newRun: 'New run', error: 'Failed' };
  const toasts = toastList(notices as never, '', { message: 'Locating', detail: 'GPS', busy: true }, true);
  expect(toasts.map(toast => toast.id ?? toast.text)).toEqual(['Synthetic fixture data', 'horizon-notice', 'shortcut-hint', 'places-status', 'location-status', 'new-run', 'tile-error', 'basemap-down', 'error']);
  expect(toasts.find(toast => toast.id === 'shortcut-hint')).toEqual({ id: 'shortcut-hint', tone: 'info', text: 'Press ?' });
  expect(toastList({ ...notices, hintTone: 'warn' } as never, '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'shortcut-hint')).toEqual({ id: 'shortcut-hint', tone: 'warn', text: 'Press ?' });
  expect(toasts.find(toast => toast.id === 'places-status')).toMatchObject({ tone: 'warn', text: 'Places · unsaved' });
  expect(toasts.find(toast => toast.id === 'location-status')).toMatchObject({ tone: 'busy', title: 'GPS' });
  expect(toasts.find(toast => toast.id === 'new-run')?.update).toBe(true);
  // While Update loads the run, the notice spins and offers no second Update; a run that did not load warns and offers it again.
  const newRun = (newRunState: string) => toastList({ ...notices, newRunState } as never, '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'new-run');
  expect(newRun('loading')).toEqual({ id: 'new-run', tone: 'busy', text: 'New run' });
  expect(newRun('retry')).toMatchObject({ tone: 'warn', update: true });
  expect(toastList(notices as never, '', { message: '', detail: '', busy: false }, false)[0]!.id).toBe('horizon-notice');
  // A forecast-tile failure speaks for a failing basemap or satellite layer too.
  const basemap = (tileError: string) => toastList({ ...notices, basemapDown: true } as never, tileError, { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'basemap-down')?.text;
  expect(basemap('')).toBe('Map tiles unavailable');
  expect(basemap('Some tiles failed to load')).toBe('');
  expect(toastList({ ...notices, satelliteFailed: true } as never, '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'basemap-down')?.text).toBe('Satellite tiles unavailable');
  expect(toastList({ ...notices, satelliteFailed: true } as never, '', { message: '', detail: '', busy: false }, false, false).find(toast => toast.id === 'basemap-down')?.text).toBe('');
  // Offline, the model chip's glyph says it.
  expect(toastList({ ...notices, basemapDown: true } as never, '', { message: '', detail: '', busy: false }, false, false).find(toast => toast.id === 'basemap-down')?.text).toBe('');
  // An error action link appears only while the error toast has text.
  const link = { href: '/launches', label: 'Launches' };
  expect(toastList({ ...notices, error: 'Map needs WebGL2', errorLink: link } as never, '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'error')?.link).toEqual(link);
  expect(toastList({ ...notices, error: '', errorLink: link } as never, '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'error')?.link).toBeUndefined();
});

describe('overlayNotices', () => {
  const idle = { displayed: null, requested: null } as unknown as OverlayState;
  const ctx = { pendingModel: null, resolving: false, expired: false, timeZone: 'UTC' };

  it('says loading while Auto resolves a first build, and nothing shown once it settles empty', () => {
    expect(overlayNotices(idle, { ...ctx, resolving: true }).frameStatus).toBe('Loading forecast…');
    expect(overlayNotices(idle, ctx).frameStatus).toBe('No forecast shown');
  });
});
