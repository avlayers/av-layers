import { installExclusivePanels, routeOpen, routeAside, glideOpen, packsOpen, reportPanel } from './exclusive-panels';
import { signal } from '@preact/signals';
import { describe, expect, it } from 'vitest';

function setup() {
  const point = signal({ open: false });
  const calls: string[] = [];
  let encoded: string | null = null;
  const route = {
    suspend(push?: boolean) {
      const back = encoded;
      calls.push(`suspend:${push}`);
      encoded = null;
      reportPanel('route', false);
      return (fit?: boolean) => {
        calls.push(`resume:${back}:${fit}`);
        encoded = back;
        reportPanel('route', true);
      };
    }
  };
  const controller = new AbortController();
  reportPanel('route', false); reportPanel('packs', false); reportPanel('glide', false);
  const packs = { close() { calls.push('close-packs'); reportPanel('packs', false); } };
  const glide = { close() { calls.push('close-glide'); reportPanel('glide', false); } };
  const panels = installExclusivePanels({ view: { point } }, { close: () => { calls.push('close-point'); point.value = { open: false }; } }, route, packs, controller.signal, glide);
  const openRoute = (value: string) => { encoded = value; reportPanel('route', true); };
  return { point, calls, openRoute, clearAside: panels.clearAside, stop: () => controller.abort() };
}

describe('exclusive panels', () => {
  it('suspends edits without a history entry while inspecting a point', () => {
    const { point, calls, openRoute, stop } = setup();
    openRoute('abc');
    point.value = { open: true };
    point.value = { open: false };
    expect(calls).toEqual(['suspend:false', 'resume:abc:false']);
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
    expect(calls).toEqual(['suspend:false']);
    expect(routeOpen.value).toBe(false);
    point.value = { open: false };
    expect(calls).toEqual(['suspend:false', 'resume:abc:false']);
    expect(routeOpen.value).toBe(true);
    stop();
  });

  it('lets the route win when both open together, and forgets a route the pilot reopened', () => {
    const { point, calls, openRoute, stop } = setup();
    openRoute('abc');
    point.value = { open: true };
    openRoute('def');
    expect(calls).toEqual(['suspend:false', 'close-point']);
    point.value = { open: false };
    expect(calls).toEqual(['suspend:false', 'close-point']);
    stop();
  });

  it('closes the forecast when the download view opens', () => {
    const { point, calls, stop } = setup();
    point.value = { open: true };
    reportPanel('packs', true);
    expect(calls).toEqual(['close-point']);
    expect(packsOpen.value).toBe(true);
    stop();
  });

  it('sets the route aside for the download view and brings it back when it closes', () => {
    const { calls, openRoute, stop } = setup();
    openRoute('abc');
    reportPanel('packs', true);
    expect(routeOpen.value).toBe(false);
    reportPanel('packs', false);
    expect(calls).toEqual(['suspend:false', 'resume:abc:false']);
    expect(routeOpen.value).toBe(true);
    stop();
  });

  it('closes the download view when a forecast opens, keeping the route set aside under it', () => {
    const { point, calls, openRoute, stop } = setup();
    openRoute('abc');
    reportPanel('packs', true);
    point.value = { open: true };
    expect(packsOpen.value).toBe(false);
    expect(routeOpen.value).toBe(false);
    point.value = { open: false };
    expect(calls).toEqual(['suspend:false', 'close-packs', 'resume:abc:false']);
    stop();
  });

  it('closes the download view when the route opens', () => {
    const { calls, openRoute, stop } = setup();
    reportPanel('packs', true);
    openRoute('abc');
    expect(calls).toEqual(['close-packs']);
    expect(routeOpen.value).toBe(true);
    stop();
  });

  it('actually closes Glide when switching to Route, Packs, or Point instead of leaving a zombie Glide behind', () => {
    const { point, calls, openRoute, stop } = setup();
    reportPanel('glide', true);
    openRoute('abc');
    expect(calls).toEqual(['close-glide']);
    expect(glideOpen.value).toBe(false);
    expect(routeOpen.value).toBe(true);

    reportPanel('route', false);
    expect(glideOpen.value).toBe(false);

    reportPanel('glide', true);
    reportPanel('packs', true);
    expect(glideOpen.value).toBe(false);
    reportPanel('packs', false);
    expect(glideOpen.value).toBe(false);

    reportPanel('glide', true);
    point.value = { open: true };
    expect(glideOpen.value).toBe(false);
    point.value = { open: false };
    expect(glideOpen.value).toBe(false);
    stop();
  });

  it('forgets the route an open point covered when the page is destroyed', () => {
    const { point, calls, openRoute, stop } = setup();
    openRoute('abc');
    point.value = { open: true };
    expect(routeAside.value).toBe(true);
    stop();
    point.value = { open: false };
    expect(routeAside.value).toBe(false);
    expect(calls).toEqual(['suspend:false']);
  });

  it('does not resurrect a suspended route after clearAside is called on popstate', () => {
    const { point, calls, openRoute, clearAside, stop } = setup();
    openRoute('abc');
    point.value = { open: true };
    clearAside();
    point.value = { open: false };
    expect(calls).toEqual(['suspend:false']);
    expect(routeOpen.value).toBe(false);
    stop();
  });
});
