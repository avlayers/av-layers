/** The rows of the checks page as text, by name. */
export function checksOf(root: HTMLElement): Readonly<Record<string, string>> {
  const label = root.querySelector('[data-section=why] svg[aria-label^="Checks at"]')!.getAttribute('aria-label')!;
  const rows = label.slice(label.indexOf(': ') + 2).split('; ');
  return Object.fromEntries(
    rows.map(row => {
      const at = row.search(/ [\d?–]/);
      return at < 0 ? [row, ''] : [row.slice(0, at), row.slice(at + 1)];
    })
  );
}
