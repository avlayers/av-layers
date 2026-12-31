import { createWholeDomainDescriptors, LEGACY_STARS, readerDigest } from '@av/contracts';
import { MODEL_IDS, PRODUCTS as CONFIGURED } from '@av/contracts/models';
import { expect, it } from 'vitest';
import { PRODUCTS } from '../src/products';

it('serves every configured model, in order', () => {
  expect(Object.keys(PRODUCTS)).toEqual(MODEL_IDS);
});

// Fails when a descriptor reads an ingest setting that `pnpm docs:generate` leaves out.
it.each(CONFIGURED)('admits the same builds of $modelId as its full configuration', async product => {
  const served = PRODUCTS[product.modelId]!;
  expect(product).toMatchObject({ ...served, upstream: {} });
  for (const legacyStar of [undefined, ...LEGACY_STARS]) for (const legacyStormLevel of [undefined, 'v1'] as const) {
    const options = { legacyStar, legacyStormLevel };
    expect(createWholeDomainDescriptors(served, options)).toEqual(createWholeDomainDescriptors(product, options));
  }
  expect(await readerDigest(served)).toBe(await readerDigest(product));
});
