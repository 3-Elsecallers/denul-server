import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { z } from './zod.js';

/**
 * The API contract (spec 000 §3.10, ADR-0015). Routes register here as they are defined
 * (platform/http.ts), and `generateOpenApiDocument` turns the registry into openapi.json,
 * from which the web app generates its typed client.
 */
export const registry = new OpenAPIRegistry();

export const ErrorBodySchema = registry.register(
  'Error',
  z
    .object({
      error: z.object({
        code: z.string().openapi({ description: 'Stable, machine-readable error code' }),
        message: z.string().openapi({ description: 'Safe to show to the user' }),
        issues: z
          .array(z.object({ path: z.string(), message: z.string() }))
          .optional()
          .openapi({ description: 'Validation errors only: which fields failed and why' }),
      }),
    })
    .openapi({ description: 'Every error response has this shape' }),
);

export function generateOpenApiDocument(): ReturnType<OpenApiGeneratorV31['generateDocument']> {
  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Denul API',
      version: '0.1.0',
      description: "Generated from the server's Zod contracts. Do not edit by hand.",
    },
    servers: [{ url: '/api' }],
  });
}
