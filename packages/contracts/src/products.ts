import * as z from './zod.ts';
import configuration from '../config/models.json' with { type: 'json' };
import { MAX_SAMPLE_VALUES } from './format.js';
import { assertCheckModels, defineProduct, parallelismSchema, type ModelDefinition } from './product.js';
export * from './product.js';

const config = z.strictObject({
  defaultModel: z.string(), parallelism: parallelismSchema,
  models: z.array(z.unknown()).check(z.minLength(1), z.maxLength(MAX_SAMPLE_VALUES))
}).parse(configuration);

export const FORECAST_PARALLELISM = config.parallelism;
export const PRODUCTS: readonly ModelDefinition[] = Object.freeze(config.models.map(model => defineProduct(model, config.parallelism.workers)));
export const MODEL_IDS: readonly string[] = Object.freeze(PRODUCTS.map(product => product.modelId));
if (new Set(MODEL_IDS).size !== PRODUCTS.length || new Set(PRODUCTS.map(product => product.id)).size !== PRODUCTS.length) {
  throw new Error('Model and product IDs must be unique');
}
assertCheckModels(PRODUCTS);
if (PRODUCTS.some(product => product.execution.parallelism > FORECAST_PARALLELISM.jobs)) {
  throw new Error('Forecast trigger parallelism exceeds the job budget');
}

export function getProduct(modelId: string): ModelDefinition | undefined {
  return PRODUCTS.find(product => product.modelId === modelId);
}

const defaultProduct = getProduct(config.defaultModel);
if (!defaultProduct) throw new Error(`Unknown default model ${config.defaultModel}`);
export const DEFAULT_PRODUCT = defaultProduct;
export const DEFAULT_MODEL = defaultProduct.modelId;
