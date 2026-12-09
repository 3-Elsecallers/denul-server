// Module boundary rules (ADR-0005, ADR-0006, spec 000 §3.6).
// Run with: pnpm boundaries
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'module-imports-only-via-service',
      comment:
        'A module may import another module ONLY through its <module>.service.ts. ' +
        'Repos, schemas, contracts, routes and helpers are private to their module.',
      severity: 'error',
      from: { path: '^src/modules/([^/]+)/' },
      to: {
        path: '^src/modules/[^/]+/',
        pathNot: ['^src/modules/$1/', '\\.service\\.ts$'],
      },
    },
    {
      name: 'platform-does-not-import-modules',
      comment: 'platform/ is shared infrastructure and must not depend on business modules.',
      severity: 'error',
      from: { path: '^src/platform/' },
      to: { path: '^src/modules/' },
    },
    {
      name: 'only-repos-use-db',
      comment:
        'Only *.repo.ts files may import the database client (platform/db.ts). ' +
        'Exception: entrypoints (main, worker, cli/*), which open and close the connection.',
      severity: 'error',
      from: {
        path: '^src/',
        pathNot: ['\\.repo\\.ts$', '^src/platform/', '^src/(main|worker)\\.ts$', '^src/cli/'],
      },
      to: { path: '^src/platform/db\\.ts$' },
    },
    {
      name: 'only-repos-use-prisma',
      comment:
        'Prisma (the library and the generated client) is used only by platform/db.ts and *.repo.ts.',
      severity: 'error',
      from: {
        path: '^src/',
        pathNot: ['\\.repo\\.ts$', '^src/platform/db\\.ts$', '^src/generated/'],
      },
      to: { path: ['(^|/)node_modules/(@prisma/|\\.prisma/)', '^src/generated/'] },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'no-test-imports-in-src',
      comment: 'Production code must not import test files or test helpers.',
      severity: 'error',
      from: { path: '^src/', pathNot: '\\.test\\.ts$' },
      to: { path: ['\\.test\\.ts$', '^test/'] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '^src/generated/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
    },
  },
};
