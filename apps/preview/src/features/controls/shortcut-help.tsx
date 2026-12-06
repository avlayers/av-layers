import { useState } from 'preact/hooks';
import { setSingleKeysEnabled, SHORTCUT_LIST, singleKeysEnabled } from './shortcut-list';

/** The `?` list of keyboard shortcuts, with the switch that turns single-character keys off. */
export function ShortcutHelp() {
  const [enabled, setEnabled] = useState(singleKeysEnabled);
  return (
    <details id="shortcut-help" class="shortcut-help pop">
      <summary class="shortcut-help-toggle rail-button glass" aria-label="Keyboard shortcuts" aria-keyshortcuts="?" title="Keyboard shortcuts (?)">?</summary>
      <div class="shortcut-help-body pop-body" role="group" aria-label="Keyboard shortcuts" tabIndex={-1}>
        <p class="shortcut-help-title">Keyboard shortcuts</p>
        <label class="capsule-opacity-row">
          <input type="checkbox" checked={enabled} onChange={event => { const on = (event.currentTarget as HTMLInputElement).checked; setSingleKeysEnabled(on); setEnabled(on); }} />
          <span>Single-key shortcuts</span>
        </label>
        <dl>
          {SHORTCUT_LIST.map(item => (
            <div key={item.keys} data-off={!enabled && item.character ? '' : undefined}>
              <dt><kbd>{item.keys}</kbd></dt>
              <dd>{item.action}</dd>
            </div>
          ))}
        </dl>
      </div>
    </details>
  );
}
