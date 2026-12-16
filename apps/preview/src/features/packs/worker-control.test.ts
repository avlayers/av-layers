import { expect, it, vi } from 'vitest';
import { registerWorkerWhenPresented } from './worker-registration';

function page() {
  vi.resetModules();
  vi.stubEnv('PROD', true);
  const worker = Object.assign(new EventTarget(), { postMessage: vi.fn() });
  const registration = Object.assign(new EventTarget(), {
    installing: null as EventTarget | null, waiting: null as typeof worker | null, update: vi.fn(async () => {})
  });
  const service = Object.assign(new EventTarget(), {
    controller: {}, getRegistration: async () => registration,
    register: vi.fn(async () => registration), getRegistrations: async () => []
  });
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const reload = vi.fn();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', { location: { reload } });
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

it('picks up a waiting release in a controlled tab without packs or a new registration', async () => {
  const { registration, service, worker, reload } = page();
  const now = vi.spyOn(performance, 'now').mockReturnValue(2_990);
  registration.waiting = worker;
  const ready = vi.fn(async () => {});
  await registerWorkerWhenPresented(ready);
  expect(ready).not.toHaveBeenCalled();
  expect(service.register).not.toHaveBeenCalled();
  expect(worker.postMessage).toHaveBeenCalledWith('skip-waiting');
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

it('stops observing new installs when the last pack is removed', async () => {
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
