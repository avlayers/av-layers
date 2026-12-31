import { describe, expect, it } from 'vitest';
import { modelSwitchNotice, overlayNotices, overlayStatus, overlayTileError, toastList } from './notices-model';
import type { OverlayState } from '../../channels/overlay-state';

it('stacks the toasts in order, the fixture notice first', () => {
  const notices = { horizon: '', hint: 'Press ?', places: 'Places · unsaved', newRun: 'New run', error: 'Failed' };
  const toasts = toastList(notices as never, '', '', { message: 'Locating', detail: 'GPS', busy: true }, true);
  expect(toasts.map(toast => toast.id ?? toast.text)).toEqual(['Synthetic fixture data', 'horizon-notice', 'shortcut-hint', 'places-status', 'location-status', 'new-run', 'model-switch', 'gpu-lost', 'tile-error', 'basemap-down', 'error']);
  expect(toasts.find(toast => toast.id === 'shortcut-hint')).toEqual({ id: 'shortcut-hint', tone: 'info', text: 'Press ?' });
  expect(toastList({ ...notices, hintTone: 'warn' } as never, '', '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'shortcut-hint')).toEqual({ id: 'shortcut-hint', tone: 'warn', text: 'Press ?' });
  expect(toasts.find(toast => toast.id === 'places-status')).toMatchObject({ tone: 'warn', text: 'Places · unsaved' });
  expect(toasts.find(toast => toast.id === 'location-status')).toMatchObject({ tone: 'busy', title: 'GPS' });
  expect(toasts.find(toast => toast.id === 'new-run')?.update).toBe(true);
  // While Update loads the run, the notice spins and offers no second Update; a run that did not load warns and offers it again.
  const newRun = (newRunState: string) => toastList({ ...notices, newRunState } as never, '', '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'new-run');
  expect(newRun('loading')).toEqual({ id: 'new-run', tone: 'busy', text: 'New run' });
  expect(newRun('retry')).toMatchObject({ tone: 'warn', update: true });
  expect(toastList(notices as never, '', '', { message: '', detail: '', busy: false }, false)[0]!.id).toBe('horizon-notice');
  // A forecast-tile failure speaks for a failing basemap or satellite layer too.
  const basemap = (tileError: string) => toastList({ ...notices, basemapDown: true } as never, tileError, '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'basemap-down')?.text;
  expect(basemap('')).toBe('Map tiles unavailable');
  expect(basemap('Some tiles failed to load')).toBe('');
  expect(toastList({ ...notices, satelliteFailed: true } as never, '', '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'basemap-down')?.text).toBe('Satellite tiles unavailable');
  expect(toastList({ ...notices, satelliteFailed: true } as never, '', '', { message: '', detail: '', busy: false }, false, false).find(toast => toast.id === 'basemap-down')?.text).toBe('');
  // Offline, the model chip's glyph says it.
  expect(toastList({ ...notices, basemapDown: true } as never, '', '', { message: '', detail: '', busy: false }, false, false).find(toast => toast.id === 'basemap-down')?.text).toBe('');
  // An error action link appears only while the error toast has text.
  const link = { href: '/launches', label: 'Launches' };
  expect(toastList({ ...notices, error: 'Map needs WebGL2', errorLink: link } as never, '', '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'error')?.link).toEqual(link);
  expect(toastList({ ...notices, error: '', errorLink: link } as never, '', '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'error')?.link).toBeUndefined();
  // A model switch is busy, names the model and leaves the basemap notice showing.
  const switching = toastList({ ...notices, basemapDown: true } as never, '', 'Loading ICON-EU…', { message: '', detail: '', busy: false }, false);
  expect(switching.find(toast => toast.id === 'model-switch')).toEqual({ id: 'model-switch', tone: 'busy', text: 'Loading ICON-EU…' });
  expect(switching.find(toast => toast.id === 'basemap-down')?.text).toBe('Map tiles unavailable');
  expect(toastList({ ...notices, gpuLost: true } as never, '', '', { message: '', detail: '', busy: false }, false).find(toast => toast.id === 'gpu-lost')).toEqual({ id: 'gpu-lost', tone: 'warn', text: 'Map display reset', reload: true });
});

it('names the model a switch loads: the chosen one, or Auto while the model before it stays on screen', () => {
  const forecast = (pendingModel: string | null, autoSwitching?: boolean) => ({ pendingModel, autoSwitching }) as never;
  expect(modelSwitchNotice(forecast('icon-eu'))).toBe('Loading ICON-EU…');
  expect(modelSwitchNotice(forecast('wrf-nz-alps-1p5km'))).not.toContain('wrf-nz');
  expect(modelSwitchNotice(forecast(null, true))).toBe('Loading Auto…');
  expect(modelSwitchNotice(forecast(null))).toBe('');
});

it('leaves a model switch out of the tile notice', () => {
  const view = (liftVisible: boolean, xcDistance: boolean) => ({
    forecast: { value: { pendingModel: 'hrdps' } },
    intent: { value: { liftVisible, ridge: false, xcDistance } },
    notices: { value: { xcFailed: null, gpuLost: false } },
    overlay: { value: { replacementFailed: false, incomplete: false } }
  }) as never;
  expect([overlayTileError(view(true, false)), overlayTileError(view(false, false)), overlayTileError(view(true, true))]).toEqual(['', '', '']);
});

describe('overlayNotices', () => {
  const idle = { displayed: null, requested: null } as unknown as OverlayState;
  const ctx = { pendingModel: null, resolving: false, expired: false, timeZone: 'UTC' };

  it('says loading while Auto resolves a first build, and nothing shown once it settles empty', () => {
    expect(overlayNotices(idle, { ...ctx, resolving: true })).toBe('Loading forecast…');
    expect(overlayNotices(idle, ctx)).toBe('No forecast shown');
  });

  it('surfaces XC reach failures in the status line and tile toast while keeping coarse overview quiet in tileError', () => {
    const viewFor = (xcFailed: null | 'not-ready' | 'failed' | 'offline' | 'coarse', xcWindow: 'hour' | 'day' = 'hour') => ({
      forecast: { value: { pendingModel: null, resolving: false, expired: false, timeZone: 'UTC' } },
      intent: { value: { liftVisible: true, ridge: false, xcDistance: true, xcWindow } },
      notices: { value: { xcFailed } },
      overlay: { value: idle }
    }) as never;

    expect(overlayStatus(viewFor(null, 'day'))).toBe('XC reach · Day peak');
    expect(overlayStatus(viewFor(null, 'hour'))).toBe('XC reach');
    const nightBuild = { manifest: { frames: [{ id: 'f000', validTime: '2026-07-15T01:00:00Z' }] } };
    const nightView = {
      forecast: { value: { pendingModel: null, resolving: false, expired: false, timeZone: 'UTC', build: nightBuild, selectedFrame: 'f000', mapCenter: { lat: 46.7, lng: 7.8 } } },
      intent: { value: { liftVisible: true, ridge: false, xcDistance: true, xcWindow: 'hour' } },
      notices: { value: { xcFailed: null } },
      overlay: { value: idle }
    } as never;
    expect(overlayStatus(nightView)).toBe('XC reach · Night');
    expect(overlayStatus(viewFor('coarse'))).toBe('Showing coarse XC overview');
    expect(overlayTileError(viewFor('coarse'))).toBe('');

    expect(overlayStatus(viewFor('not-ready'))).toBe('Preparing XC for this run');
    expect(overlayTileError(viewFor('not-ready'))).toBe('Preparing XC for this run');

    expect(overlayStatus(viewFor('failed'))).toBe('XC reach didn\'t load');
    expect(overlayStatus(viewFor('offline'))).toBe('Offline: XC reach unavailable');
    expect(overlayTileError(viewFor('offline'))).toBe('Offline: XC reach unavailable');
  });
});
