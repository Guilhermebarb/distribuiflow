# DistribuiFlow

ERP SaaS para pequenas e médias **distribuidoras** brasileiras (bebidas, alimentos, limpeza, embalagens, materiais elétricos/hidráulicos, cosméticos, higiene e atacado em geral). Uma plataforma multiempresa, com os dados de cada empresa isolados, cobrindo estoque com conversão de embalagens, compras, PDV, frente de caixa, central de pedidos multicanal, financeiro e relatórios.

> **Estado atual:** base funcional completa para homologação com cliente piloto. Emissão fiscal e Pix reais dependem de provedores externos (ver [integrações](docs/integracoes.md)). Leia as [pendências conhecidas](docs/pendencias.md) e o [checklist de produção](docs/checklist-producao.md) antes de colocar clientes reais.

## Funcionalidades

| Área | O que faz |
|---|---|
| Acesso | Cadastro da empresa, login, recuperação de senha por token, bloqueio após tentativas, sessões/dispositivos, CSRF, limite de requisições |
| Multiempresa e permissões | Isolamento por empresa em todas as consultas; 6 perfis padrão + permissões individuais por usuário; verificação sempre no servidor |
| Produtos | Embalagens (CX × 24 UN…), códigos de barras por embalagem, tabelas de preço, atacado, histórico de custo/preço, importação/exportação CSV, edição em lote |
| Estoque | Livro de movimentações auditável, custo médio, bloqueio de estoque negativo, estornos, inventário com aprovação, reservas por pedido |
| Compras | Pedido → aprovação → recebimento parcial → conferência → estoque → contas a pagar; rateio de frete; pré-importação de XML de NF-e |
| PDV (tela cheia) | Leitura de código de barras, atalhos F2–F10, pagamentos mistos, troco, Pix integrado (sandbox), venda a prazo, comprovante não fiscal |
| Frente de caixa | Abertura, sangria, suprimento, fechamento com diferença, conferência e correção auditada |
| Central de pedidos | Kanban multicanal (WhatsApp, telefone, balcão, link próprio, iFood, Zé Delivery…), reserva de estoque, pedido vira venda, mensagens prontas para WhatsApp, **link público de pedidos** para o cliente |
| Financeiro | Contas a pagar/receber com parcelas, baixas parciais com juros/desconto, estornos, transferências, **conciliação bancária por OFX**, fluxo de caixa realizado/projetado, DRE gerencial |
| Relatórios | 21 relatórios com filtros e exportação CSV / impressão em PDF; dashboard com indicadores reais |
| Integrações | Consulta CNPJ/CEP, extrato OFX, Pix (sandbox), fiscal (adaptador de teste), e-mail SMTP, WhatsApp por link |
| Plataforma SaaS | Painel separado: empresas, planos editáveis, suspensão/reativação, faturas, MRR — sem acesso aos dados operacionais |

## Tecnologia

- **API:** Node.js 22+, NestJS 11, Prisma 6, PostgreSQL 17, Zod, OpenAPI
- **Web:** Next.js 15 (App Router), React 19, Tailwind CSS 4, TanStack Query, React Hook Form, Recharts, Lucide
- **Monorepo:** npm workspaces — `apps/api`, `apps/web`, `packages/shared`
- **Testes:** Jest + Supertest (integração ponta a ponta contra PostgreSQL), `node:test` no pacote compartilhado
- **Infra:** Docker / Docker Compose, GitHub Actions (CI com PostgreSQL real)

Detalhes em [docs/arquitetura.md](docs/arquitetura.md).

## Início rápido

### Opção A — Docker (recomendado, PostgreSQL real)

```bash
cp .env.docker.example .env.docker      # troque as senhas e segredos
docker compose --env-file .env.docker up -d --build
```

Acesse http://localhost:3000 e clique em **Cadastrar empresa**. Para dados de demonstração:

```bash
docker compose --env-file .env.docker run --rm -e NODE_ENV=development api npm run seed
```

### Opção B — Desenvolvimento local sem Docker

Pré-requisitos: Node.js 22+ e npm. Sem PostgreSQL instalado, use o banco embutido (PGlite).

```bash
npm install
npm run build:shared
cp .env.example apps/api/.env
npm run db:start                 # terminal 1 — banco local (PGlite, porta 54320)
npm run prisma:deploy -w @distribuiflow/api    # aplica as migrações
npm run db:seed                  # empresa de demonstração
npm run dev:api                  # terminal 2 — API em http://localhost:3333/api (docs: /api/docs)
npm run dev:web                  # terminal 3 — Web em http://localhost:3000
```

> O PGlite tem **uma única conexão**: serve para desenvolvimento, não para homologação/produção. Com PostgreSQL instalado, aponte `DATABASE_URL` para ele (sem `connection_limit=1&pgbouncer=true`).

**Login de demonstração** (somente ambiente local, dados marcados `[DEMO]`):
`proprietario@demo.distribuiflow.local` / `Demo12345` — operador de caixa: `caixa@demo.distribuiflow.local` / `Demo12345`.
Para gerar compras e vendas de exemplo: `node scripts/demo-activity.mjs` (com a API rodando).

## Testes

```bash
npm test                                         # pacote compartilhado + API (PGlite em memória)
TEST_DATABASE_URL=postgresql://user:senha@localhost:5432/distribuiflow_test npm test -w @distribuiflow/api
docker compose --env-file .env.docker --profile test run --rm api-test   # contra o Postgres do compose
```

Use **sempre** um banco exclusivo para testes. Resultados e cobertura: [docs/relatorio-de-testes.md](docs/relatorio-de-testes.md).

## Scripts úteis

| Comando | Para quê |
|---|---|
| `npm run typecheck` | Tipos da API e do frontend |
| `npm run build` | Build de produção de tudo |
| `npm run openapi -w @distribuiflow/api` | Regera [docs/api/openapi.json](docs/api/openapi.json) |
| `node scripts/demo-ofx.mjs` | Gera extrato OFX de exemplo a partir da empresa demo |
| `./scripts/backup.sh` / `./scripts/restore-test.sh` | Backup do PostgreSQL e teste de restauração |

## Documentação

- [Arquitetura](docs/arquitetura.md) — módulos, multiempresa, segurança, regras de estoque e financeiro
- [Modelo de dados](docs/modelo-de-dados.md) — diagrama e tabelas
- [API](docs/api.md) — autenticação, erros, idempotência e [especificação OpenAPI](docs/api/openapi.json)
- [Integrações](docs/integracoes.md) — o que existe, o que é sandbox e o que falta para produção
- [Implantação](docs/implantacao.md) — Docker, HTTPS, variáveis, backups, monitoramento
- [Relatório de testes](docs/relatorio-de-testes.md)
- [Pendências conhecidas](docs/pendencias.md)
- [Checklist de produção](docs/checklist-producao.md)

## Estrutura

```
apps/api        API NestJS (src/modules/<domínio>, prisma/, test/)
apps/web        Frontend Next.js (src/app/(app) telas internas, pdv, loja pública, plataforma)
packages/shared Permissões, conversão de embalagens, rótulos comuns
scripts/        Banco local, dados de demonstração, backup, docker
docs/           Documentação
```
