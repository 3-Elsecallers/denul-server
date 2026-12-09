# denul-server

Express + TypeScript API for Denul. Design docs live in `../docs/`; agent and code conventions in `../CLAUDE.md`.

## Requirements

- Node 26 (`.nvmrc`)
- pnpm 12 (`packageManager` in `package.json`)
- Docker (tests from M2 onwards start Postgres with Testcontainers)

## Commands

| Command                         | What it does                                                          |
| ------------------------------- | --------------------------------------------------------------------- |
| `pnpm install`                  | Install dependencies                                                  |
| `pnpm dev`                      | Run the API with reload (reads `.env` if present; see `.env.example`) |
| `pnpm dev:worker`               | Run the background-job worker with reload                             |
| `pnpm build`                    | Compile to `dist/`                                                    |
| `pnpm check`                    | Everything CI runs: typecheck, lint, format check, boundaries, tests  |
| `pnpm test` / `pnpm test:watch` | Tests                                                                 |
| `pnpm boundaries`               | Module-boundary rules (`.dependency-cruiser.cjs`)                     |
| `pnpm format`                   | Format all files with Prettier                                        |

## Layout

```
src/
├── app.ts        # builds the Express app (no listen); used by tests
├── main.ts       # HTTP entrypoint
├── worker.ts     # background-job entrypoint (same image, different command)
├── platform/     # shared infrastructure; never imports from modules/
└── modules/      # one folder per business module (from M2 onwards)
```

The module rules (enforced by `pnpm boundaries`):

- A module imports another module **only** through `<module>.service.ts`.
- `platform/` never imports from `modules/`.
- Only `*.repo.ts` files use the database client.

## Docker

```sh
docker build -t denul-server .
docker run -p 3000:3000 denul-server                       # API
docker run denul-server node dist/worker.js                # worker
```
