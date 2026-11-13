# Arquitetura

## Visão geral

```mermaid
flowchart LR
  subgraph Clientes
    B[Navegador — ERP / PDV]
    L[Celular do cliente — link de pedidos]
    W[Provedor Pix — webhooks]
  end
  subgraph Web["apps/web (Next.js)"]
    P[Páginas React + TanStack Query]
    R["Proxy /api → API (mesma origem)"]
  end
  subgraph API["apps/api (NestJS)"]
    G[Guards: Throttler → Auth/Tenant/RBAC]
    M[Módulos de domínio]
    PR[Prisma]
  end
  DB[(PostgreSQL)]
  EXT[Serviços externos: BrasilAPI, ViaCEP, SMTP, PSP, provedor fiscal]
  B --> P --> R --> G --> M --> PR --> DB
  L --> R
  W --> G
  M --> EXT
```

- **Mesma origem:** o navegador fala só com o Next (`/api/*`), que repassa para a API. Os cookies de sessão ficam *same-origin*, sem CORS no uso normal.
- **Monorepo:** `packages/shared` concentra o catálogo de permissões, perfis padrão e a conversão de embalagens (aritmética de ponto fixo com BigInt), usados pela API e pela web.

## Módulos da API (`apps/api/src/modules`)

| Módulo | Responsabilidade |
|---|---|
| `auth` | Cadastro, login, sessões, recuperação de senha, guard global (autenticação, empresa ativa, CSRF, RBAC), e-mail |
| `tenancy` | Provisionamento de empresa, usuários, perfis e permissões individuais, planos/limites, configurações, auditoria |
| `catalog` | Produtos, embalagens, códigos de barras, categorias, tabelas de preço, clientes, fornecedores, resolução de preço |
| `stock` | Livro de movimentações, saldos e custo médio, ajustes, estornos, inventário |
| `purchases` | Pedidos de compra, recebimento parcial, devolução a fornecedor, pré-importação de NF-e |
| `cash` | Sessões de caixa, sangria/suprimento, fechamento, conferência, correção |
| `sales` | Checkout do PDV, cotação, cancelamento, devolução, comprovante não fiscal |
| `payments` | Cobrança Pix (adaptador), webhooks assinados e idempotentes, conciliação de cobranças |
| `finance` | Contas financeiras, títulos, baixas, estornos, transferências, fluxo de caixa, DRE |
| `orders` | Central de pedidos multicanal, reservas, conversão em venda, link público |
| `integrations` | Consulta CNPJ/CEP, importação OFX e conciliação bancária |
| `reports` | 21 relatórios e dashboard |
| `fiscal` | Configuração fiscal e adaptador de provedor (teste) |
| `platform` | Administração SaaS (empresas, planos, faturas, métricas) |

## Multiempresa (isolamento)

1. A empresa ativa vem **da sessão no servidor** (`user_sessions.activeTenantId`), nunca de parâmetro enviado pelo cliente.
2. O guard confirma o vínculo ativo (`memberships`) e carrega as permissões do perfil a cada requisição.
3. **Toda** consulta filtra por `tenantId`. Busca por ID usa `findFirst({ id, tenantId })`, então um ID de outra empresa resulta em 404.
4. Empresa suspensa fica somente leitura (consulta e exportação); cancelada fica sem acesso.
5. O administrador da plataforma usa rotas próprias (`/platform/*`) e não enxerga dados operacionais.

Coberto por testes de acesso cruzado (leitura e escrita por ID direto). Reforço planejado: *Row Level Security* no PostgreSQL ([pendências](pendencias.md)).

## Segurança

