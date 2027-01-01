/** Copy actions load with the launch, route and share views that use them. */
import { define, toast } from '@av/state';

/** A read-only textarea keeps line breaks between turnpoints. Escape closes only this dialog. */
function manual(what: string, text: string): void {
  const dialog = document.createElement('dialog');
  dialog.className = 'manual-copy';
  dialog.setAttribute('aria-label', 'Copy manually');
  const field = Object.assign(document.createElement('textarea'), {
    readOnly: true,
    value: text,
    rows: Math.min(8, text.split('\n').length + 2)
  });
  field.setAttribute('aria-label', what);
  const close = document.createElement('button');
  close.textContent = 'Close';
  close.onclick = () => dialog.close();
  dialog.onkeydown = event => event.stopPropagation();
  dialog.onclose = () => dialog.remove();
  dialog.append('Copy manually', field, close);
  document.body.append(dialog);
  dialog.showModal();
  field.select();
}

const copy =
  (what: string) =>
  async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      toast('copy', `${what} copied`);
    } catch {
      manual(what, text);
    }
  };
define({ 'copy-link': copy('Link'), 'copy-gps': copy('Coordinates') });
