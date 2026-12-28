import * as z from './zod.ts';
import configuration from '../config/models.json' with { type: 'json' };
import { MAX_SAMPLE_VALUES } from './format.js';
import { defineProduct, parallelismSchema, type ModelDefinition } from './product.js';
export * from './product.js';

const config = z.strictObject({
  defaultModel: z.string(), parallelism: parallelismSchema,
  models: z.array(z.unknown()).check(z.minLength(1), z.maxLength(MAX_SAMPLE_VALUES))
}).parse(configuration);

export const FORECAST_PARALLELISM = config.parallelism;
export const PRODUCTS: readonly ModelDefinition[] = Object.freeze(config.models.map(model => defineProduct(model, config.parallelism.workers)));
const byModel = new Map(PRODUCTS.map(product => [product.modelId, product]));
export const MODEL_IDS: readonly string[] = Object.freeze([...byModel.keys()]);
if (byModel.size !== PRODUCTS.length || new Set(PRODUCTS.map(product => product.id)).size !== PRODUCTS.length) {
  throw new Error('Model and product IDs must be unique');
}
if (PRODUCTS.some(product => product.execution.parallelism > FORECAST_PARALLELISM.jobs)) {
  throw new Error('Forecast trigger parallelism exceeds the job budget');
}
if (PRODUCTS.some(product => product.forcingModel !== undefined && (product.forcingModel === product.modelId || !byModel.has(product.forcingModel)))) {
  throw new Error('Forcing model must reference another configured model');
}

export function getProduct(modelId: string): ModelDefinition | undefined {
  return byModel.get(modelId);
}

const defaultProduct = getProduct(config.defaultModel);
if (!defaultProduct) throw new Error(`Unknown default model ${config.defaultModel}`);
export const DEFAULT_PRODUCT = defaultProduct;
export const DEFAULT_MODEL = defaultProduct.modelId;
