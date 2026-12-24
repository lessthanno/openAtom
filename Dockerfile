# Two images share one install: `--target service` and `--target web`.
FROM node:24-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1 NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile && pnpm build:packages

FROM build AS service-build
RUN pnpm --filter @atoms-demo/service build \
  && pnpm --filter @atoms-demo/service deploy --prod --legacy /out

FROM build AS web-build
# Next bakes rewrite targets into the build output.
ENV API_INTERNAL_URL=http://service:3601
RUN pnpm --filter @atoms-demo/web build

FROM --platform=linux/amd64 flyio/flyctl:v0.5.41 AS flyctl

FROM node:24-bookworm-slim AS service
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=flyctl /flyctl /usr/local/bin/flyctl
COPY --from=service-build --chown=node:node /out ./
COPY --from=service-build --chown=node:node /repo/platform/e2b-sandbox/webapp-scaffold ./platform/e2b-sandbox/webapp-scaffold
USER node
EXPOSE 3601
HEALTHCHECK --interval=10s --timeout=5s --start-period=40s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:3601/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["sh", "-c", "npx --no-install prisma migrate deploy --config src/db/prisma.config.ts && exec node dist/main.js"]

FROM node:24-bookworm-slim AS web
ENV NODE_ENV=production PORT=3600 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=web-build --chown=node:node /repo/web/.next/standalone ./
COPY --from=web-build --chown=node:node /repo/web/.next/static ./web/.next/static
COPY --from=web-build --chown=node:node /repo/web/public ./web/public
USER node
EXPOSE 3600
CMD ["node", "web/server.js"]
