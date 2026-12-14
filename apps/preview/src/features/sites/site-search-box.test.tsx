import { expect, it, vi } from 'vitest';
import { render } from 'preact';
import { Window } from 'happy-dom';
import { SiteSearch } from './site-search-box';

it('clarifies the search placeholder as "Launch, city, or lat, lon"', async () => {
  const win = new Window(), prevDoc = globalThis.document;
  globalThis.document = win.document as unknown as Document;
  const host = document.createElement('div');
  document.body.appendChild(host);
  try {
    render(
      <SiteSearch
        units="metric"
        disabled={false}
        onPrepare={vi.fn(async () => true)}
        onFind={vi.fn(() => [])}
        onMarks={vi.fn(() => null)}
        onLocate={vi.fn()}
        onOpen={vi.fn()}
      />,
      host
    );
    host.querySelector<HTMLButtonElement>('#site-search-open')!.click();
    await vi.waitFor(() => {
      const input = host.querySelector<HTMLInputElement>('input[type="search"]');
      expect(input?.placeholder).toBe('Launch, city, or lat, lon');
    });
  } finally {
    render(null, host);
    globalThis.document = prevDoc;
    void win.happyDOM.close();
  }
});
