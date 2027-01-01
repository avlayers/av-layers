/** Copy actions load with the launch, route and share views that use them. */
import { define, S, stillHere, toast } from '@av/state';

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

/** Only the most recent send or copy may offer a fallback in its originating view. */
let latest = 0;
export function beginCopy(): () => boolean {
  const id = ++latest;
  const current = stillHere();
  const { points } = S.route;
  const { t } = S;
  return () => id === latest && current() && S.t === t && S.route.points === points;
}

const copy =
  (what: string) =>
  async (text: string): Promise<void> => {
    const current = beginCopy();
    try {
      await navigator.clipboard.writeText(text);
      if (current()) toast('copy', `${what} copied`);
    } catch {
      if (current()) manual(what, text);
    }
  };
define({ 'copy-link': copy('Link'), 'copy-gps': copy('Coordinates') });
