// What an API reader admits for a model, as one digest the publisher can compare with its own.

import { createWholeDomainDescriptors } from './descriptors.js';
import { canonicalGridJson } from './coverage.js';
import { MAX_NATIVE_ZOOM } from './format.js';
import { planWholeDomainGrid } from './whole-domain-grid.js';
import type { ProductDefinition } from './product.js';

const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable((value as Record<string, unknown>)[key])])) : value;

/** The native and fine grids the API rebuilds from the product, or null when it has no terrain refinement. */
function surfaceGrids(product: ProductDefinition): { native: string; fine: string } | null {
  if (product.terrainSubdivisionFactor === undefined) return null;
  const plan = planWholeDomainGrid(product.grid, product.terrainSubdivisionFactor);
  return { native: canonicalGridJson(plan.native), fine: canonicalGridJson(plan.fine) };
}

/**
 * SHA-256 over everything the API compares when it admits a build of `product`: the recipe identity, grid, coverage and
 * today's descriptors without their prose, which the API takes from the build. The publisher moves a pointer only when
 * the deployed API's digest for the model equals its own, so no API is pointed at a build whose product or descriptors
 * it reads differently. Manifest and artifact schema changes are not covered.
 */
export async function readerDigest(product: ProductDefinition): Promise<string> {
  const { attribution: _attribution, coverageDescription: _coverage, layers, ...descriptors } = createWholeDomainDescriptors(product);
  const contract = {
    id: product.id, source: { modelFamily: product.source.modelFamily, configurationId: product.source.configurationId, domainId: product.source.domainId },
    layers: product.layers, grid: product.grid, terrainSubdivisionFactor: product.terrainSubdivisionFactor ?? null, coverageId: product.coverageId,
    maxNativeZoom: MAX_NATIVE_ZOOM, surfaces: surfaceGrids(product),
    descriptors: { ...descriptors, layers: Object.fromEntries(Object.entries(layers).map(([id, { label: _label, ...layer }]) => [id, layer])) }
  };
  return sha256Hex(new TextEncoder().encode(JSON.stringify(stable(contract))));
}

const HEX = Array.from({ length: 256 }, (_, b) => b.toString(16).padStart(2, '0'));
export const hexSlice = (bytes: Uint8Array, start: number, end: number): string => {
  let out = '';
  for (let i = start; i < end; i++) out += HEX[bytes[i]!];
  return out;
};

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return hexSlice(digest, 0, digest.length);
}
