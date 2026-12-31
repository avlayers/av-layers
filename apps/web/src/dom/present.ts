/** Finds an element of the current screen. Parts that a draw has removed stay on the page, with `data-leaving`, until they have faded out. */
export const findPresent = (root: ParentNode, selector: string): HTMLElement | null =>
  root.querySelector<HTMLElement>(`${selector}:not([data-leaving])`);
