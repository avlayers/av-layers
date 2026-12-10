import * as z from './zod.ts';
import { LAYER_IDS, PALETTE_IDS, PALETTE_INTERPOLATIONS, PUBLIC_SAMPLE_STATUSES } from './layers.js';
import { methodIdSchema } from './method-schemas.js';

export const layerIdSchema = z.enum(LAYER_IDS);
export const sampleStatusSchema = z.enum(PUBLIC_SAMPLE_STATUSES);
const paletteIdSchema = z.enum(PALETTE_IDS);


export const paletteSchema = z.object({ id: z.string().check(z.minLength(1)), edges: z.array(z.number()).check(z.minLength(1), z.maxLength(256)), colors: z.array(z.string().check(z.regex(/^#[a-fA-F0-9]{6}([a-fA-F0-9]{2})?$/))).check(z.minLength(1), z.maxLength(256)), units: z.string(), noLiftColor: z.optional(z.string()), transparentBelow: z.optional(z.number()), provisional: z.optional(z.boolean()), interpolation: z.optional(z.enum(PALETTE_INTERPOLATIONS)) });
const fieldDefinitionWireSchema = z.catchall(z.object({
  version: z.literal(1),
  id: z.string().check(z.regex(/^[a-z0-9]+(?:-[a-z0-9]+)+-v[1-9][0-9]*$/)),
  kind: z.string().check(z.minLength(1), z.maxLength(32))
}), z.union([z.string().check(z.minLength(1), z.maxLength(128)), z.boolean(), z.number()]));
const layerProperties = {
  kind: z.literal('scalar'), label: z.string().check(z.minLength(1)), quantity: z.string().check(z.minLength(1)), units: z.string().check(z.minLength(1)),
  verticalReference: z.enum(['MSL', 'model-AGL', 'terrain-AGL', 'surface', 'pressure-level']), timeSupport: z.enum(['valid-time', 'interval-mean', 'interval-maximum', 'interval-flux-endpoint-profile']),
  methodId: methodIdSchema, palette: z.optional(paletteIdSchema), delivery: z.optional(z.enum(['tiles-and-samples', 'samples-only'])),
  definition: z.optional(fieldDefinitionWireSchema),
  supportsNoLift: z.boolean(), supportsLiftFlags: z.boolean(),
  noLiftSampleValue: z.nullable(z.number()), zeroOnNoLiftInterpolation: z.boolean(), hideNonPositiveValues: z.boolean()
};
export const layerDescriptorSchema = z.object({ id: layerIdSchema, ...layerProperties }).check(z.refine(layer => layer.delivery === 'samples-only' || layer.palette !== undefined, 'Rendered layers require a palette'));

export type LayerProperties = z.output<z.ZodMiniObject<typeof layerProperties>>;
export type LayerSpec = z.infer<typeof layerDescriptorSchema>;
