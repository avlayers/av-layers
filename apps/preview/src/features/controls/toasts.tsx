import type { ComponentChildren } from 'preact';
import type { PreviewCommands } from '../../app/preview-commands';
import { fixture } from '../../app/services';
import { online } from '../../platform/network';
import type { PreviewView } from '../../stores/app-store';
import { useSelect } from '../../stores/use-select';
import { Glyph } from '../../ui/glyphs';
import { modelSwitchNotice, overlayTileError, toastList } from './notices-model';

/** Every notice as a toast in one stack under the top bar. */
export function Toasts({ view, commands, children }: { readonly view: Pick<PreviewView, 'notices' | 'intent' | 'overlay' | 'location' | 'forecast'>; readonly commands: Pick<PreviewCommands, 'updateRun'>; children?: ComponentChildren }) {
  const snap = useSelect(() => {
    const notices = view.notices.value;
    return {
      horizon: notices.horizon,
      hint: notices.hint,
      hintTone: notices.hintTone,
      places: notices.places,
      newRun: notices.newRun,
      newRunState: notices.newRunState,
      basemapDown: notices.basemapDown,
      satelliteFailed: notices.satelliteFailed,
      gpuLost: notices.gpuLost,
      error: notices.error,
      errorLink: notices.errorLink,
      tileError: overlayTileError(view),
      switching: modelSwitchNotice(view.forecast.value),
      location: view.location.value,
      isOnline: online.value
    };
  });
  return (
    <div id="toasts" class="toasts">
      {children}
      {toastList(snap, snap.tileError, snap.switching, snap.location, fixture !== null, snap.isOnline).map(toast => (
        <p key={toast.id ?? 'fixture'} id={toast.id} class="toast glass" data-tone={toast.tone} role={toast.tone === 'error' ? 'alert' : 'status'} hidden={!toast.text} title={toast.title || undefined}>
          <Glyph id={toast.tone} class="toast-glyph" width={16} height={16} />
          <span class="toast-text">
            {/* Null when empty: an empty string is rewritten into its text node at every render. */}
            {toast.text || null}
            {toast.update && <> <button type="button" onClick={() => commands.updateRun()}>Update</button></>}
            {toast.reload && <> <button type="button" onClick={() => location.reload()}>Reload</button></>}
            {toast.link && <> <a href={toast.link.href}>{toast.link.label}</a></>}
          </span>
        </p>
      ))}
      {/* The app offer renders itself here, after the first forecast (features/install). */}
      <div id="install-host" role="status" />
    </div>
  );
}
