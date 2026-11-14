-- Notas de compra automáticas: NF-e recebidas (SEFAZ via Focus), vínculo código do fornecedor → produto,
-- e o pedido gerado na entrada da nota.
ALTER TABLE "company_settings" ADD COLUMN "purchaseInbox" JSONB;
ALTER TABLE "supplier_invoice_imports" ADD COLUMN "purchaseOrderId" TEXT;

CREATE TABLE "received_invoices" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "accessKey" TEXT NOT NULL,
    "emitterDocument" TEXT NOT NULL,
    "emitterName" TEXT NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "issuedAt" TIMESTAMP(3),
    "situacao" TEXT NOT NULL,
    "manifestacao" TEXT NOT NULL DEFAULT 'nulo',
    "complete" BOOLEAN NOT NULL DEFAULT false,
    "version" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "received_invoices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "received_invoices_tenantId_accessKey_key" ON "received_invoices"("tenantId", "accessKey");
CREATE INDEX "received_invoices_tenantId_status_idx" ON "received_invoices"("tenantId", "status");

CREATE TABLE "supplier_product_links" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "supplierCode" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "supplier_product_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "supplier_product_links_tenantId_supplierId_supplierCode_key" ON "supplier_product_links"("tenantId", "supplierId", "supplierCode");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['received_invoices', 'supplier_product_links'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true)) WITH CHECK (coalesce(current_setting(''app.tenant_id'', true), '''') = '''' OR "tenantId" = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END $$;
