import { routeOpen } from './exclusive-panels';
import { expect, it, vi } from 'vitest';
import type { RoutePlannerModule, RouteWiring } from '../features/route/route-types';
import type { PreviewContext } from './context';
import { createRouteWiring } from './route-wiring';

const encoded = '_p~iF~ps|U_ulLnnqC';
const link = { routeControlled: true, routeAt: '2026-12-19T02:00:00.000Z', routeSpeed: 20, routeSpeedMode: 'air' as const, validTime: '2026-12-19T03:00:00.000Z' };

function setup() {
  let load!: (module: RoutePlannerModule) => void, fail!: () => void;
  const session = { encoded: () => 'session', briefing: () => ({ routeAt: null }), restore: vi.fn() } as unknown as RouteWiring;
  const hint = vi.fn();
  const route = createRouteWiring({ aborted: () => false } as unknown as PreviewContext, { writeUrl: () => false }, {
    root: {} as HTMLElement, hint, snap: () => null, launch: () => null, selectFrame() {}, openPoint() {}, closePoint() {},
    load: () => new Promise<RoutePlannerModule>((resolve, reject) => {
      load = resolve; fail = () => reject(new Error('offline'));
    })
  } as unknown as Parameters<typeof createRouteWiring>[2]);
  return { route, session, hint, load: () => load({ createRouteSession: () => session } as unknown as RoutePlannerModule), fail: () => fail() };
}

it('keeps a linked route and its briefing in the URL while the planner loads, then hands over to the session', async () => {
  const { route, session, load } = setup();
  const restored = route.restore(encoded, false, link);
  expect(route.encoded()).toBe(encoded);
  expect(route.briefing()).toEqual({ routeControlled: true, routeAt: link.routeAt, routeSpeed: 20, routeSpeedMode: 'air' });
  load();
  await restored;
  expect(session.restore).toHaveBeenCalledWith(encoded, false, link);
  expect(route.encoded()).toBe('session');
});

it('drops the linked route when Back closes it or the planner fails to load', async () => {
  const closed = setup();
  const restored = closed.route.restore(encoded, true, link);
  closed.route.restore(null, false);
  expect(closed.route.encoded()).toBeNull();
  closed.load();
  await restored;
  expect(closed.session.restore).not.toHaveBeenCalled();

  const failed = setup();
  const pending = failed.route.restore(encoded, true, link);
  failed.fail();
  await pending;
  expect(failed.route.encoded()).toBeNull();
  expect(failed.hint).toHaveBeenCalled();
});

it('leaves Glide\'s hand-off out of the URL until the planner takes it, and lets it supersede a linked route', async () => {
  const { route, session, load } = setup();
  route.restore(encoded, false, link);
  const current = () => true;
  const handed = route.restore('glide', true, { routeSpeed: 30, routeSpeedMode: 'air' }, current);
  expect(route.encoded()).toBeNull();
  load();
  await handed;
  expect(session.restore).toHaveBeenCalledOnce();
  expect(session.restore).toHaveBeenCalledWith('glide', true, { routeSpeed: 30, routeSpeedMode: 'air' }, current);
});

it('does not bring back a pending link after Back has already closed it', async () => {
  const { route, session, load } = setup();
  const pending = route.restore(encoded, true, link);
  const resume = route.suspend(false);
  expect(resume).toBeTypeOf('function');
  expect(routeOpen.value).toBe(false);
  route.restore(null, false);
  resume?.();
  load();
  await pending;
  expect(session.restore).not.toHaveBeenCalled();
});

it('reserves data-route and strip height before the planner chunk loads, and clears them on load failure or close', async () => {
  const attrs = new Map<string, boolean>(), props = new Map<string, string>([['--rail-clearance', '160px']]);
  const root = {
    toggleAttribute: (name: string, force?: boolean) => { attrs.set(name, Boolean(force)); return Boolean(force); },
    style: {
      getPropertyValue: (name: string) => props.get(name) ?? '',
      setProperty: (name: string, value: string) => { props.set(name, value); },
      removeProperty: (name: string) => { props.delete(name); return ''; }
    },
    ownerDocument: { defaultView: { innerHeight: 664 } }
  } as unknown as HTMLElement;
  let fail!: () => void;
  const route = createRouteWiring({ aborted: () => false } as unknown as PreviewContext, { writeUrl: () => false }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame() {}, openPoint() {}, closePoint() {},
    load: () => new Promise<RoutePlannerModule>((_resolve, reject) => { fail = () => reject(new Error('offline')); })
  } as unknown as Parameters<typeof createRouteWiring>[2]);

  const pending = route.restore(encoded, true, link);
  expect(routeOpen.value).toBe(true);
  expect(attrs.get('data-route')).toBe(true);
  expect(props.get('--route-strip-height')).toBe('396px');
  expect(props.has('--route-strip-foot')).toBe(true);

  fail();
  await pending;
  expect(routeOpen.value).toBe(false);
  expect(attrs.get('data-route')).toBe(false);
  expect(props.has('--route-strip-height')).toBe(false);
  expect(props.has('--route-strip-foot')).toBe(false);
});
