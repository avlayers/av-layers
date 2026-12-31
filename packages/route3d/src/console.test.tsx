// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dismissMenuOn, glideRatio, Route3DConsole } from './console.tsx';
import type { Route3DAnchor } from './contract.ts';

const hour = (id: string, metres: number): Route3DAnchor => ({ id, kind: 'turnpoint', label: id, sub: '', metres, tone: 'ok' });
const host = document.createElement('div');
document.body.append(host);

function show(over: { onAct?: (text: string) => void } = {}) {
  act(() => {
    render(
      <Route3DConsole
        isPoint
        width={600}
        anchors={[{ ...hour('overview', 0), kind: 'overview' }, hour('h10', 0), hour('h11', 100), hour('h12', 200)]}
        activeAnchor="overview"
        metres={120}
        telemetry={null}
        readout={() => {
          throw new Error('no telemetry');
        }}
        playing={false}
        speedX={32}
        cameraMode="overview"
        quality="medium"
        liftOn
        basemap="satellite"
        hasSatellite={false}
        menu={null}
        icon={() => null}
        onAct={over.onAct}
      />,
      host
    );
  });
}

it('reads the glide ratio over the ground, and none in level flight or a climb', () => {
  expect(glideRatio({ groundSpeedMps: 9, varioMps: -1.2 })).toBeCloseTo(7.5);
  expect([0.8, 0, -0.05].map(varioMps => glideRatio({ groundSpeedMps: 9, varioMps }))).toEqual([null, null, null]);
});

describe('Route3DConsole', () => {
  afterEach(() => render(null, host));

  it('marks the hour nearest the playhead on open', () => {
    show();
    const on = [...host.querySelectorAll('.r3d-hour[data-on]')].map(b => b.textContent);
    expect(on).toEqual(['h11']);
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
