import { signal } from '@preact/signals';
import { describe, expect, it } from 'vitest';
import { installExclusivePanels } from './exclusive-panels';
import { routeOpen } from './route-wiring';

function setup() {
  const point = signal({ open: false });
  const calls: string[] = [];
  let encoded: string | null = null;
  const route = {
    encoded: () => encoded,
    restore(next: string | null) { calls.push(`restore:${next}`); encoded = next; routeOpen.value = next !== null; }
  };
  const controller = new AbortController();
  routeOpen.value = false;
  installExclusivePanels({ view: { point } }, { close: () => { calls.push('close-point'); point.value = { open: false }; } }, route, () => calls.push('url'), controller.signal);
  const openRoute = (value: string) => { encoded = value; routeOpen.value = true; };
  return { point, calls, openRoute, stop: () => controller.abort() };
}

describe('exclusive panels', () => {
  it('closes the forecast when the route opens', () => {
    const { point, calls, openRoute, stop } = setup();
    point.value = { open: true };
    openRoute('abc');
    expect(calls).toEqual(['close-point']);
    expect(point.value.open).toBe(false);
    stop();
  });

  it('sets the route aside for a forecast and brings it back when the forecast closes', () => {
    const { point, calls, openRoute, stop } = setup();
    openRoute('abc');
    point.value = { open: true };
    expect(calls).toEqual(['restore:null']);
    expect(routeOpen.value).toBe(false);
    point.value = { open: false };
    expect(calls).toEqual(['restore:null', 'restore:abc', 'url']);
    expect(routeOpen.value).toBe(true);
    stop();
  });

  it('lets the route win when both open together, and forgets a route the pilot reopened', () => {
    const { point, calls, openRoute, stop } = setup();
    openRoute('abc');
    point.value = { open: true };
    openRoute('def');
    expect(calls).toEqual(['restore:null', 'close-point']);
    point.value = { open: false };
    expect(calls).toEqual(['restore:null', 'close-point']);
    stop();
  });
});
