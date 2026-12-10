import * as z from './zod.ts';

/** Wire snapshots describe their own inputs and parameters. Do not compare a
 * retained build with today's constants or require its old executable kernel.
 */
export const methodIdSchema = z.string().check(z.regex(/^[a-z][a-z0-9._-]{0,127}$/));
const inputIdSchema = z.string().check(z.regex(/^[a-z][A-Za-z0-9_-]{0,63}$/));
const parameterKeySchema = z.string().check(z.regex(/^[a-z][A-Za-z0-9_]{0,63}$/));
const normalizedInputSchema = z.strictObject({
  id: inputIdSchema, quantity: z.string().check(z.minLength(1), z.maxLength(80)), units: z.string().check(z.minLength(1), z.maxLength(24)),
  dimensions: z.enum(['cell', 'level', 'level-cell']), verticalReference: z.string().check(z.minLength(1), z.maxLength(80)),
  timeSupport: z.enum(['static', 'valid-time', 'interval-mean', 'interval-maximum']), missingness: z.enum(['explicit-cell-mask', 'all-levels-required'])
});

export const methodDescriptorSchema = z.strictObject({
  id: methodIdSchema,
  requiredInputs: z.array(inputIdSchema).check(z.minLength(1), z.maxLength(32)),
  inputs: z.record(inputIdSchema, normalizedInputSchema),
  outputs: z.array(z.string().check(z.regex(/^[a-z][a-z0-9-]{0,63}$/))).check(z.minLength(1), z.maxLength(16)),
  spatialSupport: z.enum(['column', 'bilinear-neighborhood', 'gaussian-neighborhood']),
  parameters: z.record(parameterKeySchema, z.number()),
  caveats: z.array(z.string().check(z.minLength(1), z.maxLength(512))).check(z.minLength(1), z.maxLength(8))
}).check(z.superRefine((method, ctx) => {
  const required = new Set(method.requiredInputs), definitions = Object.entries(method.inputs);
  if (required.size !== method.requiredInputs.length || definitions.length !== required.size
      || definitions.some(([id, input]) => !required.has(id) || input.id !== id)) {
    ctx.addIssue({ code: 'custom', path: ['requiredInputs'], message: 'Method input dependencies are incomplete or duplicated' });
  }
  if (new Set(method.outputs).size !== method.outputs.length) ctx.addIssue({ code: 'custom', path: ['outputs'], message: 'Method outputs are duplicated' });
  if (Object.keys(method.parameters).length > 192) ctx.addIssue({ code: 'custom', path: ['parameters'], message: 'Method parameter budget exceeded' });
}));
