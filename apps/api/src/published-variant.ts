import { createWholeDomainDescriptors, sameJsonValue, type LayerId, type ManifestV5, type ProductDefinition } from '@av/contracts';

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

const methodVersion = /^(.*)-v([1-9]\d*)$/;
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

/** Whether the build's descriptors are today's for its layers, with its own prose and earlier method versions. */
export function publishedVariant(m: ManifestV5, product: ProductDefinition): boolean {
  return sameJsonValue(m.descriptors, withPublishedPresentation(createWholeDomainDescriptors({ ...product, layers: m.layers }), m));
}