- **Verificação em duas etapas (TOTP, RFC 6238):** login em duas etapas (a senha correta gera só um desafio de 5 min, com no máximo 5 tentativas), segredo cifrado com AES-256-GCM (`MFA_ENCRYPTION_KEY`), proteção contra reutilização do mesmo código e 10 códigos de recuperação de uso único (só os hashes ficam no banco). Obrigatória para o painel da plataforma e, opcionalmente por empresa, para proprietários e administradores. Redefinição por proprietário/suporte, auditada.
- **Senhas:** Argon2id. Bloqueio por 15 min após 5 tentativas, mensagem de erro neutra (não revela se o e-mail existe).
- **Sessão:** token aleatório de 256 bits; no banco só o hash SHA-256. Cookie `httpOnly`, `SameSite=Lax`, `Secure` em produção.
- **CSRF:** *double-submit* (`df_csrf` + header `x-csrf-token`) para chamadas autenticadas por cookie.
- **Rate limit:** global, com limites mais rígidos em login, cadastro, recuperação de senha e rotas públicas.
- **Validação:** Zod em todos os corpos e queries; Prisma (consultas parametrizadas); SQL bruto apenas com *tagged templates*.
- **Cabeçalhos:** Helmet na API; `X-Frame-Options`, `nosniff` e `Referrer-Policy` no Next.
- **Logs:** JSON estruturado, sem senhas, tokens nem conteúdo de e-mail. Erros 500 retornam um `errorId` para correlação.
- **Auditoria:** `audit_logs` com ação, usuário, IP e dados (campos sensíveis mascarados).
- **CSV:** proteção contra injeção de fórmulas nas exportações.
- **LGPD:** CPF mascarado em listagens; exportação de clientes exige permissão e é auditada; a consulta de CNPJ descarta o quadro societário; o link público não expõe custo nem saldo.

## Regras de negócio centrais

### Dinheiro e quantidades
- `Decimal` em todo valor: dinheiro (14,2), custo unitário (14,4), quantidade na unidade base (18,3), fator de embalagem (18,6).
- Conversão de embalagem rejeita resultados com mais de 3 casas decimais (nunca arredonda em silêncio).

### Estoque
- Saldo só muda por `stock_movements` (livro *append-only*) dentro de transação.
- Os saldos são bloqueados com `SELECT … FOR UPDATE` em ordem determinística, o que evita deadlock e venda dupla.
- Estoque negativo é proibido por padrão. A exceção exige configuração da empresa **e** permissão, e cada ocorrência é auditada.
- Correções são feitas por estorno (`reversalOfId` único: cada movimento só pode ser estornado uma vez).
- Pedido confirmado reserva estoque (`stock_balances.reserved`), e a venda no balcão não consome o que está reservado.

### Venda (máquina de estados com dimensões independentes)
- `status`: COMPLETED | CANCELLED
- `paymentStatus`: PENDING | PARTIAL | PAID | REFUNDED
- `fulfillmentStatus`: DELIVERED | PARTIALLY_RETURNED | RETURNED
- `fiscalStatus`: NOT_REQUESTED | PENDING | AUTHORIZED | REJECTED | CANCELLED (documento de teste nunca altera)

Cancelamento e devolução geram lançamentos inversos. Nenhum registro finalizado é apagado.

### Pedido
NEW → CONFIRMED (reserva) → PREPARING → OUT_FOR_DELIVERY → DELIVERED (vira venda, com os preços combinados no pedido) | CANCELLED (libera a reserva).

### Financeiro
- Saldo de conta só muda por `bank_movements`, com a conta bloqueada durante o lançamento.
- Título (a pagar/receber) **não** altera saldo; só a baixa altera.
- Transferência entre contas próprias gera dois movimentos e **não** é receita.
- Venda a prazo e compra a prazo não mexem em saldo bancário até a baixa.
- O DRE gerencial separa faturamento, descontos, devoluções, taxas de entrega, CMV, despesas (competência) e recebido (caixa).
- Extrato OFX não altera saldo: é comparado com o livro.

### Pagamentos
- Pix integrado só é confirmado por webhook com assinatura HMAC válida, valor conferido e evento idempotente (`provider + eventId`).
- Cartão: registra NSU, bandeira, taxa e valor líquido, nunca dados completos de cartão.

### Idempotência
Checkout, recebimento de compra, baixas, ajustes, sangria e pedidos aceitam `idempotencyKey`. A repetição devolve o mesmo resultado sem duplicar efeitos.

## Frontend (`apps/web/src`)

- `app/(auth)`: login, cadastro, recuperação de senha. `app/boas-vindas`: escolha da empresa e entrada.
- `app/(app)`: layout administrativo (menu recolhível, pesquisa global Ctrl+K, notificações, tema claro/escuro) com dashboard, cadastros, estoque, compras, caixa, vendas, pedidos, financeiro, relatórios, usuários e configurações.
- `app/pdv`: frente de caixa em tela cheia, otimizada para teclado.
- `app/loja/[slug]`: link público de pedidos (mobile-first).
- `app/plataforma`: painel do administrador SaaS.
- O frontend esconde ações sem permissão, mas **a autorização real é sempre da API**.

