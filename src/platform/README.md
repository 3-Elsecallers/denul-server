# platform

Shared infrastructure. Never imports from `modules/` (`pnpm boundaries`). Patterns: spec 000 §3.

| File               | What it gives modules                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `http.ts`          | `defineRoute`: one declaration is the Express route, its `access` rule, input validation, response parsing and OpenAPI entry                |
| `zod.ts`           | The `z` every contract imports (with OpenAPI support)                                                                                       |
| `openapi.ts`       | The contract registry and `ErrorBodySchema`; `scripts/generate-openapi.ts` writes `openapi.json`                                            |
| `errors.ts`        | `AppError(code, message, status)`; the error handler turns anything else into `500 internal_error`                                          |
| `transaction.ts`   | `withTransaction` for services. The ambient transaction lives in AsyncLocalStorage (`db.ts`), so calls into other modules' services join it |
| `db.ts`            | The Prisma client (`db()` returns the ambient transaction if any). Only repos import it                                                     |
| `state-machine.ts` | `defineStateMachine`: lifecycle transitions with a row lock and an event row; anything not in the table is rejected                         |
| `jobs.ts`          | `defineJob`, `enqueue` (joins the ambient transaction: no commit, no job), worker start-up. Jobs carry IDs only                             |
| `auth.ts`          | Session cookie and middleware (`req.actor`); `unauthenticated`, `forbidden`                                                                 |
| `actor.ts`         | `Actor` (anonymous, patient or staff with roles) and `RequestContext` (IP, user agent) passed to services for audit                         |
| `csrf.ts`          | Writes must come from `APP_ORIGIN` with a JSON body                                                                                         |
| `rate-limit.ts`    | In-memory `RateLimiter` (one API process per clinic)                                                                                        |
| `config.ts`        | Env parsed with Zod at start-up; the process refuses to start on bad config                                                                 |
| `logger.ts`        | pino with redaction of sensitive keys (`SENSITIVE`); never log PHI                                                                          |
| `time.ts`          | Clinic time (Africa/Accra): local dates, wall-clock ↔ UTC, display formatting                                                               |
| `phone.ts`         | Ghana phone numbers → E.164 (`PhoneSchema`)                                                                                                 |
| `readiness.ts`     | `/api/ready` database check                                                                                                                 |
| `process.ts`       | Signal handling and graceful shutdown                                                                                                       |
| `schema.prisma`    | Generator and datasource only; models live in each module's `.prisma`                                                                       |

Cross-module wiring that can't go through imports (payments calling scheduling when a payment
succeeds) is registered at start-up in `src/wiring.ts`; jobs are listed in `src/job-registry.ts`.
