import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatShareHour, formatShareText, linkedHourNotice, shareLink } from './share-link';

describe('formatShareHour & formatShareText', () => {
  const validMs = Date.parse('2026-06-06T12:00:00Z'); // Saturday 14:00 in Europe/Paris

  it('formats local weekday and 24h clock in the target timezone', () => {
    expect(formatShareHour(validMs, 'Europe/Paris')).toBe('Sat 14:00');
    expect(formatShareHour(validMs, 'America/Los_Angeles')).toBe('Sat 05:00');
  });

  it('formats share text for map, point card, charts, glide, and route', () => {
    expect(formatShareText({ kind: 'map' }, validMs, 'Europe/Paris')).toBe('AV Layers · Sat 14:00');
    expect(formatShareText({ kind: 'point', place: 'Lookout Mtn' }, validMs, 'Europe/Paris')).toBe('Lookout Mtn · Sat 14:00');
    expect(formatShareText({ kind: 'point', place: 'Lookout Mtn', chart: 'windgram' }, validMs, 'Europe/Paris')).toBe('Lookout Mtn · Windgram · Sat 14:00');
    expect(formatShareText({ kind: 'point', place: '45.814°, 6.247°', chart: 'sounding' }, validMs, 'Europe/Paris')).toBe('45.814°, 6.247° · Sounding · Sat 14:00');
    expect(formatShareText({ kind: 'glide', fromName: 'Col de la Forclaz' }, validMs, 'Europe/Paris')).toBe('Col de la Forclaz · Glide · Sat 14:00');
    expect(formatShareText({ kind: 'glide' }, validMs, 'Europe/Paris')).toBe('Glide · Sat 14:00');
    expect(formatShareText({ kind: 'route', startName: 'Bright', distance: '42 km' }, validMs, 'Europe/Paris')).toBe('Bright · 42 km · Sat 14:00');
    expect(formatShareText({ kind: 'route', distance: '18 km' }, validMs, 'Europe/Paris')).toBe('Route · 18 km · Sat 14:00');
  });
});

describe('shareLink', () => {
  const originalShare = navigator.share;
  const originalClipboard = navigator.clipboard;

  afterEach(() => {
    Object.defineProperty(navigator, 'share', { value: originalShare, configurable: true, writable: true });
    Object.defineProperty(navigator, 'clipboard', { value: originalClipboard, configurable: true, writable: true });
  });

  it('calls navigator.share synchronously when available and stays silent on AbortError', async () => {
    const share = vi.fn().mockRejectedValue(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    const hint = vi.fn();
    Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });

    shareLink({ url: 'https://www.windmark.app/?lat=45.8&lon=6.2&z=11', text: 'AV Layers · Sat 14:00', hint });
    expect(share).toHaveBeenCalledWith({ title: 'AV Layers', text: 'AV Layers · Sat 14:00', url: 'https://www.windmark.app/?lat=45.8&lon=6.2&z=11' });
    await Promise.resolve();
    await Promise.resolve();
    expect(writeText).not.toHaveBeenCalled();
    expect(hint).not.toHaveBeenCalled();
  });

  it('falls back to clipboard when navigator.share rejects with a non-abort error', async () => {
    const share = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    const writeText = vi.fn().mockResolvedValue(undefined);
    const hint = vi.fn();
    Object.defineProperty(navigator, 'share', { value: share, configurable: true, writable: true });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });

    shareLink({ url: 'https://www.windmark.app/?site=45.8,6.2', text: 'Site', hint });
    await vi.waitFor(() => expect(hint).toHaveBeenCalledWith('Link copied'));
    expect(writeText).toHaveBeenCalledWith('https://www.windmark.app/?site=45.8,6.2');
  });

  it('copies directly when navigator.share is absent and handles missing clipboard cleanly', async () => {
    const hint = vi.fn();
    Object.defineProperty(navigator, 'share', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true, writable: true });

    shareLink({ url: 'https://www.windmark.app/', text: 'AV Layers', hint });
    expect(hint).toHaveBeenCalledWith("Couldn't copy link");
  });
});

describe('linkedHourNotice', () => {
  const frames = [
    { id: 'f001', validTime: '2026-06-06T09:00:00.000Z' },
    { id: 'f002', validTime: '2026-06-06T12:00:00.000Z' },
    { id: 'f003', validTime: '2026-06-06T15:00:00.000Z' }
  ];

  it('returns Past · showing for hours before the forecast window and Nearest · showing for hours after', () => {
    expect(linkedHourNotice('2026-06-05T10:00:00.000Z', frames, 'f001', 'Europe/Paris')).toBe('Past · showing Sat 11:00');
    expect(linkedHourNotice('2026-06-07T10:00:00.000Z', frames, 'f003', 'Europe/Paris')).toBe('Nearest · showing Sat 17:00');
  });

  it('returns null when the requested hour is within the forecast window or invalid', () => {
    expect(linkedHourNotice('2026-06-06T12:00:00.000Z', frames, 'f002', 'Europe/Paris')).toBeNull();
    expect(linkedHourNotice('not-a-date', frames, 'f001', 'Europe/Paris')).toBeNull();
    expect(linkedHourNotice(null, frames, 'f001', 'Europe/Paris')).toBeNull();
  });
});
