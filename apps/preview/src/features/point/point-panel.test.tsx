import { render } from 'preact';
import { Window } from 'happy-dom';
import { describe, expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import type { PreviewCommands } from '../../app/preview-commands';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { PointPanel } from './point-panel';

function sampleBuild(model: string, cycle: string, forcingCycle?: string): PinnedBuild {
  return {
    buildId: `${model}-${cycle}`,
    manifest: { model, cycle, source: forcingCycle ? { forcingCycle } : {} }
  } as unknown as PinnedBuild;
}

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
      const collapsePoint = vi.fn(), closePoint = vi.fn(), shareView = vi.fn();
      const commands = {
        collapsePoint, closePoint, shareView, togglePointFull: vi.fn(), toggleSaved: vi.fn(),
        retryPacks: vi.fn(), selectReference: vi.fn(), refreshPointDiagnostics: vi.fn()
      } as unknown as PreviewCommands;

      render(<PointPanel store={store} commands={commands} />, host);

      const settings = host.querySelector<HTMLDetailsElement>('#point-card > #point-settings')!;
      settings.querySelector<HTMLDetailsElement>('#point-build-details')!.open = true;
      expect(settings.open).toBe(false);

      const shareBtn = host.querySelector<HTMLButtonElement>('#point-card-share');
      expect(shareBtn).not.toBeNull();
      shareBtn?.click();
      expect(shareView).toHaveBeenCalledOnce();

      const backBtn = host.querySelector<HTMLButtonElement>('#point-card-back');
      expect(backBtn).not.toBeNull();
      expect(backBtn?.getAttribute('aria-label')).toBe('Back to point card');
      backBtn?.click();
      expect(collapsePoint).toHaveBeenCalledOnce();
      host.querySelector<HTMLElement>('.point-head-drag')!.click();
      expect(collapsePoint).toHaveBeenCalledTimes(2);
      expect(closePoint).not.toHaveBeenCalled();

      host.querySelector<HTMLButtonElement>('#point-card-close')?.click();
      expect(closePoint).toHaveBeenCalledOnce();

      const launchLink = [...host.querySelectorAll('a')].find(a => a.textContent === 'Launch page');
      expect(launchLink).not.toBeUndefined();
      expect(launchLink?.getAttribute('target')).toBe('_blank');
      expect(launchLink?.getAttribute('rel')).toBe('noopener');
    } finally {
      render(null, host);
      await win.happyDOM.close();
    }
  });

  it('names the model and run beside the coordinates only while full screen', async () => {
    const win = new Window();
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', win.document);
    const host = document.createElement('div');
    document.body.append(host);
    try {
      const store = createPreviewStore(createStartup('', null, false).initial);
      const iconEu = sampleBuild('icon-eu', '2026-12-18T06:00:00Z');
      store.writer.forecast({ build: iconEu, expired: false });
      store.writer.point({
        open: true, expanded: true, full: false, location: '45.81°N 6.25°E',
        seriesBuild: iconEu
      });
      const commands = {
        collapsePoint: vi.fn(), closePoint: vi.fn(), togglePointFull: vi.fn(), toggleSaved: vi.fn(),
        retryPacks: vi.fn(), selectReference: vi.fn(), refreshPointDiagnostics: vi.fn()
      } as unknown as PreviewCommands;

      render(<PointPanel store={store} commands={commands} />, host);
      expect(host.querySelector('.point-info-model')).toBeNull();

      store.writer.point({ full: true });
      render(<PointPanel store={store} commands={commands} />, host);
      expect(host.querySelector('#point-info-trigger .point-info-coords')?.textContent).toBe('45.81°N 6.25°E');
      expect(host.querySelector('#point-info-trigger .point-info-model')?.textContent).toBe('ICON-EU · 06Z');

      // Regional WRF names its forcing run cycle rather than its spin-up build cycle.
      store.writer.point({ seriesBuild: sampleBuild('wrf-va-1km', '2026-12-18T12:00:00Z', '2026-12-18T06:00:00Z') });
      render(<PointPanel store={store} commands={commands} />, host);
      expect(host.querySelector('#point-info-trigger .point-info-model')?.textContent).toBe('WRF-NOVA · 06Z');

      // Without a live build, no model label renders.
      store.writer.forecast({ build: iconEu, expired: true });
      store.writer.point({ seriesBuild: null });
      render(<PointPanel store={store} commands={commands} />, host);
      expect(host.querySelector('.point-info-model')).toBeNull();
    } finally {
      render(null, host);
      await win.happyDOM.close();
    }
  });
});
