-- Inventário pelo celular: lançamentos de contagem somados (vários contadores) e saldo no momento da contagem.
ALTER TABLE "inventory_items" ADD COLUMN "balanceAtCount" DECIMAL(18,3);

CREATE TABLE "inventory_count_entries" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "inventoryId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "unitCode" TEXT,
    "unitQty" DECIMAL(18,3),
    "undoOfId" TEXT,
    "clientRef" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "inventory_count_entries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "inventory_count_entries_tenantId_clientRef_key" ON "inventory_count_entries"("tenantId", "clientRef");
CREATE INDEX "inventory_count_entries_tenantId_inventoryId_createdAt_idx" ON "inventory_count_entries"("tenantId", "inventoryId", "createdAt");
-- Um lançamento só pode ser desfeito uma vez.
CREATE UNIQUE INDEX "inventory_count_entries_undo_once" ON "inventory_count_entries"("undoOfId") WHERE "undoOfId" IS NOT NULL;

ALTER TABLE "inventory_count_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "inventory_count_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "inventory_count_entries"
  USING (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true))
  WITH CHECK (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true));
