/**
 * Where the keyboard and a screen reader are after a draw. A page over everything holds them and gives them back to what opened it, a field that
 * asks for words gets them, and when the button under them is gone the head of what is open now takes over.
 */
/** What had the focus before the first page opened, the page that is open, and the last field that got it. */
let opener: Element | null = null;
let page: HTMLElement | null = null;
let field: HTMLInputElement | null = null;

const give = (el: Element | null): void => {
  if (el instanceof HTMLElement) el.focus({ preventScroll: true });
};
/** Everything beside a page is out of reach, except what tells what happens. */
function holdBeside(app: Element): void {
  for (const el of app.children) {
    const isOwn = el === page || el.matches('.page-veil,[role=status],[data-ghost]');
    if (el instanceof HTMLElement && !isOwn) el.inert = page !== null;
  }
}
/** The markup names a field that wants words with `data-focus`. It gets them once, with what it holds selected. */
function askForWords(root: HTMLElement): boolean {
  const last = field;
  field = root.querySelector<HTMLInputElement>('[data-focus]');
  if (!field || field === last) return false;
  give(field);
  field.select();
  return true;
}
/** Call it before a draw, and what it returns after. */
export function followFocus(root: HTMLElement): () => void {
  const before = document.activeElement;
  return () => {
    const last = page;
    page = root.querySelector<HTMLElement>('.page:not([data-ghost])');
    holdBeside(root.firstElementChild!);
    if (page && !last) opener = before;
    if (askForWords(root)) return;
    const head = root.querySelector('.head');
    if (page && page !== last) give(page);
    else if (last && !page) give(opener?.isConnected ? opener : head);
    else if (before && !before.isConnected) give(page ?? head);
  };
}
