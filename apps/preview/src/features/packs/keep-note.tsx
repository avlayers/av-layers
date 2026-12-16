import { Glyph } from '../../ui/glyphs';
import { KEEP_TEXT } from './ios-keep';

export function KeepNote({ shown, class: className = 'packs-keep', role = 'note' }: { shown: boolean; class?: string; role?: 'note' | 'status' }) {
  return shown ? (
    <p class={`${className} toast glass`} data-tone="warn" role={role}>
      <Glyph id="share" class="toast-glyph" width={16} height={16} /><span class="toast-text">{KEEP_TEXT}</span>
    </p>
  ) : null;
}
