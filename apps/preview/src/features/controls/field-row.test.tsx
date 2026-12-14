import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { Window } from 'happy-dom';
import { renderToString } from 'preact-render-to-string';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import type { PreviewCommands } from '../../app/preview-commands';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { layerOptions } from '../forecast/forecast-model';
import { FieldRow } from './field-row';

/** The Field row for a build with `layers` and Terrain and wave on. */
function row(layers: Parameters<typeof fixtureBuild>[0] & object, strip: boolean): string {
  const build = fixtureBuild(layers);
  build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  if (strip) delete (build.manifest.descriptors.layers as Partial<typeof build.manifest.descriptors.layers>)['bl-w'];
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build, layers: layerOptions(build), selectedFrame: build.manifest.frames[0]!.id! });
  store.writer.intent({ terrainWave: true });
  return renderToString(<FieldRow store={store} commands={{} as PreviewCommands} />);
}
const ramp = (html: string) => /data-field="bl-convergence"[^>]*>.*?<\/button>/.exec(html)![0].includes('field-ramp');

it('keys Convergence on a build from before the all-motion layer', () => {
  expect(ramp(row({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] }, true))).toBe(true);
  expect(ramp(row({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence', 'bl-w'] }, false))).toBe(true);
});

it('shows Terrain and wave and Ascent only only while Convergence is the Field', () => {
  const html = (layer: 'bl-convergence' | null) => {
    const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence', 'bl-w'] });
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, layers: layerOptions(build), selectedFrame: build.manifest.frames[0]!.id! });
    store.writer.intent({ requestedLayer: layer, customLayer: layer });
    return renderToString(<FieldRow store={store} commands={{} as PreviewCommands} />);
  };
  expect(['toggle-all-motion', 'toggle-ascent'].map(id => html('bl-convergence').includes(id))).toEqual([true, true]);
  expect(['toggle-all-motion', 'toggle-ascent'].map(id => html(null).includes(id))).toEqual([false, false]);
});

describe('a tap on the Field row', () => {
  let win: Window, host: HTMLElement, prevDoc: Document;
  beforeEach(() => {
    win = new Window(); prevDoc = globalThis.document;
    globalThis.document = win.document as unknown as Document;
    host = document.createElement('div');
    document.body.appendChild(host);
  });
  afterEach(() => {
    render(null, host);
    globalThis.document = prevDoc;
    vi.useRealTimers();
    void win.happyDOM.close();
  });

  /** The row for a build with Lift and Climb, Climb chosen unless `chosen` says otherwise. */
  const mount = (chosen: 'lift' | 'thermal-velocity' | 'star-rating' = 'thermal-velocity') => {
    const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'] });
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, layers: layerOptions(build), selectedFrame: build.manifest.frames[0]!.id! });
    // A chosen Field the build lacks stays chosen; the build draws Lift.
    store.writer.intent(chosen === 'lift' ? { requestedLayer: null, customLayer: null }
      : chosen === 'star-rating' ? { requestedLayer: 'star-rating', customLayer: null } : { requestedLayer: chosen, customLayer: chosen });
    const commands = { selectLayer: vi.fn(), prepareLayer: vi.fn() };
    render(<FieldRow store={store} commands={commands as unknown as PreviewCommands} />, host);
    return commands;
  };
  const button = (field: string) => host.querySelector<HTMLButtonElement>(`[data-field="${field}"]`)!;
  const pointer = (target: HTMLElement, type: string) => target.dispatchEvent(new win.PointerEvent(type, { pointerType: 'touch', bubbles: true }) as unknown as Event);
  const tap = async (field: string) => {
    const target = button(field);
    pointer(target, 'pointerdown'); pointer(target, 'pointerup'); target.click();
    await flush();
  };
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  const card = () => host.querySelector('.field-row-card');

  it('shows the chosen Field\'s card on a touch tap and hides it on the next, without choosing again', async () => {
    const commands = mount();
    await tap('thermal-velocity');
    expect(card()?.querySelector('.hover-card-title')?.textContent).toBe(button('thermal-velocity').getAttribute('aria-label'));
    await tap('thermal-velocity');
    expect(card()).toBeNull();
    expect(commands.selectLayer).not.toHaveBeenCalled();
  });

  it('says what the chosen Dry top Field shows, with no empty line', async () => {
    mount('lift');
    expect(button('lift').getAttribute('aria-pressed')).toBe('true');
    await tap('lift');
    expect([...card()!.querySelectorAll('.hover-card-detail')].map(item => item.textContent)).toEqual(['Top of usable lift']);
  });

  it('keeps a mouse click on the chosen Field quiet', async () => {
    const commands = mount();
    button('thermal-velocity').click();
    await flush();
    expect(card()).toBeNull();
    expect(commands.selectLayer).not.toHaveBeenCalled();
  });

  it('chooses another Field on a tap and closes an open card', async () => {
    const commands = mount();
    await tap('thermal-velocity');
    expect(card()).not.toBeNull();
    await tap('lift');
    expect(commands.selectLayer).toHaveBeenCalledWith('lift');
    expect(card()).toBeNull();
  });

  it('chooses nothing after a long press, which shows the card', async () => {
    const commands = mount();
    vi.useFakeTimers();
    const target = button('lift');
    pointer(target, 'pointerdown');
    vi.advanceTimersByTime(400);
    pointer(target, 'pointerup'); target.click();
    vi.useRealTimers();
    await flush();
    expect(card()).not.toBeNull();
    expect(commands.selectLayer).not.toHaveBeenCalled();
  });

  it('says why a chosen Field this model lacks is not drawn', async () => {
    mount('star-rating');
    await tap('star-rating');
    expect(card()?.querySelector('.hover-card-blocked')?.textContent).toMatch(/^Not in GFS; showing \w/);
  });
});

it('marks unavailable clouds and rain toggles as elsewhere while preserving NO_WIND blocking', () => {
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl'] });
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build, layers: layerOptions(build), selectedFrame: build.manifest.frames[0]!.id! });
  store.writer.intent({ cloudsVisible: true, rainVisible: true, windVisible: true });
  store.writer.wind({ supported: false });
  store.writer.notices({ skyStatus: { clouds: 'unavailable', rain: 'unavailable' } });
  const html = renderToString(<FieldRow store={store} commands={{} as PreviewCommands} />);
  expect(/id="toggle-clouds"[^>]*data-elsewhere(?:\s|=|>)/.test(html)).toBe(true);
  expect(/id="toggle-rain"[^>]*data-elsewhere(?:\s|=|>)/.test(html)).toBe(true);
  expect(/id="toggle-wind"[^>]*aria-disabled="true"/.test(html)).toBe(true);
  expect(/id="toggle-wind"[^>]*No wind in this model/.test(html)).toBe(true);
});
