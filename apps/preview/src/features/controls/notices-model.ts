import type { PreviewStore } from '../../stores/app-store';

type View = PreviewStore['view'];

/** One toast; hidden while `text` is empty. */
interface ToastItem {
  readonly id?: string;
  readonly tone: 'info' | 'warn' | 'error' | 'busy';
  readonly text: string;
  readonly title?: string;
  /** The toast offers Update, which adopts the newer run. */
  readonly update?: true;
}

/** The toast stack under the top bar, in order; `offline` adds the synthetic-data notice first. */
export function toastList(notices: View['notices']['value'], location: View['location']['value'], offline: boolean): readonly ToastItem[] {
  return [
    ...offline ? [{ tone: 'warn', text: 'Synthetic fixture data' } as const] : [],
    { id: 'horizon-notice', tone: 'info', text: notices.horizon },
    { id: 'shortcut-hint', tone: 'info', text: notices.hint },
    { id: 'location-status', tone: location.busy ? 'busy' : 'info', text: location.message, title: location.detail },
    { id: 'new-run', tone: 'info', text: notices.newRun, update: true },
    { id: 'tile-error', tone: 'error', text: notices.tileError },
    { id: 'error', tone: 'error', text: notices.error }
  ];
}
