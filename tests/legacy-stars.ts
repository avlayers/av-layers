import type { LegacyStar } from '@av/contracts';
import archive from './fixtures/star-descriptors.json' with { type: 'json' };

// Published descriptors through v18, grouped by identical inputs, parameters and caveats.
const versions = {
  v7:  { inputs: 'v7', parameters: 'v7', caveats: 'v7' },
  v9:  { inputs: 'v7', parameters: 'v9', caveats: 'v9' },
  v10: { inputs: 'v7', parameters: 'v9', caveats: 'v10' },
  v12: { inputs: 'v7', parameters: 'v12', caveats: 'v12' },
  v13: { inputs: 'v7', parameters: 'v12', caveats: 'v14' },
  v14: { inputs: 'v7', parameters: 'v12', caveats: 'v14' },
  v15: { inputs: 'v15', parameters: 'v12', caveats: 'v15' },
  v16: { inputs: 'v15', parameters: 'v12', caveats: 'v15' },
  v17: { inputs: 'v15', parameters: 'v12', caveats: 'v17' },
  v18: { inputs: 'v15', parameters: 'v12', caveats: 'v18' }
} as const;

export function publishedStar(model: keyof typeof archive.models, generation: LegacyStar) {
  const { inputs, parameters, caveats } = versions[generation];
  const { method, layers } = archive.models[model], methodId = `${method}-${generation}`;
  return {
    layers: {
      'star-rating': { ...layers['star-rating'], methodId },
      'star-rating-reason': { ...layers['star-rating-reason'], methodId }
    },
    method: { id: methodId, ...archive.inputs[inputs][model], ...archive.shared,
      parameters: archive.parameters[parameters], caveats: archive.caveats[caveats] }
  };
}
