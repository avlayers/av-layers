import { layerIdSchema } from '@av/contracts';
import { timestampSchema } from '@av/contracts/publication';
import * as z from '@av/contracts/zod';
import { ROUTES, type Route } from './routes';

/** The OpenAPI 3.1 document for `ROUTES`, built in Node by `scripts/generate-reference.ts`; the Worker serves the generated copy. */
export function openApiDocument() {
  const schemas: Record<string, unknown> = {};
  layerIdSchema.register(z.globalRegistry, { id: 'LayerId' });
  timestampSchema.register(z.globalRegistry, { id: 'Timestamp' });
  const problem = z.object({ type: z.string(), title: z.string(), status: z.number(), detail: z.string() }).register(z.globalRegistry, { id: 'Problem' });
  // Schemas registered with an `id` become components; every reference to one points there.
  const json = (schema: z.ZodMiniType): unknown => {
    const generated = z.toJSONSchema(schema, { target: 'draft-2020-12', unrepresentable: 'any', io: 'input' });
    const { $schema: _, $defs, ...body } = JSON.parse(JSON.stringify(generated).replaceAll('"#/$defs/', '"#/components/schemas/')) as Record<string, unknown> & { $defs?: Record<string, unknown> };
    for (const [id, definition] of Object.entries($defs ?? {})) {
      if (id in schemas && JSON.stringify(schemas[id]) !== JSON.stringify(definition)) throw new Error(`Schema ${id} has two definitions`);
      schemas[id] = definition;
    }
    return body;
  };
  const problemBody = { 'application/problem+json': { schema: json(problem) } };
  const descriptions: Record<number, string> = {
    400: 'Invalid request',
    404: 'Unknown or not-retained resource',
    409: 'Product unavailable in this retained build',
    429: 'Sample selection or request rate exceeds limits',
    500: 'Unexpected server error',
    503: 'Publication, coverage, archive, rate limiter or serving budget unavailable'
  };
  const responses = Object.fromEntries(Object.entries(descriptions).map(([code, description]) =>
    [code, { description, content: problemBody }]));
  const operation = (route: Route) => {
    const parameters = [
      ...Object.entries(route.params.shape).map(([name, schema]) => ({ in: 'path', name, required: true, schema: json(schema as z.ZodMiniType) })),
      ...Object.entries(route.query.shape).map(([name, schema]) => ({ in: 'query', name, required: !(schema as z.ZodMiniType).safeParse(undefined).success, schema: json(schema as z.ZodMiniType) }))
    ];
    const { status, description, type, schema } = route.ok;
    return {
      ...(parameters.length ? { parameters } : {}),
      responses: {
        [status]: { description, ...(type && schema ? { content: { [type]: { schema: json(schema) } } } : {}) },
        ...(route.etag ? { 304: { description: 'Not modified' } } : {}),
        ...Object.fromEntries(route.problems.map(code => [code, { $ref: `#/components/responses/${code}` }]))
      }
    };
  };
  const paths = Object.fromEntries(Object.values(ROUTES).map(route => [route.path.replace(/:(\w+)/g, '{$1}'), { get: operation(route) }]));
  return { openapi: '3.1.0', info: { title: 'AV Layers API', version: '1.0.0' }, paths, components: { schemas, responses } };
}
