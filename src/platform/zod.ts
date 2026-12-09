import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

/**
 * The one Zod import for contracts. Extending Zod with `.openapi()` must happen before any schema
 * uses it, so modules import `z` from here, never from 'zod' directly (enforced by ESLint).
 */
extendZodWithOpenApi(z);

export { z };
