-- Promoções (período e quantidade) e combos/kits com baixa dos componentes.
ALTER TABLE "products" ADD COLUMN "isKit" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "promotions" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "price" DECIMAL(14,4) NOT NULL,
    "minBaseQty" DECIMAL(18,3) NOT NULL DEFAULT 1,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "promotions_tenantId_productId_active_idx" ON "promotions"("tenantId", "productId", "active");

CREATE TABLE "product_kit_items" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kitId" TEXT NOT NULL,
    "componentId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    CONSTRAINT "product_kit_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "product_kit_items_kitId_componentId_key" ON "product_kit_items"("kitId", "componentId");
CREATE INDEX "product_kit_items_tenantId_componentId_idx" ON "product_kit_items"("tenantId", "componentId");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['promotions', 'product_kit_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true)) WITH CHECK (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END $$;
