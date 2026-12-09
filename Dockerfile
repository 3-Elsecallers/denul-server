# syntax=docker/dockerfile:1

# Targets:
#   (default)  runtime image, two commands: `node dist/main.js` (API) and `node dist/worker.js` (jobs)
#   migrate    one-off: `prisma migrate deploy` as the schema OWNER role (needs MIGRATION_DATABASE_URL)

FROM node:26-slim AS base
# Corepack is no longer bundled with Node, so install the pinned pnpm directly.
RUN npm install -g pnpm@12.18.0 && npm cache clean --force
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY tsconfig.json tsconfig.build.json prisma.config.ts ./
COPY src ./src
# `build` generates the Prisma client (src/generated, not in git) and then compiles.
RUN pnpm build

FROM deps AS migrate
COPY prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
USER node
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

FROM node:26-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
