import { AUTO_MODEL_ID } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';

/**
 * The `model` URL parameter when it names a model this page serves, else null. Kept apart from
 * `previewQuery` so the entry chunk, which only needs the model, leaves the layer and theme
 * registries to the app chunk.
 */
export function queryModel(params: URLSearchParams, offline: boolean): string | null {
  const model = params.get('model');
  return model && (model === AUTO_MODEL_ID ? !offline : offline || MODEL_OPTIONS.some(option => option.modelId === model)) ? model : null;
}
