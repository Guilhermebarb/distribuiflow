# syntax=docker/dockerfile:1
# Imagem da API DistribuiFlow. Contexto de build: raiz do monorepo.
#   docker build -f apps/api/Dockerfile -t distribuiflow-api .

FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ── Dependências (camada cacheável) ──
FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace @distribuiflow/shared --workspace @distribuiflow/api --include-workspace-root --no-audit --no-fund

# ── Build ──
FROM deps AS build
COPY packages/shared packages/shared
COPY apps/api apps/api
# Dependências não "içadas" para a raiz ficam em apps/api/node_modules (ex.: versões conflitantes);
# o mkdir garante que a pasta exista para o COPY da etapa de execução.
RUN npm run build -w @distribuiflow/shared && npm run build -w @distribuiflow/api && mkdir -p apps/api/node_modules

# ── Testes (usado pelo docker compose --profile test) ──
FROM build AS test
COPY scripts scripts
WORKDIR /app/apps/api
CMD ["npx", "jest", "--runInBand"]

# ── Execução ──
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/prisma ./apps/api/prisma
COPY --from=build /app/apps/api/dist ./apps/api/dist
WORKDIR /app/apps/api
USER node
EXPOSE 3333
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD node -e "fetch('http://127.0.0.1:3333/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Aplica migrações pendentes com o DONO do banco e roda o sistema com o usuário restrito (RLS),
# quando APP_DATABASE_URL estiver definido (ver scripts/db-app-role.sh).
CMD ["sh", "-c", "npx prisma migrate deploy && if [ -n \"$APP_DATABASE_URL\" ]; then export DATABASE_URL=\"$APP_DATABASE_URL\"; fi && exec node dist/main.js"]
