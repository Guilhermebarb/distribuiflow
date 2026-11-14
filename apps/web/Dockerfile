# syntax=docker/dockerfile:1
# Imagem do frontend DistribuiFlow (Next.js standalone). Contexto de build: raiz do monorepo.
#   docker build -f apps/web/Dockerfile --build-arg API_INTERNAL_URL=http://api:3333 -t distribuiflow-web .

FROM node:25-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace @distribuiflow/shared --workspace @distribuiflow/web --include-workspace-root --no-audit --no-fund

FROM deps AS build
# O proxy /api → API é gravado no build do Next (rewrites); informe a URL interna da API.
ARG API_INTERNAL_URL=http://api:3333
ENV API_INTERNAL_URL=$API_INTERNAL_URL NEXT_OUTPUT=standalone NEXT_TELEMETRY_DISABLED=1
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm run build -w @distribuiflow/shared && npm run build -w @distribuiflow/web

FROM node:25-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
# Arquivos públicos (ícones do app, service worker, página sem conexão)
COPY --from=build /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
