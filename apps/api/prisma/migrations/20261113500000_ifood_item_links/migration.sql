-- Vínculo manual (de-para) de itens do iFood com produtos.
ALTER TABLE "ifood_events" ADD COLUMN "details" JSONB;

CREATE TABLE "ifood_item_links" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "itemName" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ifood_item_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ifood_item_links_tenantId_itemKey_key" ON "ifood_item_links"("tenantId", "itemKey");

ALTER TABLE "ifood_item_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ifood_item_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ifood_item_links"
  USING (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true))
  WITH CHECK (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true));
