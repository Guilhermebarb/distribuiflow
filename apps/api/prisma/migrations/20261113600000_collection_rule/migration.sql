-- Régua de cobrança: configuração por empresa e histórico de avisos.
ALTER TABLE "company_settings" ADD COLUMN "collection" JSONB;
ALTER TABLE "company_settings" ADD COLUMN "collectionState" JSONB;

CREATE TABLE "collection_notices" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "receivableId" TEXT NOT NULL,
    "customerId" TEXT,
    "step" INTEGER,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "destination" TEXT,
    "error" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "collection_notices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "collection_notices_receivableId_step_channel_key" ON "collection_notices"("receivableId", "step", "channel");
CREATE INDEX "collection_notices_tenantId_createdAt_idx" ON "collection_notices"("tenantId", "createdAt");

ALTER TABLE "collection_notices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "collection_notices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "collection_notices"
  USING (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true))
  WITH CHECK (coalesce(current_setting('app.tenant_id', true), '') = '' OR "tenantId" = current_setting('app.tenant_id', true));
