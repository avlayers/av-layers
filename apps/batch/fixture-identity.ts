import { vi } from 'vitest';

const { buildIdentity: compute } = await vi.importActual<typeof import('./src/identity.js')>('./src/identity.js');

// A test file runs against one checkout. Hash its sources once per product, coverage and terrain.
const fixtures = new Map<string, ReturnType<typeof compute>>();
export const buildIdentity: typeof compute = async (...args) => {
  const key = JSON.stringify(args);
  if (!fixtures.has(key)) fixtures.set(key, compute(...args));
  return structuredClone(await fixtures.get(key)!);
};
