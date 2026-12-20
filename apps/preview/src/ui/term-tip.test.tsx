// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDismissStack } from '../app/dismiss-stack';
import { TERMS } from '../content/term-glossary';
import { TermTip } from './term-tip';

let host: HTMLDivElement | null = null;
let abort: AbortController | null = null;

afterEach(() => {
  if (host) { render(null, host); host.remove(); host = null; }
  abort?.abort(); abort = null;
});

async function flush() {
  await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 10));
}

describe('TermTip', () => {
  it('names an icon while the glossary loads and after an offline first tap', async () => {
    vi.resetModules();
    vi.doMock('../content/term-glossary', () => { throw new Error('offline'); });
    try {
      const { TermTip } = await import('./term-tip');
      host = document.createElement('div');
      document.body.append(host);
      render(<TermTip term="sheared" ariaLabel="Sheared lift"><svg /></TermTip>, host);
      const details = host.querySelector('details')!;
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
      expect(details.querySelector('strong')?.textContent).toBe('Sheared lift');
      await flush();
      expect(details.querySelector('strong')?.textContent).toBe('Sheared lift');
      expect(details.querySelector('.term-tip-body span')?.textContent).toBe('Unavailable offline');
    } finally {
      vi.doUnmock('../content/term-glossary');
    }
  });

  it('loads and displays plain-language text on toggle and dismisses via dismiss-stack', async () => {
    host = document.createElement('div');
    document.body.append(host);
    abort = new AbortController();
    const stack = createDismissStack(document, abort.signal);

    render(<TermTip term="dry-top">Dry top</TermTip>, host);
    const details = host.querySelector<HTMLDetailsElement>('details.pop.term-tip')!;
    const summary = details.querySelector<HTMLElement>('summary')!;
    expect(summary.textContent).toBe('Dry top');
    expect(summary.getAttribute('aria-label')).toBeNull();

    // Open the disclosure and fire toggle as browsers do.
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    await flush();

    const body = details.querySelector<HTMLElement>('.term-tip-body')!;
    expect(body.getAttribute('role')).toBe('region');
    expect(body.textContent).toContain(TERMS['dry-top'].label);
    expect(body.textContent).toContain(TERMS['dry-top'].plain);

    // Pressing Escape / closeTop via dismiss-stack closes the popover.
    expect(stack.closeTop(body)).toBe(true);
    expect(details.open).toBe(false);
  });

  it('closes an open TermTip when pressing outside via dismiss-stack', async () => {
    host = document.createElement('div');
    const outside = document.createElement('button');
    document.body.append(host, outside);
    abort = new AbortController();
    const stack = createDismissStack(document, abort.signal);

    render(<TermTip term="sheared" class="point-sheared" ariaLabel="Explain Sheared">Sheared</TermTip>, host);
    const details = host.querySelector<HTMLDetailsElement>('details.pop.term-tip')!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    await flush();

    expect(details.querySelector('summary')?.classList.contains('point-sheared')).toBe(true);
    expect(stack.pressOutside(outside)).toBe(true);
    expect(details.open).toBe(false);
    outside.remove();
  });
});
