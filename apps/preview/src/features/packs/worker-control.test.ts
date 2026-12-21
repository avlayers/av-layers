import { expect, it, vi } from 'vitest';
import { observeWorker } from './worker-observation';
import { registerWorkerWhenPresented } from './worker-registration';

function page(packs = true) {
  vi.resetModules();
  vi.stubEnv('PROD', true);
  vi.stubGlobal('localStorage', { getItem: (key: string) => packs && key === 'av.packs' ? '1' : null });
  const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() });
  const registration = Object.assign(new EventTarget(), {
    installing: null as EventTarget | null, waiting: null as typeof worker | null, update: vi.fn(async () => {})
  });
  const service = Object.assign(new EventTarget(), {
    controller: {} as object | null, getRegistration: async () => registration,
    register: vi.fn(async () => registration), getRegistrations: async () => []
  });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const reload = vi.fn();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { reload } }));
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('navigator', { serviceWorker: service });
  const show = (visible: boolean) => {
    doc.hidden = !visible;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  const finish = () => {
    registration.installing = null;
    registration.waiting = worker;
    worker.dispatchEvent(new Event('statechange'));
  };
  return { service, registration, worker, reload, show, finish };
}

it('picks up a waiting release in a pack holder\'s controlled tab before the first forecast', async () => {
  const { registration, service, worker, reload } = page();
  const now = vi.spyOn(performance, 'now').mockReturnValue(2_990);
  registration.waiting = worker;
  await observeWorker();
  expect(worker.postMessage).toHaveBeenCalledWith('skip-waiting');
  expect(service.register).not.toHaveBeenCalled();
  now.mockReturnValue(3_010);
  service.dispatchEvent(new Event('controllerchange'));
  expect(reload).toHaveBeenCalledOnce();
});

it.each(['installing', 'updatefound'])('adopts a hidden update and reloads on return (%s)', async stage => {
  const { registration, service, worker, show, finish, reload } = page();
  if (stage === 'installing') registration.installing = worker;
  const { watchController } = await import('./worker-control');
  await watchController();
  show(false);
  if (stage === 'updatefound') {
    registration.installing = worker;
    registration.dispatchEvent(new Event('updatefound'));
  }
  finish();
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith('skip-waiting');
  service.dispatchEvent(new Event('controllerchange'));
  expect(reload).not.toHaveBeenCalled();
  show(true);
  expect(reload).toHaveBeenCalledOnce();
});

it('keeps a foreground map on its current release when an update finishes', async () => {
  const { registration, worker, show, finish } = page();
  vi.spyOn(performance, 'now').mockReturnValue(100);
  const { watchController } = await import('./worker-control');
  await watchController();
  registration.installing = worker;
  registration.dispatchEvent(new Event('updatefound'));
  finish();
  expect(worker.postMessage).not.toHaveBeenCalled();
  show(false);
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith('skip-waiting');
});

it.each([false, true])('only a restorable page activates on exit (persisted %s)', async persisted => {
  const { registration, worker, service, show, reload } = page();
  const { watchController } = await import('./worker-control');
  await watchController();
  registration.waiting = worker;
  window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted }));
  show(false);
  expect(worker.postMessage).toHaveBeenCalledTimes(persisted ? 1 : 0);
  service.dispatchEvent(new Event('controllerchange'));
  show(true);
  expect(reload).toHaveBeenCalledTimes(persisted ? 1 : 0);
});

it('stops observing new installs when packs are switched off', async () => {
  const { registration, worker, show, finish } = page();
  vi.stubGlobal('caches', { delete: async () => true });
  const { watchController, removeWorker } = await import('./worker-control');
  await watchController();
  show(false);
  registration.installing = worker;
  registration.dispatchEvent(new Event('updatefound'));
  await removeWorker();
  finish();
  show(true);
  expect(worker.postMessage).not.toHaveBeenCalled();
  expect(registration.update).not.toHaveBeenCalled();
});

it('registers a browser tab without packs on Wi-Fi only after its first forecast, and leaves its updates waiting', async () => {
  const { service } = page(false);
  service.controller = null;
  vi.stubGlobal('navigator', { serviceWorker: service, connection: { type: 'wifi' } });
  const read = vi.spyOn(service, 'getRegistration');
  await observeWorker();
  expect(read).not.toHaveBeenCalled();
  const off = vi.fn(async () => Response.json({ off: false }));
  vi.stubGlobal('fetch', off);
  let presented = false;
  await registerWorkerWhenPresented(async () => {
    expect(service.register).not.toHaveBeenCalled();
    presented = true;
  });
  expect(presented).toBe(true);
  expect(off).toHaveBeenCalledOnce();
  expect(service.register).toHaveBeenCalledExactlyOnceWith('/sw.js');
  // The next open, controlled, with an update waiting and another landing while hidden.
  const next = page(false);
  vi.spyOn(performance, 'now').mockReturnValue(100);
  next.registration.waiting = next.worker;
  const ready = vi.fn(async () => {});
  await observeWorker();
  await registerWorkerWhenPresented(ready);
  expect(ready).not.toHaveBeenCalled();
  next.show(false);
  next.registration.installing = next.worker;
  next.registration.dispatchEvent(new Event('updatefound'));
  next.finish();
  next.service.dispatchEvent(new Event('controllerchange'));
  next.show(true);
  expect(next.service.register).not.toHaveBeenCalled();
  expect(next.worker.postMessage).not.toHaveBeenCalled();
  expect(next.registration.update).not.toHaveBeenCalled();
  expect(next.reload).not.toHaveBeenCalled();
});

it.each([
  ['with no reported link type', {}, false],
  ['on an unknown link type', { connection: { type: 'unknown' } }, false],
  ['on a cellular link', { connection: { type: 'cellular' } }, false],
  ['on a 2G link', { connection: { type: 'wifi', effectiveType: '2g' } }, false],
  ['with Save-Data', { connection: { type: 'wifi', saveData: true } }, false],
  ['while switched off', { connection: { type: 'wifi' } }, true]
])('registers no worker for a browser tab %s', async (_case, connection, switched) => {
  const { service } = page(false);
  service.controller = null;
  vi.stubGlobal('navigator', { serviceWorker: service, ...connection });
  vi.stubGlobal('fetch', async () => Response.json({ off: switched }));
  await registerWorkerWhenPresented(async () => {});
  expect(service.register).not.toHaveBeenCalled();
});

it('registers the worker for an installed app even with no reported link type', async () => {
  const { service } = page(false);
  service.controller = null;
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('fetch', async () => Response.json({ off: false }));
  await registerWorkerWhenPresented(async () => {});
  expect(service.register).toHaveBeenCalledExactlyOnceWith('/sw.js');
});

it('runs a waiting update in a browser tab the pilot reloads', async () => {
  const { registration, service, worker, reload } = page(false);
  vi.spyOn(performance, 'now').mockReturnValue(500);
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'reload' } as PerformanceNavigationTiming]);
  registration.waiting = worker;
  const ready = vi.fn(async () => {});
  await observeWorker();
  await registerWorkerWhenPresented(ready);
  expect(ready).not.toHaveBeenCalled();
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith('skip-waiting');
  service.dispatchEvent(new Event('controllerchange'));
  expect(reload).toHaveBeenCalledOnce();
  expect(service.register).not.toHaveBeenCalled();
});
