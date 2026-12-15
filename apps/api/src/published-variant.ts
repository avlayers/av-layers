import { createWholeDomainDescriptors, LEGACY_CONVERGENCES, LEGACY_STARS, sameJsonValue, type LayerId, type LegacyConvergence, type LegacyStar, type ManifestV5, type ProductDefinition } from '@av/contracts';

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

const legacyVersion = (variant: string): number => variant === 'pre-upfit' ? 1 : Number(variant.slice(1));

function candidatesFor<T extends string>(methodId: string | undefined, legacy: readonly T[]): readonly (T | undefined)[] {
  if (!methodId) return [undefined];
  const ver = Number(methodVersion.exec(methodId)?.[2]);
  if (!Number.isFinite(ver)) return [undefined, ...legacy];
  let targetVer: number | undefined;
  for (const variant of legacy) {
    const v = legacyVersion(variant);
    if (v >= ver) targetVer = v;
  }
  if (targetVer === undefined) return [undefined];
  return [...legacy.filter(variant => legacyVersion(variant) === targetVer), undefined];
}

/**
 * The descriptors a build was published under: today's (no legacy variant) or a legacy convergence or star rating the
 * API still reads; undefined when none matches. Delete each legacy branch once
 * builds published before that change have expired (`pnpm release:matrix` lists the retained builds that use one).
 */
export function publishedVariant(m: ManifestV5, product: ProductDefinition): { convergence?: LegacyConvergence; star?: LegacyStar; legacyLiftDelivery?: true } | undefined {
  const admitted = { ...product, layers: m.layers };
  const legacyLiftDelivery = m.descriptors.layers['usable-lift-msl']?.delivery !== 'samples-only';
  for (const convergence of candidatesFor(m.descriptors.layers['bl-convergence']?.methodId, LEGACY_CONVERGENCES)) {
    for (const star of candidatesFor(m.descriptors.layers['star-rating']?.methodId, LEGACY_STARS)) {
      const expected = createWholeDomainDescriptors(admitted, {
        legacyConvergence: convergence, legacyStar: star,
        ...(legacyLiftDelivery ? { legacyLiftDelivery: true } : {})
      });
      if (sameJsonValue(m.descriptors, withPublishedPresentation(expected, m))) {
        return { convergence, star, ...(legacyLiftDelivery ? { legacyLiftDelivery: true } : {}) };
      }
    }
  }
  return undefined;
}
