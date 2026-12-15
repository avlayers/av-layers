import { batch, signal } from '@preact/signals';
import { expect, it, vi } from 'vitest';
import { createReach } from './glide-reach';
import { solveGlide } from './glide-model';

const input = () => ({ ground: new Float32Array(81), size: 9, stepM: 40, extraM: 100, ratio: 8, speedKmh: 36, eastMs: 0, northMs: 0 });

it('drops obsolete hours, reuses terrain and ignores replies after close', () => {
  const request = signal(input()), active = signal(true);
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  const job = createReach(request, active, () => worker);
  const reply = () => worker.onmessage!(new MessageEvent('message', { data: solveGlide(request.value) }));
  expect(worker.postMessage).toHaveBeenCalledWith(request.value);
  request.value = { ...request.value, eastMs: 1 };
  request.value = { ...request.value, eastMs: 3 };
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  reply();
  expect(job.reach.value).toBeNull();
  expect(job.pending.value).toBe(true);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ ...request.value, ground: undefined });
  reply();
  expect(job.pending.value).toBe(false);
  expect(job.reach.value).toEqual(solveGlide(request.value));
  request.value = input();
  expect(job.reach.value).toBeNull();
  expect(worker.postMessage).toHaveBeenLastCalledWith(request.value);
  active.value = false;
  expect(worker.terminate).toHaveBeenCalledOnce();
  reply();
  expect(job.pending.value).toBe(false);
  expect(job.reach.value).toBeNull();
  job.stop();
});

it('solves the selected frame locally when workers cannot start', () => {
  const request = signal(input());
  const job = createReach(request, signal(true), () => { throw new Error('Unavailable'); });
  expect(job.reach.value).toEqual(solveGlide(request.value));
  expect(job.pending.value).toBe(false);
  job.stop();
});

it('never settles a new or missing wind request with the preceding hour’s reach', () => {
  const request = signal<ReturnType<typeof input> | null>(input());
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  const job = createReach(request, signal(true), () => worker);
  const data = solveGlide(request.value!);
  worker.onmessage!(new MessageEvent('message', { data }));
  expect(job.pending.value).toBe(false);
  batch(() => {
    request.value = { ...request.value!, eastMs: 3 };
    expect(job.pending.value).toBe(true);
    request.value = null;
    expect(job.reach.value).toBeNull();
  });
  job.stop();
});
