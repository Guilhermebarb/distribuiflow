# DistribuiFlow

ERP SaaS multiempresa para **depósitos e distribuidoras de bebidas e afins — do balcão ao atacado**: PDV e caixa, central de pedidos (WhatsApp, iFood, link próprio), entregas com rota, vendedor externo, estoque com embalagens e lotes, compras, financeiro com régua de cobrança, NF-e/NFC-e e relatórios. Em produção em `https://app.distribuiflow.tech`.

> [!IMPORTANT]
> **Agentes de IA:** antes de qualquer intervenção, leiam [`AGENTS.md`](AGENTS.md) (regras do repositório) e [`CLAUDE.md`](CLAUDE.md) (operação do Claude). **Nunca carreguem o repositório inteiro no contexto**: usem este índice para ir direto à pasta certa e leiam sob demanda (busca por padrão, leitura com limite de linhas).

## Arquivos da raiz

| Arquivo | Função | Quando consultar |
|---|---|---|
| `README.md` | Índice do projeto (este arquivo) | Sempre primeiro |
| `AGENTS.md` | Regras globais: segurança, fluxo pré/pós-checagem, segredos, stack | Antes de qualquer alteração |
| `CLAUDE.md` | Papel do Claude, roteamento de modelos/subagentes, log | Início de cada sessão do Claude |
| `package.json` | Workspaces npm e scripts de raiz | Comandos de build/teste |
| `docker-compose.yml` | Serviços (postgres, api, web, api-test) | Implantação e testes em contêiner |
| `.env.example` / `.env.docker.example` | Modelos de variáveis (sem segredos) | Configurar ambiente |
| `.gitignore` | Bloqueio de segredos, certificados e exportações | Ao criar tipos novos de arquivo |
| `agentes/logs/` | Trilha de auditoria das sessões de agentes | Registrar marcos e decisões |

## Mapa modular (leitura sob demanda)

| Caminho | Escopo | Como acessar |
|---|---|---|
| `apps/api/src/modules/<domínio>/` | API NestJS por domínio: `auth`, `tenancy` (empresas, planos, permissões), `catalog`, `stock`, `purchases`, `sales`, `cash`, `orders` (pedidos, entregas, vendedor externo), `finance` (incl. régua de cobrança), `fiscal` (Focus NFe, contador), `payments` (Asaas, Mercado Pago), `integrations` (WhatsApp, iFood, OFX, CNPJ/CEP), `billing`, `platform`, `reports`, `automations`, `files` | Grep pelo nome da rota/serviço; abrir só o arquivo do domínio |
| `apps/api/src/common/`, `src/prisma/` | Contexto/permissões, erros, dinheiro, Excel, Prisma + RLS (`tenantContext`) | Ao mexer em regras transversais |
| `apps/api/prisma/schema.prisma` | Modelo de dados (grande) | Grep por `model <Nome>`; nunca ler inteiro |
| `apps/api/prisma/migrations/` | Migrações (só adicionar, nunca editar as aplicadas) | Ver apenas a mais recente como modelo |
| `apps/api/test/` | Testes de integração Jest + Supertest (Postgres real) | Abrir o `*.spec.ts` do domínio alterado |
| `apps/web/src/app/` | Telas Next.js: `(app)/` internas, `pdv`, `entregador`, `vendedor`, `loja`, `plataforma`, `(auth)`, `(legal)` | Pela rota da tela |
| `apps/web/src/components/`, `src/lib/` | Componentes (UI, integrações, cobrança…) e utilitários (api, formatação, pedidos, ajuda) | Grep pelo componente |
| `packages/shared/src/` | Permissões e perfis, módulos do negócio, conversão de embalagens | Ao criar permissão/perfil/módulo |
| `scripts/` | Banco local (PGlite), backup/restauração, papel restrito do banco (RLS), vigia, limpeza Docker | Operação/implantação |
| `docs/` | Arquitetura, modelo de dados, API/OpenAPI, integrações, implantação, pendências, checklist | O documento do assunto, não a pasta toda |
| `.github/workflows/` | CI (testes com Postgres real) e monitor externo | Ao mexer em pipeline |

## Ambiente e execução

```bash
npm install && npm run build:shared
cp .env.example apps/api/.env
npm run db:start                              # banco local PGlite (porta 54320)
npm run prisma:deploy -w @distribuiflow/api   # migrações
npm run db:seed                               # empresa [DEMO] — nunca em produção
npm run dev:api                               # http://localhost:3333/api (docs: /api/docs)
npm run dev:web                               # http://localhost:3000
```

Docker: `cp .env.docker.example .env.docker` (troque segredos) e `docker compose --env-file .env.docker up -d --build`.
Login local de demonstração: `proprietario@demo.distribuiflow.local` / `Demo12345`.

## Testes

```bash
npm run typecheck
npm test                                                     # shared + API (PGlite em memória)
TEST_DATABASE_URL=postgresql://... npm test -w @distribuiflow/api   # Postgres real, com RLS e usuário restrito
docker compose --env-file .env.docker --profile test run --rm api-test
```

Use sempre um banco **exclusivo** para testes. CI: GitHub Actions a cada push.

## Documentação

[Arquitetura](docs/arquitetura.md) · [Modelo de dados](docs/modelo-de-dados.md) · [API](docs/api.md) · [Integrações](docs/integracoes.md) · [Implantação](docs/implantacao.md) · [Pendências](docs/pendencias.md) · [Checklist de produção](docs/checklist-producao.md) · [Relatório de testes](docs/relatorio-de-testes.md)
