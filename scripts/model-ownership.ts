/**
 * Enforces Prisma model ownership between modules (ADR-0006 rules 3–4, spec 000 §3.6).
 *
 * 1. A *.repo.ts file may only use Prisma model accessors (db().auditLog…) of models declared in
 *    its own module's .prisma file.
 * 2. Raw SQL in a repo may only reference its own module's tables.
 * 3. A module's models may not have relation fields pointing at another module's models
 *    (cross-module references are plain ID columns).
 * 4. Prisma models may only be declared in module .prisma files (src/modules/<module>/).
 *
 * Pure function: takes file contents, returns violations. The CLI is check-model-ownership.ts.
 */

export interface SourceFile {
  path: string; // relative to the server root, forward slashes
  content: string;
}

export interface Violation {
  file: string;
  rule:
    'foreign-model-access' | 'foreign-table-sql' | 'cross-module-relation' | 'model-outside-module';
  message: string;
}

interface ModelInfo {
  name: string;
  module: string;
  accessor: string; // Prisma client property: first letter lower-cased
  table: string; // @@map name, or the model name
}

const MODULE_RE = /^src\/modules\/([^/]+)\//;

// Prisma delegate methods; `.<accessor>.<method>(` marks a model access.
const DELEGATE_METHODS = [
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
  'count',
  'aggregate',
  'groupBy',
];

function moduleOf(path: string): string | null {
  return MODULE_RE.exec(path)?.[1] ?? null;
}

/** Splits a .prisma file into model blocks: name + body. */
function modelBlocks(content: string): { name: string; body: string }[] {
  const blocks: { name: string; body: string }[] = [];
  const re = /^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm;
  for (let m = re.exec(content); m; m = re.exec(content)) {
    blocks.push({ name: m[1] ?? '', body: m[2] ?? '' });
  }
  return blocks;
}

function stripComments(content: string): string {
  return content.replace(/\/\/.*$/gm, '');
}

export function checkModelOwnership(
  prismaFiles: SourceFile[],
  repoFiles: SourceFile[],
): Violation[] {
  const violations: Violation[] = [];
  const models = new Map<string, ModelInfo>(); // by model name

  // Collect models and their owning modules.
  for (const file of prismaFiles) {
    const module = moduleOf(file.path);
    for (const block of modelBlocks(stripComments(file.content))) {
      if (!module) {
        violations.push({
          file: file.path,
          rule: 'model-outside-module',
          message: `model ${block.name} must be declared in a module's .prisma file (src/modules/<module>/)`,
        });
        continue;
      }
      const table = /@@map\(\s*"([^"]+)"\s*\)/.exec(block.body)?.[1] ?? block.name;
      models.set(block.name, {
        name: block.name,
        module,
        accessor: block.name.charAt(0).toLowerCase() + block.name.slice(1),
        table,
      });
    }
  }

  // Rule 3: no relation fields to another module's models.
  for (const file of prismaFiles) {
    const module = moduleOf(file.path);
    if (!module) continue;
    for (const block of modelBlocks(stripComments(file.content))) {
      for (const line of block.body.split('\n')) {
        const field = /^\s*(\w+)\s+(\w+)(\[\])?\??/.exec(line);
        if (!field) continue;
        const target = models.get(field[2] ?? '');
        if (target && target.module !== module) {
          violations.push({
            file: file.path,
            rule: 'cross-module-relation',
            message: `${block.name}.${field[1] ?? '?'} relates to ${target.name} (module "${target.module}"); use a plain ID column instead`,
          });
        }
      }
    }
  }

  const byAccessor = new Map([...models.values()].map((m) => [m.accessor, m]));
  const byTable = new Map([...models.values()].map((m) => [m.table.toLowerCase(), m]));
  const accessRe = new RegExp(
    `\\.\\s*(\\w+)\\s*\\.\\s*(?:${DELEGATE_METHODS.join('|')})\\s*\\(`,
    'g',
  );
  const sqlTableRe = /\b(?:from|join|into|update|table)\s+(?:"?public"?\.)?"?(\w+)"?/gi;

  for (const file of repoFiles) {
    const module = moduleOf(file.path);
    if (!module) continue; // repos outside modules are caught by dependency-cruiser rules

    // Rule 1: model accessors.
    for (const m of file.content.matchAll(accessRe)) {
      const target = byAccessor.get(m[1] ?? '');
      if (target && target.module !== module) {
        violations.push({
          file: file.path,
          rule: 'foreign-model-access',
          message: `uses model ${target.name}, which is owned by module "${target.module}"; call ${target.module}.service instead`,
        });
      }
    }

    // Rule 2: table names in raw SQL (template literals passed to $queryRaw/$executeRaw).
    for (const tpl of file.content.matchAll(
      /\$(?:query|execute)Raw(?:Unsafe)?\s*(?:`([^`]*)`|\(\s*`([^`]*)`)/g,
    )) {
      const sql = tpl[1] ?? tpl[2] ?? '';
      for (const t of sql.matchAll(sqlTableRe)) {
        const target = byTable.get((t[1] ?? '').toLowerCase());
        if (target && target.module !== module) {
          violations.push({
            file: file.path,
            rule: 'foreign-table-sql',
            message: `raw SQL references table "${target.table}", owned by module "${target.module}"`,
          });
        }
      }
    }
  }

  return violations;
}
