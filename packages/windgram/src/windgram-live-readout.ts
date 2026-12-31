// Accessible host labelling and the polite live readout written beside a mounted chart.

/** Labels the host and readout for assistive tech; the returned function restores their original attributes. */
export function bindAccessibleHost(host: HTMLElement, readout: HTMLElement | null, interactionLabel: string): () => void {
  const originalAttributes = new Map(['tabindex', 'role', 'aria-label', 'aria-describedby'].map((key) => [key, host.getAttribute(key) ?? null]));
  const readoutAttributes = new Map(['role', 'aria-live', 'aria-atomic'].map((key) => [key, readout?.getAttribute(key) ?? null]));
  host.tabIndex = 0;
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', interactionLabel);
  if (readout?.id) host.setAttribute('aria-describedby', readout.id);
  readout?.setAttribute('role', 'status');
  readout?.setAttribute('aria-live', 'polite');
  readout?.setAttribute('aria-atomic', 'true');
  return () => {
    for (const [name, value] of originalAttributes) {
      if (value === null) host.removeAttribute(name);
      else host.setAttribute(name, value);
    }
    for (const [name, value] of readoutAttributes) {
      if (value === null) readout?.removeAttribute(name);
      else readout?.setAttribute(name, value);
    }
  };
}
