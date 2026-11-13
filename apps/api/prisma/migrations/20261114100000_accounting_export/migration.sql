-- Arquivos para o contador: XMLs guardados, configuração e links de download.
ALTER TABLE "fiscal_documents" ADD COLUMN "xmlContent" TEXT;
ALTER TABLE "supplier_invoice_imports" ADD COLUMN "xml" TEXT;
ALTER TABLE "company_settings" ADD COLUMN "accounting" JSONB;

CREATE TABLE "accounting_exports" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "sentTo" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "downloads" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "accounting_exports_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "accounting_exports_tokenHash_key" ON "accounting_exports"("tokenHash");
CREATE INDEX "accounting_exports_tenantId_createdAt_idx" ON "accounting_exports"("tenantId", "createdAt");

ALTER TABLE "accounting_exports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "accounting_exports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "accounting_exports"
  USING (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true))
  WITH CHECK (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true));
