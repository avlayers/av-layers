import type { PointChartView } from './url-state';

const CHART_LABEL: Readonly<Record<PointChartView, string>> = {
  windgram: 'Windgram',
  sounding: 'Sounding',
  meteogram: 'Meteogram',
  models: 'Models'
};

/** Short local day + 24h clock such as `Sat 14:00` for share text and expired-hour notices. */
export function formatShareHour(validMs: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(new Date(validMs));
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? '';
    const hour = get('hour') === '24' ? '00' : get('hour');
    return `${get('weekday')} ${hour}:${get('minute')}`.trim();
  } catch {
    const d = new Date(validMs);
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${days[d.getUTCDay()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }
}

export type ShareSubject =
  | { readonly kind: 'map' }
  | { readonly kind: 'point'; readonly place: string; readonly chart?: PointChartView | null }
  | { readonly kind: 'glide'; readonly fromName?: string }
  | { readonly kind: 'route'; readonly startName?: string; readonly distance?: string };

/** Concise cockpit-style share text in the place/map's local time. */
export function formatShareText(subject: ShareSubject, validMs: number | null, timeZone: string): string {
  const when = validMs !== null && Number.isFinite(validMs) ? formatShareHour(validMs, timeZone) : '';
  const join = (...parts: (string | undefined | null)[]) => parts.filter(Boolean).join(' · ');
  switch (subject.kind) {
    case 'point':
      return join(subject.place || 'AV Layers', subject.chart ? CHART_LABEL[subject.chart] : null, when);
    case 'glide':
      return join(subject.fromName || null, 'Glide', when);
    case 'route':
      return join(subject.startName || 'Route', subject.distance || null, when);
    case 'map':
      return join('AV Layers', when);
  }
}

export async function copyText(value: string, hint: (text: string) => void, success: string, failure = "Couldn't copy"): Promise<void> {
  try { await navigator.clipboard.writeText(value); }
  catch { hint(failure); return; }
  hint(success);
}

/** Returns a concise toast when a shared link's `t=` lies outside `frames`, or null when in range. */
export function linkedHourNotice(
  requestedIso: string | null,
  frames: readonly { readonly id: string; readonly validTime: string }[],
  committedId: string | null,
  timeZone: string
): string | null {
  if (!requestedIso || !frames.length) return null;
  const firstMs = Date.parse(frames[0]!.validTime);
  const lastMs = Date.parse(frames.at(-1)!.validTime);
  const reqMs = Date.parse(requestedIso);
  const committedIso = frames.find(f => f.id === committedId)?.validTime;
  const committedMs = committedIso ? Date.parse(committedIso) : NaN;
  const HALF_HOUR_MS = 30 * 60 * 1000;
  if (!Number.isFinite(reqMs) || !Number.isFinite(firstMs) || !Number.isFinite(lastMs) || !Number.isFinite(committedMs)) return null;
  if (reqMs < firstMs - HALF_HOUR_MS) return `Past · showing ${formatShareHour(committedMs, timeZone)}`;
  if (reqMs > lastMs + HALF_HOUR_MS) return `Nearest · showing ${formatShareHour(committedMs, timeZone)}`;
  return null;
}

/**
 * Shares `url` synchronously inside a user gesture: invokes `navigator.share` where supported
 * (silently ignoring `AbortError` when dismissed) and falls back to copying the URL with a toast.
 */
export function shareLink(options: {
  readonly url: string;
  readonly text: string;
  readonly title?: string;
  readonly hint: (text: string) => void;
}): void {
  const { url, text, title = 'AV Layers', hint } = options;
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    void navigator.share({ title, text, url }).catch((error: unknown) => {
      if (error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError') return;
      void copyText(url, hint, 'Link copied', "Couldn't copy link");
    });
    return;
  }
  void copyText(url, hint, 'Link copied', "Couldn't copy link");
}