## Depósitos, transferências e lotes
- **Depósitos:** cada saldo é por depósito e produto. Limite de depósitos ativos = campo "unidades" do plano. Cada caixa pode vender de um depósito (`cash_registers.warehouseId`); compras podem entrar no depósito escolhido; pedidos da Central reservam e saem do depósito padrão.
- **Transferência:** `TRANSFER_OUT` na origem e `TRANSFER_IN` no destino na mesma transação, com o custo médio da origem (o destino recalcula a média). Não consome estoque reservado. Saldos das duas pontas bloqueados em ordem fixa.
- **Lotes:** produto com `tracksLots` exige lote (e validade) em compras e ajustes de entrada. Saídas consomem pelo vencimento (FEFO), ignorando lotes vencidos; o que faltar fica "sem lote" (estoque anterior à ativação). Cada movimento registra os lotes usados (`stock_movement_lots`); estornos e cancelamentos espelham os lotes, devoluções voltam aos lotes de onde a venda saiu, transferências levam os lotes junto. Relatório "Lotes vencendo" e lotes vencendo em 15 dias no e-mail diário.

## Isolamento por empresa no banco (RLS) — segunda camada
- Primeira camada: toda consulta filtra `tenantId` no código (coberto por testes).
- Segunda camada: **Row Level Security** em todas as tabelas com `tenantId` (migração `20261113300000_row_level_security`). Em requisições de empresa, o `TenantContextInterceptor` marca a empresa (AsyncLocalStorage) e o `PrismaService` grava `app.tenant_id` com `set_config(..., true)` — válido só na transação (consultas avulsas rodam numa transação curta; `prisma.tx()` marca no início). Com a marca, o banco só mostra e só aceita gravar linhas daquela empresa, mesmo que um filtro falte no código. Sem marca (login, painel da plataforma, webhooks, rotinas), o acesso segue normal.
- O sistema conecta com o usuário **`distribuiflow_app`** (sem superusuário e sem BYPASSRLS; `scripts/db-app-role.sh`, senha `APP_DB_PASSWORD` no `.env.docker`). Migrações (na subida da API) e backup usam o dono do banco. Sem `APP_DB_PASSWORD`, a API usa o dono (as regras deixam de valer — superusuário ignora RLS).
- A suíte de testes com PostgreSQL real roda inteira com um usuário restrito; `rls.spec.ts` confere que toda tabela com `tenantId` tem a regra e tenta ler/alterar/gravar dados de outra empresa direto no banco.
- Cuidados: tabelas novas com `tenantId` precisam da mesma política (o teste acusa); `$transaction([...])` em lote não deve ser usado em rotas de empresa (use `prisma.tx`); com RLS o PostgreSQL não informa os campos de um erro de duplicidade (`meta.target` vem vazio).

## Entregas e rotas
- `delivery_routes` (romaneio) e `delivery_stops` (uma parada por pedido), com RLS. Perfil de sistema **Entregador** (`deliveries.driver`); montagem e acerto exigem `deliveries.manage` (dono, administrador, gerente).
- Fluxo: PLANNED (montando) → IN_PROGRESS (saída: pedidos em OUT_FOR_DELIVERY, iFood/WhatsApp avisados) → RETURNED (todas as paradas registradas pelo entregador) → SETTLED (acerto).
- O entregador registra só as próprias paradas (`/entregador`, celular): forma de pagamento, valor recebido em dinheiro, quem recebeu e GPS. A venda NÃO nasce na rua: nasce no acerto, no caixa aberto de quem recebe o dinheiro (`orders.deliver`, mesmas regras do PDV), parada a parada (idempotente).
- Não entregues: voltam para a fila (CONFIRMED, reserva mantida) ou são cancelados. Diferença de dinheiro (esperado x entregue) fica na rota.

## Vendedor externo (pré-venda)
- Perfil de sistema **Vendedor externo** (`field.sell`): app no celular em `/vendedor`, só com a carteira dele (`customers.sellerId`, dias de visita em `customers.visitWeekdays`). Gestão (`field.manage`: dono, administrador, gerente) em Equipe de vendas.
- Pedido da visita entra na Central com canal `FIELD_SALES` e `orders.sellerId` (base de metas/comissão); idempotente por `clientRef` gerado no celular (fila local reenviada quando volta o sinal).
- A prazo: bloqueio por atraso (régua) e limite de crédito conferidos ANTES de lançar; o vendedor não tem permissão de liberar.
- `field_visits` (com/sem pedido, motivo, GPS) e `seller_goals` (meta mensal), com RLS.
