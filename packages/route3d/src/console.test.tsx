// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dismissMenuOn, Route3DConsole, type Route3DMenu } from './console.tsx';
import type { Route3DAnchor, Route3DTelemetry } from './contract.ts';

const hour = (id: string, metres: number): Route3DAnchor => ({ id, kind: 'turnpoint', label: id, sub: '', metres, tone: 'ok' });
const host = document.createElement('div');
document.body.append(host);

function show(over: { onAct?: (text: string) => void; flight?: Route3DTelemetry; width?: number; menu?: Route3DMenu } = {}) {
  act(() => {
    render(
      <Route3DConsole
        isPoint={!over.flight}
        width={over.width ?? 1000}
        anchors={[{ ...hour('overview', 0), kind: 'overview' }, hour('h10', 0), hour('h11', 100), hour('h12', 200)]}
        activeAnchor="overview"
        metres={120}
        telemetry={over.flight ?? null}
        readout={() => ({
          clock: '10:00', speed: '32', speedUnit: 'km/h', course: 'N', vario: '-1.2', varioUnit: 'm/s', alt: '2,000', altUnit: 'm',
          agl: '1,000', wind: null, windFrom: null, gust: null
        })}
        playing={false}
        speedX={32}
        cameraMode="overview"
        quality="medium"
        liftOn
        basemap="satellite"
        hasSatellite={false}
        menu={over.menu ?? null}
        icon={() => null}
        onAct={over.onAct}
      />,
      host
    );
  });
}

const flight: Route3DTelemetry = {
  timeMs: 0, metres: 0, altM: 2000, groundM: 1000, aglM: 1000, groundSpeedMps: 9, headingDeg: 0, courseDeg: 0,
  varioMps: -1.2, glideRatio: 7.5, windSpeedMps: null, windFromDeg: null, phase: 'glide', verdict: 'ok'
};

describe('Route3DConsole', () => {
  afterEach(() => render(null, host));

  it('marks the hour nearest the playhead on open', () => {
    show();
    const on = [...host.querySelectorAll('.r3d-hour[data-on]')].map(b => b.textContent);
    expect(on).toEqual(['h11']);
  });

  it('reads the glide ratio and ground speed of a flight, and no climb', () => {
    show({ flight });
    const text = () => [host.querySelector('[title="Glide ratio over ground"]')?.textContent, host.querySelector('[title="Ground speed"]')?.textContent];
    expect(text()).toEqual(['7.5L/D', '32km/h N']);
    expect([...host.querySelectorAll('.r3d-metrics > span')].map(e => (e as HTMLElement).title).slice(0, 3)).toEqual(['Altitude', 'Glide ratio over ground', 'Ground speed']);
    expect(host.querySelector('[title="Climb"]')).toBeNull();
    show({ flight: { ...flight, glideRatio: null } });
    expect(text()).toEqual([undefined, '32km/h N']);
  });

  it('folds the controls on a narrow view, and remembers how the pilot left them', () => {
    const onAct = vi.fn();
    const has = () => host.querySelector('.r3d-controls') !== null;
    const fold = () => act(() => host.querySelector<HTMLButtonElement>('.r3d-fold')!.click());
    show({ flight, width: 360 });
    expect(has()).toBe(false);
    fold();
    expect(has()).toBe(true);
    render(null, host);
    show({ flight, width: 360, menu: 'options', onAct });
    expect(has()).toBe(true);
    fold();
    expect([has(), onAct.mock.calls]).toEqual([false, [['relief-menu:options']]]);
    fold();
  });

  it('shortens Turnpoints to TPs where the row has no room for it, and still names it in full', () => {
    const button = () => {
      if (!host.querySelector('.r3d-controls')) act(() => host.querySelector<HTMLButtonElement>('.r3d-fold')!.click());
      const own = host.querySelector('[data-act="relief-menu:turnpoints"]')!;
      return [own.textContent, own.getAttribute('aria-label')];
    };
    show({ flight, width: 320 });
    expect(button()).toEqual(['TPs', 'Turnpoints']);
    show({ flight, width: 360 });
    expect(button()).toEqual(['Turnpoints', 'Turnpoints']);
  });

  it('closes the popover on Escape and keeps the key from the app', () => {
    const onCloseMenu = vi.fn();
    const appKeys = vi.fn();
    document.addEventListener('keydown', appKeys);
    const stop = dismissMenuOn(host, () => true, onCloseMenu);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    stop();
    document.removeEventListener('keydown', appKeys);
    expect([onCloseMenu.mock.calls.length, appKeys.mock.calls.length]).toEqual([1, 0]);
  });

  it('leaves Escape to the app with no popover open, and hands taps to onAct', () => {
    const appKeys = vi.fn();
    const onAct = vi.fn();
    document.addEventListener('keydown', appKeys);
    show({ onAct });
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.removeEventListener('keydown', appKeys);
    act(() => host.querySelector<HTMLButtonElement>('.r3d-hour')!.click());
    expect([appKeys.mock.calls.length, onAct.mock.calls]).toEqual([1, [['relief-anchor:h10']]]);
  });
});
