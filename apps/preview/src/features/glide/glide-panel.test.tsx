import { Window } from 'happy-dom';
import { render } from 'preact';
import { expect, it, vi } from 'vitest';
import { GlidePanel } from './glide-panel';

it('shows the chosen launch directly and keeps the wing controls behind one button', async () => {
  const win = new Window();
  vi.stubGlobal('document', win.document);
  const host = document.createElement('div');
  const at = { name: 'North ridge', lat: 46, lon: 6 };
  const onForecast = vi.fn(), onChange = vi.fn();
  const settings = { ratio: 8, speedKmh: 36, extraM: 10, extraSinkMs: 0.5 };
  try {
    render(<GlidePanel at={at} settings={settings} ground={800} minArrival={0} mode="Forecast" pinned={false}
      units="metric" hit={null} status={null} returning={false} pending={false} onForecast={onForecast}
      onChange={onChange} onMinimum={vi.fn()} onClose={vi.fn()} onMode={vi.fn()} onProbe={vi.fn()}
      onRetry={vi.fn()} onRelease={vi.fn()} onFit={vi.fn()} />, host);
    expect(host.textContent).toContain(at.name);
    expect(host.querySelector('select, input')).toBeNull();
    host.querySelector<HTMLButtonElement>('[aria-label="Launch forecast"]')!.click();
    expect(onForecast).toHaveBeenCalledWith(at);
    host.querySelector<HTMLButtonElement>('[aria-label="Wing settings"]')!.click();
    await Promise.resolve();
    expect(host.textContent).toContain('1.75 m/s');
    const slider = host.querySelector<HTMLInputElement>('[aria-label="Extra sink"]')!;
    slider.value = '0';
    slider.dispatchEvent(new win.Event('input') as unknown as Event);
    expect(onChange).toHaveBeenCalledWith({ ...settings, extraSinkMs: 0 });
  } finally {
    render(null, host);
    vi.unstubAllGlobals();
    await win.happyDOM.close();
  }
});
