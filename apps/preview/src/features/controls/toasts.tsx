import type { ComponentChildren } from 'preact';
import type { PreviewCommands } from '../../app/preview-commands';
import { fixture } from '../../app/services';
import { online } from '../../platform/network';
import type { PreviewStore } from '../../stores/app-store';
import { Glyph } from '../../ui/glyphs';
import { overlayStatus, toastList } from './notices-model';

/** Every notice as a toast in one stack under the top bar. */
export function Toasts({ store, commands, children }: { store: PreviewStore; commands: PreviewCommands; children?: ComponentChildren }) {
  return (
    <div id="toasts" class="toasts">
      {children}
      {toastList(store.view.notices.value, overlayStatus(store.view).tileError, store.view.location.value, fixture !== null, online.value).map(toast => (
        <p key={toast.id ?? 'fixture'} id={toast.id} class="toast glass" data-tone={toast.tone} role={toast.tone === 'error' ? 'alert' : 'status'} hidden={!toast.text} title={toast.title || undefined}>
          <Glyph id={toast.tone} class="toast-glyph" width={16} height={16} />
          <span class="toast-text">
            {/* Null when empty: an empty string is rewritten into its text node at every render. */}
            {toast.text || null}
            {toast.update && <> <button type="button" onClick={() => commands.updateRun()}>Update</button></>}
            {toast.link && <> <a href={toast.link.href}>{toast.link.label}</a></>}
          </span>
        </p>
      ))}
      {/* The app offer renders itself here, after the first forecast (features/install). */}
      <div id="install-host" role="status" />
    </div>
  );
}
