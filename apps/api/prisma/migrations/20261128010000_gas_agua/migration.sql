-- Gás e água: produto que é a venda do vasilhame ("completo") e estoque de vazios da empresa.
ALTER TABLE "products" ADD COLUMN "containerSaleTypeId" TEXT;

CREATE TABLE "container_stock_movements" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "containerTypeId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "saleId" TEXT,
    "note" TEXT,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "container_stock_movements_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "container_stock_movements_tenantId_containerTypeId_idx" ON "container_stock_movements"("tenantId", "containerTypeId");
CREATE INDEX "container_stock_movements_tenantId_saleId_idx" ON "container_stock_movements"("tenantId", "saleId");

-- Isolamento por empresa (mesma regra das outras tabelas com "tenantId")
ALTER TABLE "container_stock_movements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "container_stock_movements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "container_stock_movements"
  USING (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true))
  WITH CHECK (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true));
