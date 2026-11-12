# Modelo de dados

Fonte da verdade: [`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma) (68 tabelas, 21 enums) e as migrações versionadas em [`apps/api/prisma/migrations`](../apps/api/prisma/migrations).

Convenções:
- Toda tabela de dados de cliente tem `tenantId` e é consultada sempre filtrando por ele.
- Chaves primárias `cuid`. Numeração de documentos por empresa em `document_sequences` (incremento atômico).
- Registros contabilizados nunca são apagados; correções usam `reversalOfId`.
- Restrições extras em SQL: um caixa aberto por terminal (índice parcial) e `CHECK`s (pago ≤ valor do título, recebido ≤ pedido, devolvido ≤ vendido).

## Diagrama (entidades principais)

```mermaid
erDiagram
  TENANT ||--o| COMPANY : possui
  TENANT ||--o| SUBSCRIPTION : assina
  PLAN ||--o{ SUBSCRIPTION : define
  TENANT ||--o{ MEMBERSHIP : tem
  USER ||--o{ MEMBERSHIP : participa
  ROLE ||--o{ MEMBERSHIP : concede
  ROLE ||--o{ ROLE_PERMISSION : contem

  PRODUCT ||--o{ PRODUCT_UNIT : "embalagens"
  PRODUCT ||--o{ PRODUCT_BARCODE : "códigos"
  PRODUCT ||--o{ STOCK_BALANCE : "saldo por depósito"
  PRODUCT ||--o{ STOCK_MOVEMENT : "livro"
  CATEGORY ||--o{ PRODUCT : agrupa
  PRICE_LIST ||--o{ PRODUCT_PRICE : contem
  CUSTOMER }o--o| PRICE_LIST : usa

  SUPPLIER ||--o{ PURCHASE_ORDER : recebe
  PURCHASE_ORDER ||--o{ PURCHASE_ORDER_ITEM : contem
  PURCHASE_ORDER ||--o{ GOODS_RECEIPT : "recebimentos"
  GOODS_RECEIPT ||--o{ ACCOUNT_PAYABLE : gera

  CASH_REGISTER ||--o{ CASH_SESSION : "sessões"
  CASH_SESSION ||--o{ CASH_MOVEMENT : "dinheiro físico"
  CASH_SESSION ||--o| CASH_CLOSING : fecha
  CASH_SESSION ||--o{ SALE : registra

  CUSTOMER ||--o{ SALE : compra
  SALE ||--o{ SALE_ITEM : contem
  SALE ||--o{ PAYMENT_TRANSACTION : "pagamentos"
  SALE ||--o{ SALES_RETURN : "devoluções"
  SALE ||--o{ ACCOUNT_RECEIVABLE : "a prazo"

  ORDER ||--o{ ORDER_ITEM : contem
  ORDER ||--o{ ORDER_EVENT : historico
  ORDER |o--o| SALE : "vira venda"

  FINANCIAL_ACCOUNT ||--o{ BANK_MOVEMENT : "livro da conta"
  ACCOUNT_PAYABLE ||--o{ FINANCIAL_SETTLEMENT : baixas
  ACCOUNT_RECEIVABLE ||--o{ FINANCIAL_SETTLEMENT : baixas
  FINANCIAL_SETTLEMENT ||--o| BANK_MOVEMENT : movimenta
  BANK_STATEMENT_IMPORT ||--o{ BANK_STATEMENT_LINE : contem
  BANK_STATEMENT_LINE |o--o| BANK_MOVEMENT : concilia

  SALE ||--o{ FISCAL_DOCUMENT : "documentos"
  FISCAL_DOCUMENT ||--o{ FISCAL_DOCUMENT_EVENT : eventos
```

## Tabelas por domínio

| Domínio | Tabelas |
|---|---|
| Plataforma | `tenants`, `plans`, `plan_features`, `subscriptions`, `subscription_invoices`, `users`, `memberships`, `roles`, `permissions`, `role_permissions`, `user_sessions`, `password_reset_tokens`, `audit_logs`, `document_sequences` |
| Cadastros | `companies`, `company_settings`, `customers`, `suppliers`, `categories`, `products`, `product_barcodes`, `product_units`, `price_lists`, `product_prices`, `price_history` |
| Estoque | `warehouses`, `stock_balances`, `stock_movements`, `stock_reservations`, `stock_lots` (preparada), `inventories`, `inventory_items`, `inventory_adjustments` |
| Compras | `purchase_orders`, `purchase_order_items`, `goods_receipts`, `goods_receipt_items`, `supplier_returns`, `supplier_return_items`, `supplier_invoice_imports` |
| Vendas | `sales`, `sale_items`, `sale_discounts`, `sales_returns`, `return_items` |
| Pedidos | `orders`, `order_items`, `order_events` |
| Pagamentos | `payment_methods`, `payment_transactions`, `payment_allocations`, `payment_provider_events` |
| Caixa | `cash_registers`, `cash_sessions`, `cash_movements`, `cash_closings` |
| Financeiro | `financial_accounts`, `financial_categories`, `accounts_payable`, `accounts_receivable`, `financial_settlements`, `bank_movements`, `financial_transfers`, `bank_statement_imports`, `bank_statement_lines` |
| Fiscal | `fiscal_settings`, `fiscal_documents`, `fiscal_document_events` |

## Migrações

| Migração | Conteúdo |
|---|---|
| `20261111000000_init` | Modelo completo inicial + restrições adicionais |
| `20261112000000_bank_reconciliation` | Extratos OFX e linhas de conciliação |
| `20261112100000_orders` | Central de pedidos, taxa de entrega na venda, link público, novas permissões (com liberação para perfis padrão existentes) |

Aplicar: `npx prisma migrate deploy` (feito automaticamente pelo container da API ao iniciar).
