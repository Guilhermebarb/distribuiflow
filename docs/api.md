# API

- Base: `/api` (ex.: `http://localhost:3333/api`). Pelo frontend, `/api` é repassado à API na mesma origem.
- Especificação completa: [`docs/api/openapi.json`](api/openapi.json) (125 caminhos, 149 operações). Regerar com `npm run openapi -w @distribuiflow/api`.
- Documentação interativa (Swagger): `/api/docs` em desenvolvimento, ou em produção com `EXPOSE_DOCS=true`.

## Autenticação

**Navegador (cookie):**
1. `POST /api/auth/login` com `{ email, password }` grava os cookies `df_session` (httpOnly) e `df_csrf`.
2. Requisições que alteram dados (POST/PUT/PATCH/DELETE) enviam o header `x-csrf-token` com o valor do cookie `df_csrf`.

**Clientes de API / integrações (Bearer):**
```http
POST /api/auth/login
x-client: api
Content-Type: application/json

{ "email": "...", "password": "..." }
```
A resposta inclui `token`, que deve ser enviado em `Authorization: Bearer <token>`. Com Bearer não há verificação de CSRF.

A empresa ativa vem da sessão. Para trocar: `POST /api/auth/switch-tenant { tenantId }` (somente empresas às quais o usuário pertence).

## Permissões

Cada rota declara a permissão exigida (catálogo em [`packages/shared/src/permissions.ts`](../packages/shared/src/permissions.ts); lista pública em `GET /api/roles/permissions`). Sem permissão, a resposta é `403 { code: "FORBIDDEN" }`.

## Formato de erro

```json
{ "statusCode": 422, "code": "INSUFFICIENT_STOCK", "message": "Estoque insuficiente para ...", "details": { "available": "4" } }
```

| HTTP | Quando |
|---|---|
| 400 `VALIDATION_ERROR` | corpo/query inválido (`issues[]` com campo e mensagem) |
| 401 `UNAUTHENTICATED` / `SESSION_EXPIRED` | sem sessão |
| 403 | sem permissão, CSRF, empresa suspensa, desconto/crédito não autorizado |
| 404 `NOT_FOUND` | inexistente **ou de outra empresa** |
| 409 `CONFLICT` | registro duplicado |
| 422 | regra de negócio (código estável, ex.: `CASH_NOT_OPEN`, `OVER_RECEIPT`, `PIX_NOT_CONFIRMED`) |
| 429 | limite de requisições / conta bloqueada |
| 500 `INTERNAL` | erro inesperado, com `errorId` para o suporte |

## Idempotência

Operações críticas aceitam `idempotencyKey` (string única gerada pelo cliente): `POST /sales/checkout` (obrigatória), recebimento de compra, baixas financeiras, ajustes de estoque, sangria/suprimento, pedidos e importação OFX (deduplicada pelo FITID). Repetir a requisição com a mesma chave devolve o mesmo resultado, sem efeito duplicado.

## Valores

Valores monetários e quantidades trafegam como **string decimal** com ponto (`"1234.56"`) para evitar erro de ponto flutuante. As respostas usam o mesmo formato.

## Grupos de rotas

| Grupo | Prefixo | Operações |
|---|---|---|
| Autenticação | `/auth` | 11 |
| Usuários e permissões | `/users`, `/roles` | 8 |
| Configurações e auditoria | `/settings` | 4 |
| Produtos, categorias, tabelas de preço | `/products`, `/categories`, `/price-lists` | 19 |
| Clientes / Fornecedores | `/customers`, `/suppliers` | 9 |
| Estoque e inventário | `/stock` | 11 |
| Compras | `/purchases` | 8 |
| Frente de caixa | `/cash` | 9 |
| Vendas / PDV | `/sales` | 7 |
| Pagamentos e webhooks | `/payments`, `/webhooks` | 5 |
| Central de pedidos | `/orders` | 9 |
| Link público de pedidos | `/public/store` | 2 (sem login) |
| Financeiro | `/finance` | 18 |
| Conciliação bancária | `/finance/reconciliation` | 8 |
| Consultas CNPJ/CEP | `/lookup` | 2 (sem login) |
| Relatórios e dashboard | `/reports`, `/dashboard` | 3 |
| Fiscal | `/fiscal` | 5 |
| Plataforma SaaS | `/platform` | 10 (somente admin da plataforma) |
| Saúde | `/health` | 1 |

## Exemplo: venda pelo PDV

```http
POST /api/sales/checkout
Authorization: Bearer <token>
Content-Type: application/json

{
  "idempotencyKey": "pdv-01-2026-11-12-000123",
  "customerId": "clx...",
  "items": [
    { "productId": "clp...", "unitCode": "CX", "quantity": "2" },
    { "productId": "clp...", "unitCode": "UN", "quantity": "5" }
  ],
  "payments": [
    { "method": "PIX", "amount": "50.00" },
    { "method": "CASH", "amount": "40.00", "cashReceived": "50.00" }
  ],
  "onAccount": { "installments": 1, "firstDueDays": 15, "intervalDays": 30 }
}
```

Os preços são sempre resolvidos no servidor. Use `POST /api/sales/quote` para obter o total antes de cobrar.
