import { createWholeDomainDescriptors, LEGACY_STARS, sameJsonValue, type LayerId, type LegacyStar, type ManifestV5, type ProductDefinition } from '@av/contracts';

/**
 * Copies the prose a build was published with (layer labels, attribution, coverage description) and its earlier method
 * versions onto today's expected descriptors, so editing that prose in config or bumping a method version keeps
 * retained builds readable.
 * Every other descriptor field must still match exactly.
 */
function withPublishedPresentation(expected: ManifestV5['descriptors'], m: ManifestV5): ManifestV5['descriptors'] {
  const renamed = earlierMethodIds(expected, m.descriptors);
  const rename = (id: string) => renamed.get(id) ?? id;
  const layers = Object.fromEntries(Object.entries(expected.layers).map(([id, layer]) =>
    [id, { ...layer, methodId: rename(layer.methodId), label: m.descriptors.layers[id as LayerId]?.label }]));
  const methods = Object.fromEntries(Object.entries(expected.methods).map(([id, method]) => [rename(id), { ...method, id: rename(method.id) }]));
  return { ...expected, layers, methods, attribution: m.descriptors.attribution, coverageDescription: m.descriptors.coverageDescription };
}

const methodVersion = /^(.*)-v(\d+)$/;
/**
 * Today's method ids that the build published under an earlier version of the same method. A version bump marks a
 * science change, which the reader does not need to know about: the method's content must still match exactly.
 */
function earlierMethodIds(expected: ManifestV5['descriptors'], published: ManifestV5['descriptors']): Map<string, string> {
  const renamed = new Map<string, string>();
  for (const [id, layer] of Object.entries(expected.layers)) {
    const current = methodVersion.exec(layer.methodId), earlier = methodVersion.exec(published.layers[id as LayerId]?.methodId ?? '');
    if (current && earlier && current[1] === earlier[1] && Number(earlier[2]) < Number(current[2])) renamed.set(layer.methodId, earlier[0]);
  }
  return renamed;
}

/**
 * Earlier coverage ids each current coverage id still reads, so retained builds stay readable across a coverage change.
 * Delete an entry once every build published under its earlier ids has expired.
 */
export const EARLIER_COVERAGE_IDS: Readonly<Record<string, readonly string[]>> = {};
export const readsCoverage = (product: ProductDefinition, id: string) => id === product.coverageId || !!EARLIER_COVERAGE_IDS[product.coverageId]?.includes(id);

const LEGACY_CLOUD_SUPPORT = 'Cloud support flags combine available positive-weight native-column diagnostics.';

/** Reconstruct only the variants retained builds need. Retire each with its row in pnpm release:matrix. */
export function publishedVariant(m: ManifestV5, product: ProductDefinition): { star?: LegacyStar; legacyLiftDelivery: boolean; legacyCloudSupport: boolean } | undefined {
  const admitted = { ...product, layers: m.layers };
  const lift = m.descriptors.layers['usable-lift-msl'];
  const legacyLiftDelivery = lift?.delivery !== 'samples-only';
  const legacyCloudSupport = m.descriptors.methods[lift?.methodId]?.caveats.at(-1) === LEGACY_CLOUD_SUPPORT;
  const version = LEGACY_STARS.find(v => m.descriptors.layers['star-rating']?.methodId.endsWith(`-${v}`));
  // Earlier method ids may also carry today's content.
  for (const star of version ? [version, undefined] : [undefined]) {
    const expected = withPublishedPresentation(createWholeDomainDescriptors(admitted, { legacyStar: star, legacyLiftDelivery }), m);
    if (legacyCloudSupport) {
      const method = expected.methods[expected.layers['usable-lift-msl'].methodId]!;
      method.caveats[method.caveats.length - 1] = LEGACY_CLOUD_SUPPORT;
    }
    if (sameJsonValue(m.descriptors, expected)) return { star, legacyLiftDelivery, legacyCloudSupport };
  }
  return undefined;
}
