import { render } from 'preact';
import { Window } from 'happy-dom';
import { describe, expect, it, vi } from 'vitest';
import type { PreviewCommands } from '../../app/preview-commands';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { PointPanel } from './point-panel';

describe('PointPanel', () => {
  it('renders a Back-to-Card button, keeps Close direct, and opens Launch page in a new tab', async () => {
    const win = new Window();
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', win.document);
    const host = document.createElement('div');
    document.body.append(host);
    try {
      const store = createPreviewStore(createStartup('', null, false).initial);
      store.writer.point({
        open: true, expanded: true, location: 'Col de la Forclaz',
        at: { lat: 45.8142, lon: 6.247 },
        site: { lat: 45.8142, lon: 6.247, altitude: 1250 }
      });
      const collapsePoint = vi.fn(), closePoint = vi.fn();
      const commands = {
        collapsePoint, closePoint, togglePointFull: vi.fn(), toggleSaved: vi.fn(),
        retryPacks: vi.fn(), selectReference: vi.fn(), refreshPointDiagnostics: vi.fn()
      } as unknown as PreviewCommands;

      render(<PointPanel store={store} commands={commands} />, host);

      const backBtn = host.querySelector<HTMLButtonElement>('#point-card-back');
      expect(backBtn).not.toBeNull();
      expect(backBtn?.getAttribute('aria-label')).toBe('Back to point card');
      backBtn?.click();
      expect(collapsePoint).toHaveBeenCalledOnce();
      expect(closePoint).not.toHaveBeenCalled();

      host.querySelector<HTMLButtonElement>('#point-card-close')?.click();
      expect(closePoint).toHaveBeenCalledOnce();

      const launchLink = [...host.querySelectorAll('a')].find(a => a.textContent === 'Launch page');
      expect(launchLink).not.toBeUndefined();
      expect(launchLink?.getAttribute('target')).toBe('_blank');
      expect(launchLink?.getAttribute('rel')).toBe('noopener');
    } finally {
      render(null, host);
      vi.unstubAllGlobals();
      await win.happyDOM.close();
    }
  });
});
