# denul-server

Express + TypeScript API for Denul. Design docs live in `../docs/`; agent and code conventions in `../CLAUDE.md`.

## Requirements

- Node 26 (`.nvmrc`)
- pnpm 12 (`packageManager` in `package.json`)
- Docker (tests start a throwaway Postgres with Testcontainers)
- For `pnpm dev`: the Postgres from `../infrastructure` (`docker compose up -d postgres`) and a `.env` (see `.env.example`)

## Commands

| Command                                                  | What it does                                                                       |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `pnpm install`                                           | Install dependencies                                                               |
| `pnpm dev`                                               | Run the API with reload (reads `.env` if present; see `.env.example`)              |
| `pnpm dev:worker`                                        | Run the background-job worker with reload                                          |
| `pnpm build`                                             | Compile to `dist/`                                                                 |
| `pnpm check`                                             | Everything CI runs: typecheck, lint, format, boundaries, ownership, openapi, tests |
| `pnpm test` / `pnpm test:watch`                          | Tests                                                                              |
| `pnpm boundaries`                                        | Module-boundary rules (`.dependency-cruiser.cjs`)                                  |
| `pnpm format`                                            | Format all files with Prettier                                                     |
| `pnpm db:generate`                                       | Generate the Prisma client into `src/generated/` (not in git)                      |
| `pnpm db:migrate:new --name x`                           | Create a migration **without applying it**: review/edit the SQL first              |
| `pnpm db:migrate`                                        | Apply pending migrations (uses `MIGRATION_DATABASE_URL`, owner role)               |
| `pnpm db:ownership`                                      | Check each repo only touches its own module's models                               |
| `pnpm openapi:generate`                                  | Regenerate `openapi.json` from the route contracts (commit it)                     |
| `pnpm openapi:check`                                     | Fail if `openapi.json` is out of date (runs in `pnpm check`)                       |
| `pnpm seed <file.json>`                                  | Configure the clinic and consultation types (see `seed/`)                          |
| `pnpm tsx scripts/pgboss-sql.ts install\|upgrade <from>` | Print pg-boss DDL for a hand-written migration                                     |

## Layout

```
src/
├── app.ts        # builds the Express app (no listen); used by tests
├── main.ts       # HTTP entrypoint
├── worker.ts     # background-job entrypoint (same image, different command)
├── platform/     # shared infrastructure; never imports from modules/
└── modules/      # one folder per business module; each owns its <module>.prisma
```

The module rules (enforced by `pnpm boundaries`):

- A module imports another module **only** through `<module>.service.ts`.
- `platform/` never imports from `modules/`.
- Only `*.repo.ts` files use the database client (`platform/db.ts`). Services control transactions through `platform/transaction.ts`.
- Routes are declared with `defineRoute` (`platform/http.ts`): one declaration is the Express route, its access rule (`'public' | 'signed-in' | { roles }`), its validation, and its OpenAPI contract.
- Tests that sign in use `test/helpers/auth.ts` (`signedInAs(app, ['ADMIN'])`, `useJobs()`); writes send `Origin: APP_ORIGIN` like a browser.
- Contracts import `z` from `platform/zod.ts`, never from `zod` (ESLint).

## Docker

```sh
docker build -t denul-server .
docker run -p 3000:3000 denul-server                       # API
docker run denul-server node dist/worker.js                # worker
```
