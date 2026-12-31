import { layerIdSchema } from '@av/contracts';
import { timestampSchema } from '@av/contracts/publication';
import * as z from '@av/contracts/zod';
import { RESPONSES } from './responses';
import { ROUTES } from './routes';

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
    413: 'Request body exceeds its byte limit',
    429: 'Sample selection or request rate exceeds limits',
    500: 'Unexpected server error',
    503: 'Publication, coverage, archive, rate limiter or serving budget unavailable'
  };
  const responses = Object.fromEntries(Object.entries(descriptions).map(([code, description]) =>
    [code, { description, content: problemBody }]));
  const operation = (key: keyof typeof ROUTES) => {
    const route = ROUTES[key], response = RESPONSES[key];
    const parameters = [
      ...Object.entries(route.params.shape).map(([name, schema]) => ({ in: 'path', name, required: true, schema: json(schema as z.ZodMiniType) })),
      ...Object.entries(route.query.shape).map(([name, schema]) => ({ in: 'query', name, required: !(schema as z.ZodMiniType).safeParse(undefined).success, schema: json(schema as z.ZodMiniType) }))
    ];
    const { status, description, type, schema } = response.ok;
    const requestBody = route.body
      ? { required: true, content: { 'application/json': { schema: json(route.body) }, 'text/plain': { schema: json(route.body) } } }
      : undefined;
    return {
      ...(parameters.length ? { parameters } : {}),
      ...(requestBody ? { requestBody } : {}),
      responses: {
        [status]: { description, ...(type && schema ? { content: { [type]: { schema: json(schema) } } } : {}) },
        ...(response.etag ? { 304: { description: 'Not modified' } } : {}),
        ...Object.fromEntries(response.problems.map(code => [code, { $ref: `#/components/responses/${code}` }]))
      }
    };
  };
  const keys = Object.keys(ROUTES) as (keyof typeof ROUTES)[];
  const paths = Object.fromEntries(keys.map(key => [ROUTES[key].path.replace(/:(\w+)/g, '{$1}'), { [ROUTES[key].method === 'POST' ? 'post' : 'get']: operation(key) }]));
  return { openapi: '3.1.0', info: { title: 'AV Layers API', version: '1.0.0' }, paths, components: { schemas, responses } };
}
