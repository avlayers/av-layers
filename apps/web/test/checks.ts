/** The rows of the meteogram as text, by name. */
export function checksOf(root: HTMLElement): Readonly<Record<string, string>> {
  const label = root
    .querySelector('[data-section=meteogram] svg[aria-label^="Meteogram at"]')!
    .getAttribute('aria-label')!;
  const rows = label.slice(label.indexOf(': ') + 2).split('; ');
  return Object.fromEntries(rows.map(row => row.split(': ')));
}
