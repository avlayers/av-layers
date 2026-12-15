import { signal } from '@preact/signals';
import { describe, expect, it } from 'vitest';
import { installExclusivePanels } from './exclusive-panels';
import { packsOpen } from './pack-wiring';
import { routeOpen } from './route-wiring';

function setup(suspend = false) {
  const point = signal({ open: false });
  const calls: string[] = [];
  let encoded: string | null = null;
  const route = {
    encoded: () => encoded,
    suspend: suspend ? (push?: boolean) => { calls.push(`suspend:${push}`); encoded = null; routeOpen.value = false; return undefined; } : undefined,
    restore(next: string | null) { calls.push(`restore:${next}`); encoded = next; routeOpen.value = next !== null; }
  };
  const controller = new AbortController();
  routeOpen.value = false; packsOpen.value = false;
  const packs = { close() { calls.push('close-packs'); packsOpen.value = false; } };
  installExclusivePanels({ view: { point } }, { close: () => { calls.push('close-point'); point.value = { open: false }; } }, route, packs, () => calls.push('url'), controller.signal);
  const openRoute = (value: string) => { encoded = value; routeOpen.value = true; };
  return { point, calls, openRoute, stop: () => controller.abort() };
}

describe('exclusive panels', () => {
  it('suspends edits without a history entry while inspecting a point', () => {
    const { point, calls, openRoute, stop } = setup(true);
    openRoute('abc');
    point.value = { open: true };
    point.value = { open: false };
    expect(calls).toEqual(['suspend:false', 'restore:abc', 'url']);
    stop();
  });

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

  it('closes the forecast when the download view opens', () => {
    const { point, calls, stop } = setup();
    point.value = { open: true };
    packsOpen.value = true;
    expect(calls).toEqual(['close-point']);
    expect(packsOpen.value).toBe(true);
    stop();
  });

  it('sets the route aside for the download view and brings it back when it closes', () => {
    const { calls, openRoute, stop } = setup();
    openRoute('abc');
    packsOpen.value = true;
    expect(routeOpen.value).toBe(false);
    packsOpen.value = false;
    expect(calls).toEqual(['restore:null', 'restore:abc', 'url']);
    expect(routeOpen.value).toBe(true);
    stop();
  });

  it('closes the download view when a forecast opens, keeping the route set aside under it', () => {
    const { point, calls, openRoute, stop } = setup();
    openRoute('abc');
    packsOpen.value = true;
    point.value = { open: true };
    expect(packsOpen.value).toBe(false);
    expect(routeOpen.value).toBe(false);
    point.value = { open: false };
    expect(calls).toEqual(['restore:null', 'close-packs', 'restore:abc', 'url']);
    stop();
  });

  it('closes the download view when the route opens', () => {
    const { calls, openRoute, stop } = setup();
    packsOpen.value = true;
    openRoute('abc');
    expect(calls).toEqual(['close-packs']);
    expect(routeOpen.value).toBe(true);
    stop();
  });
});
